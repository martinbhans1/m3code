import { requireOptionalNativeModule } from "expo";
import { EnvironmentId } from "@t3tools/contracts";
import { useSyncExternalStore } from "react";
import { Alert, Pressable, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { uuidv4 } from "../lib/uuid";
import { getEnvironmentClient } from "./environment-session-registry";

const listeners = new Set<() => void>();
let label = "";
let stop: (() => void) | undefined;
function display(next: string) {
  label = next;
  for (const fn of listeners) fn();
}
function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}
export function useVoiceLabel() {
  return useSyncExternalStore(subscribe, () => label);
}
export function toggleCall(ids: readonly string[]) {
  if (stop) {
    stop();
    return;
  }
  if (!ids.length) {
    Alert.alert("Voice unavailable", "Connect to a computer with an orchestrator project first.");
    return;
  }
  if (ids.length > 1) {
    Alert.alert("Call which computer?", undefined, [
      ...ids.map((id) => ({ text: id, onPress: () => toggleCall([id]) })),
      { text: "Cancel", style: "cancel" },
    ]);
    return;
  }
  void connect(EnvironmentId.make(ids[0]!));
}
async function connect(environment: EnvironmentId, retries = 0) {
  const id = uuidv4();
  const client = getEnvironmentClient(environment);
  if (!client) {
    stop = undefined;
    display("");
    Alert.alert("Voice unavailable", "Reconnect to M3 Code first.");
    return;
  }
  let cleanup = () => {};
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let sent = false;
  const finish = () => {
    if (stop !== finish) return;
    stop = undefined;
    clearTimeout(timeout);
    cleanup();
    display("");
    if (sent) void client.server.voiceCall({ id, offer: null }).catch(() => undefined);
  };
  stop = finish;
  display(retries ? "Reconnecting…" : "Connecting…");
  try {
    const { mediaDevices, RTCPeerConnection } = await import("react-native-webrtc");
    if (stop !== finish) return;
    const stream = await mediaDevices.getUserMedia({ audio: true, video: false });
    if (stop !== finish) {
      stream.release();
      return;
    }
    cleanup = () => stream.release();
    const peer = new RTCPeerConnection();
    const channel = peer.createDataChannel("oai-events");
    cleanup = () => {
      channel.close();
      peer.close();
      stream.release();
    };
    for (const track of stream.getAudioTracks()) peer.addTrack(track, stream);
    channel.addEventListener("message", (e) => {
      if (!("data" in e) || typeof e.data !== "string") return;
      try {
        const msg = JSON.parse(e.data);
        if (msg.type === "response.function_call_arguments.done" && msg.name === "end_call")
          finish();
      } catch {
        return;
      }
    });
    function lost() {
      if (stop !== finish) return;
      finish();
      if (retries >= 2) {
        Alert.alert("Voice disconnected", "Your tasks continue on the computer.");
        return;
      }
      const retry = setTimeout(() => {
        if (stop === cancel) void connect(environment, retries + 1);
      }, 1800);
      function cancel() {
        clearTimeout(retry);
        stop = undefined;
        display("");
      }
      stop = cancel;
      display("Reconnecting…");
    }
    peer.onconnectionstatechange = () => {
      if (stop !== finish) return;
      if (peer.connectionState === "connected") {
        clearTimeout(timeout);
        display("M3 Voice");
        void requireOptionalNativeModule<{ routeCall: () => Promise<void> }>("M3Voice")
          ?.routeCall()
          .catch(() => {
            if (stop === finish) display("Check audio route");
          });
      }
      if (peer.connectionState === "failed") lost();
      if (peer.connectionState === "disconnected") {
        display("Reconnecting…");
        clearTimeout(timeout);
        timeout = setTimeout(lost, 5500);
      }
    };
    const offer = await peer.createOffer();
    await peer.setLocalDescription(offer);
    if (stop !== finish) return;
    sent = true;
    const result = await client.server.voiceCall({ id, offer: offer.sdp });
    if (stop !== finish) {
      void client.server.voiceCall({ id, offer: null }).catch(() => undefined);
      return;
    }
    if (!result.answer) {
      finish();
      Alert.alert("Voice unavailable", result.error ?? "Try again.");
      return;
    }
    timeout = setTimeout(lost, 15000);
    await peer.setRemoteDescription({ type: "answer", sdp: result.answer });
  } catch {
    if (stop !== finish) return;
    finish();
    Alert.alert(
      "Couldn’t start voice",
      "Check microphone access, your connection and that the phone and desktop have the latest build.",
    );
  }
}

export function VoiceBar() {
  const text = useVoiceLabel();
  const { top } = useSafeAreaInsets();
  if (!text) return null;
  return (
    <View
      pointerEvents="box-none"
      style={{ position: "absolute", top: top + 52, left: 0, right: 0, alignItems: "center" }}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="End voice call"
        onPress={() => stop?.()}
        style={{
          flexDirection: "row",
          alignItems: "center",
          gap: 14,
          backgroundColor: "#14392f",
          borderRadius: 24,
          paddingLeft: 16,
          paddingRight: 6,
          paddingVertical: 6,
        }}
      >
        <Text style={{ color: "white", fontWeight: "600" }}>{text}</Text>
        <Text
          style={{
            backgroundColor: "#bd3131",
            borderRadius: 16,
            overflow: "hidden",
            color: "white",
            fontWeight: "600",
            paddingVertical: 7,
            paddingHorizontal: 14,
          }}
        >
          End
        </Text>
      </Pressable>
    </View>
  );
}
