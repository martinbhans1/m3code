import { useMemo, useRef, useState } from "react";
import { PanResponder, Pressable, View } from "react-native";
import type { OrchestrationMessage } from "@t3tools/contracts";
import { AppText as Text } from "../../components/AppText";
import { useThemeColor } from "../../lib/useThemeColor";

/** The rail stays bounded even when the virtualized conversation has thousands of prompts. */
export function MessageNavigator(props: {
  messages: readonly OrchestrationMessage[];
  top: number;
  bottom: number;
  onJump: (id: string) => void;
}) {
  const [selected, setSelected] = useState<number | null>(null);
  const height = useRef(1);
  const originY = useRef(0);
  const selection = useRef<number | null>(null);
  const foreground = useThemeColor("--color-foreground");
  const muted = useThemeColor("--color-foreground-muted");
  const select = (y: number) => {
    const index = Math.min(
      props.messages.length - 1,
      Math.max(0, Math.floor((y / height.current) * props.messages.length)),
    );
    selection.current = index;
    setSelected(index);
  };
  const responder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: () => true,
        onPanResponderGrant: (e) => {
          originY.current = e.nativeEvent.pageY - e.nativeEvent.locationY;
          select(e.nativeEvent.locationY);
        },
        onPanResponderMove: (e) => select(e.nativeEvent.pageY - originY.current),
        onPanResponderRelease: () => {
          const message = props.messages[selection.current ?? -1];
          if (message) props.onJump(message.id);
          selection.current = null;
          setSelected(null);
        },
        onPanResponderTerminate: () => {
          selection.current = null;
          setSelected(null);
        },
        onPanResponderTerminationRequest: () => false,
      }),
    [props.messages, props.onJump],
  );
  if (props.messages.length < 2) return null;
  const marks = Math.min(32, props.messages.length);
  const message = selected === null ? null : props.messages[selected];
  return (
    <View
      pointerEvents="box-none"
      style={{
        position: "absolute",
        top: props.top + 24,
        bottom: props.bottom + 12,
        right: 0,
        width: 28,
        justifyContent: "center",
        zIndex: 5,
      }}
    >
      {message ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Jump to previewed message"
          onPress={() => props.onJump(message.id)}
          className="rounded-2xl bg-card p-4"
          style={{
            position: "absolute",
            right: 34,
            width: 270,
            shadowOpacity: 0.16,
            shadowRadius: 12,
          }}
        >
          <Text className="mb-2 text-[12px] text-foreground-muted">
            Message {selected! + 1} of {props.messages.length}
          </Text>
          <Text className="text-[14px] text-foreground" numberOfLines={6}>
            {message.text || "Image message"}
          </Text>
        </Pressable>
      ) : null}
      <View
        {...responder.panHandlers}
        onLayout={(e) => {
          height.current = e.nativeEvent.layout.height;
        }}
        accessible
        accessibilityRole="adjustable"
        accessibilityLabel="Conversation message navigator"
        accessibilityHint="Slide along the rail to preview. Release to jump. Swipe up or down with VoiceOver to navigate messages."
        accessibilityValue={{ text: `${props.messages.length} messages` }}
        accessibilityActions={[
          { name: "increment", label: "Next message" },
          { name: "decrement", label: "Previous message" },
        ]}
        onAccessibilityAction={(e) => {
          const delta = e.nativeEvent.actionName === "increment" ? 1 : -1;
          const index = Math.max(
            0,
            Math.min(
              props.messages.length - 1,
              (selection.current ?? props.messages.length - 1) + delta,
            ),
          );
          selection.current = index;
          setSelected(index);
          props.onJump(props.messages[index]!.id);
        }}
        style={{
          paddingHorizontal: 6,
          paddingVertical: 8,
          height: Math.min(320, marks * 9 + 16),
          justifyContent: "space-between",
          borderRadius: 12,
        }}
      >
        {Array.from({ length: marks }, (_, i) => (
          <View
            key={i}
            style={{
              height: 2,
              width:
                selected !== null && Math.floor((selected / props.messages.length) * marks) === i
                  ? 16
                  : 8,
              backgroundColor:
                selected !== null && Math.floor((selected / props.messages.length) * marks) === i
                  ? foreground
                  : muted,
              opacity: selected === null ? 0.38 : 0.8,
            }}
          />
        ))}
      </View>
    </View>
  );
}
