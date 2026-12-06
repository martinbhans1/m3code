import {
  formatSnoozeWake,
  isThreadSnoozed,
  msUntilNextSnoozeWake,
  resolveCustomSnoozeUntil,
  resolveSnoozePresets,
  snoozeInputValues,
  tomorrowMorningAt,
  type ThreadSnoozeFields,
} from "@t3tools/client-runtime";
import { CommandId, type EnvironmentId, type ThreadId } from "@t3tools/contracts";
import { useEffect, useMemo, useState } from "react";
import {
  Alert,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  TextInput,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "../../components/AppText";
import { useThemeColor } from "../../lib/useThemeColor";
import { uuidv4 } from "../../lib/uuid";
import { getEnvironmentClient } from "../../state/environment-session-registry";

export interface SnoozeTarget extends ThreadSnoozeFields {
  readonly environmentId: EnvironmentId;
  readonly id: ThreadId;
  readonly title: string;
}

// ── Commands ────────────────────────────────────────────────────────────

async function dispatchSnoozeCommand(
  target: Pick<SnoozeTarget, "environmentId" | "id">,
  command:
    | { readonly type: "thread.snooze"; readonly snoozedUntil: string }
    | {
        readonly type: "thread.unsnooze";
      },
  failureTitle: string,
): Promise<void> {
  const client = getEnvironmentClient(target.environmentId);
  if (!client) {
    Alert.alert(failureTitle, "This environment is not connected.");
    return;
  }
  try {
    await client.orchestration.dispatchCommand({
      ...command,
      commandId: CommandId.make(uuidv4()),
      threadId: target.id,
    });
  } catch (error) {
    Alert.alert(failureTitle, error instanceof Error ? error.message : "An error occurred.");
  }
}

export function snoozeThread(target: Pick<SnoozeTarget, "environmentId" | "id">, until: string) {
  return dispatchSnoozeCommand(
    target,
    { type: "thread.snooze", snoozedUntil: until },
    "Couldn't snooze",
  );
}

export function wakeThread(target: Pick<SnoozeTarget, "environmentId" | "id">) {
  return dispatchSnoozeCommand(target, { type: "thread.unsnooze" }, "Couldn't wake");
}

// ── Clock ───────────────────────────────────────────────────────────────

// Timers longer than this overflow on some platforms; re-check at least daily.
const MAX_WAKE_TIMER_MS = 24 * 60 * 60_000;

/** The current time, refreshed the moment the next snoozed conversation in the list wakes. */
export function useSnoozeNowMs(threads: ReadonlyArray<ThreadSnoozeFields>): number {
  const [nowMs, setNowMs] = useState(() => Date.now());
  const nextWakeMs = useMemo(() => msUntilNextSnoozeWake(threads, nowMs), [threads, nowMs]);
  useEffect(() => {
    if (nextWakeMs === null) return;
    const timer = setTimeout(
      () => setNowMs(Date.now()),
      Math.min(nextWakeMs + 250, MAX_WAKE_TIMER_MS),
    );
    return () => clearTimeout(timer);
  }, [nextWakeMs]);
  return nowMs;
}

// ── Sheet ───────────────────────────────────────────────────────────────

function SheetButton(props: {
  readonly label: string;
  readonly detail?: string;
  readonly onPress: () => void;
  readonly disabled?: boolean;
  readonly isLast?: boolean;
}) {
  const separatorColor = useThemeColor("--color-separator");
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.label}
      accessibilityState={{ disabled: props.disabled ?? false }}
      disabled={props.disabled}
      onPress={props.onPress}
      style={({ pressed }) => ({
        opacity: props.disabled ? 0.4 : pressed ? 0.7 : 1,
        flexDirection: "row",
        alignItems: "center",
        paddingHorizontal: 16,
        paddingVertical: 13,
        borderBottomWidth: props.isLast ? 0 : 1,
        borderBottomColor: separatorColor,
      })}
    >
      <Text className="flex-1 text-[15px] font-t3-medium text-foreground">{props.label}</Text>
      {props.detail ? (
        <Text
          className="text-[13px] text-foreground-tertiary"
          style={{ fontVariant: ["tabular-nums"] }}
        >
          {props.detail}
        </Text>
      ) : null}
    </Pressable>
  );
}

/**
 * Snooze a conversation for a while, or wake it early when it is already
 * snoozed. Shown from the conversation's actions and from a long press on its
 * row in the home list.
 */
export function ThreadSnoozeSheet(props: {
  readonly target: SnoozeTarget | null;
  readonly onClose: () => void;
}) {
  const insets = useSafeAreaInsets();
  const placeholderColor = useThemeColor("--color-placeholder");
  const backdropColor = useThemeColor("--color-backdrop");
  const { target } = props;
  const [openedAtMs, setOpenedAtMs] = useState(() => Date.now());
  const [custom, setCustom] = useState(() => snoozeInputValues(Date.now()));

  // Each opening starts from the current time, with the custom fields on tomorrow morning.
  const targetKey = target ? `${target.environmentId}:${target.id}` : null;
  useEffect(() => {
    if (targetKey === null) return;
    const now = Date.now();
    setOpenedAtMs(now);
    setCustom(snoozeInputValues(tomorrowMorningAt({ now })));
  }, [targetKey]);

  const presets = useMemo(() => resolveSnoozePresets({ now: openedAtMs }), [openedAtMs]);
  const customUntil = resolveCustomSnoozeUntil(custom, { now: Date.now() });
  const snoozed = target ? isThreadSnoozed(target, openedAtMs) : false;

  const finish = (action: Promise<void>) => {
    props.onClose();
    void action;
  };

  return (
    <Modal
      visible={target !== null}
      transparent
      animationType="slide"
      onRequestClose={props.onClose}
    >
      <KeyboardAvoidingView
        behavior={Platform.OS === "ios" ? "padding" : undefined}
        style={{ flex: 1, justifyContent: "flex-end" }}
      >
        <Pressable
          accessibilityLabel="Close"
          onPress={props.onClose}
          style={{ ...absoluteFill, backgroundColor: String(backdropColor) }}
        />
        <View
          className="rounded-t-[24px] bg-screen"
          style={{ paddingBottom: insets.bottom + 12, maxHeight: "85%" }}
        >
          <ScrollView
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={{ padding: 16, gap: 16 }}
          >
            <View style={{ gap: 2 }}>
              <Text className="text-[17px] font-t3-bold text-foreground">
                {snoozed ? "Snoozed" : "Snooze"}
              </Text>
              <Text className="text-[13px] text-foreground-muted" numberOfLines={2}>
                {target && snoozed
                  ? `${target.title} · wakes ${formatSnoozeWake(target.snoozedUntil!, { now: openedAtMs })}`
                  : (target?.title ?? "")}
              </Text>
            </View>

            {target && snoozed ? (
              <View className="overflow-hidden rounded-[20px] bg-card">
                <SheetButton label="Wake now" onPress={() => finish(wakeThread(target))} isLast />
              </View>
            ) : target ? (
              <>
                <View className="overflow-hidden rounded-[20px] bg-card">
                  {presets.map((preset, index) => (
                    <SheetButton
                      key={preset.id}
                      label={preset.label}
                      detail={preset.detail}
                      onPress={() => finish(snoozeThread(target, preset.snoozedUntil))}
                      isLast={index === presets.length - 1}
                    />
                  ))}
                </View>

                <View style={{ gap: 8 }}>
                  <Text
                    className="px-1 text-[11px] font-t3-bold uppercase text-foreground-muted"
                    style={{ letterSpacing: 0.8 }}
                  >
                    Custom date and time
                  </Text>
                  <View style={{ flexDirection: "row", gap: 8 }}>
                    <TextInput
                      accessibilityLabel="Date"
                      autoCorrect={false}
                      placeholder="YYYY-MM-DD"
                      placeholderTextColor={placeholderColor}
                      keyboardType="numbers-and-punctuation"
                      value={custom.date}
                      onChangeText={(date) => setCustom((current) => ({ ...current, date }))}
                      style={{ flex: 3 }}
                      className="rounded-[14px] border border-input-border bg-input px-4 py-3 text-[15px] text-foreground"
                    />
                    <TextInput
                      accessibilityLabel="Time"
                      autoCorrect={false}
                      placeholder="HH:MM"
                      placeholderTextColor={placeholderColor}
                      keyboardType="numbers-and-punctuation"
                      value={custom.time}
                      onChangeText={(time) => setCustom((current) => ({ ...current, time }))}
                      style={{ flex: 2 }}
                      className="rounded-[14px] border border-input-border bg-input px-4 py-3 text-[15px] text-foreground"
                    />
                  </View>
                  <View className="overflow-hidden rounded-[20px] bg-card">
                    <SheetButton
                      label="Snooze until then"
                      detail={customUntil ? formatSnoozeWake(customUntil, { now: Date.now() }) : ""}
                      disabled={customUntil === null}
                      onPress={() => {
                        if (customUntil) finish(snoozeThread(target, customUntil));
                      }}
                      isLast
                    />
                  </View>
                </View>
              </>
            ) : null}

            <View className="overflow-hidden rounded-[20px] bg-card">
              <SheetButton label="Cancel" onPress={props.onClose} isLast />
            </View>
          </ScrollView>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const absoluteFill = { position: "absolute", top: 0, right: 0, bottom: 0, left: 0 } as const;
