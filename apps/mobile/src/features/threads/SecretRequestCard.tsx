import {
  type PendingSecretRequest,
  SECRET_REQUEST_DEFAULT_PLACEHOLDER,
  SECRET_REQUEST_PRIVACY_NOTE,
  secretRequestAnswerInput,
  secretRequestFailureMessage,
} from "@t3tools/client-runtime";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { SymbolView } from "expo-symbols";
import { useState } from "react";
import { Pressable, View } from "react-native";

import { AppText as Text, AppTextInput as TextInput } from "../../components/AppText";
import { cn } from "../../lib/cn";
import { useThemeColor } from "../../lib/useThemeColor";
import { getEnvironmentClient } from "../../state/environment-session-registry";

export interface SecretRequestCardProps {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly request: PendingSecretRequest;
}

/**
 * An agent's request for a secret. What the user types stays in this card's
 * state until it is sent over its own request, which writes it to a private
 * file for the agent; it never goes through the composer or the transcript.
 */
export function SecretRequestCard(props: SecretRequestCardProps) {
  const iconColor = useThemeColor("--color-icon");
  const [value, setValue] = useState("");
  const [revealed, setRevealed] = useState(false);
  const [busy, setBusy] = useState<"save" | "decline" | null>(null);
  const [error, setError] = useState<string | null>(null);

  const saveInput = secretRequestAnswerInput(props.threadId, props.request, {
    type: "save",
    secret: value,
  });

  const send = async (kind: "save" | "decline") => {
    const input =
      kind === "save"
        ? saveInput
        : secretRequestAnswerInput(props.threadId, props.request, { type: "decline" });
    const client = getEnvironmentClient(props.environmentId);
    if (!input || !client || busy) return;
    setBusy(kind);
    setError(null);
    try {
      await client.secretRequests.answer(input);
      // The card closes once the server records the answer; drop the value now.
      setValue("");
    } catch (failure) {
      setError(secretRequestFailureMessage(failure));
      setBusy(null);
    }
  };

  return (
    <View className="gap-2.5 rounded-[20px] border border-neutral-200 bg-neutral-100/80 p-4 dark:border-white/6 dark:bg-neutral-900/80">
      <Text className="font-t3-bold text-[11px] uppercase tracking-[1.1px] text-amber-700 dark:text-amber-300">
        Secret requested
      </Text>
      <Text className="font-t3-bold text-lg text-neutral-950 dark:text-neutral-50">
        {props.request.label}
      </Text>
      <Text className="font-sans text-[15px] leading-[21px] text-neutral-600 dark:text-neutral-300">
        {props.request.reason}
      </Text>
      <View className="flex-row items-center gap-2">
        <TextInput
          className="flex-1"
          value={value}
          onChangeText={setValue}
          placeholder={props.request.placeholder ?? SECRET_REQUEST_DEFAULT_PLACEHOLDER}
          secureTextEntry={!revealed}
          autoCapitalize="none"
          autoCorrect={false}
          autoComplete="off"
          spellCheck={false}
          // Keeps the keyboard from learning or suggesting the value.
          textContentType="none"
          importantForAutofill="no"
          editable={busy === null}
          accessibilityLabel={props.request.label}
          onSubmitEditing={() => void send("save")}
        />
        <Pressable
          className="h-[54px] w-[54px] items-center justify-center rounded-2xl border border-input-border bg-input"
          accessibilityRole="button"
          accessibilityLabel={revealed ? "Hide secret" : "Show secret"}
          accessibilityState={{ selected: revealed }}
          onPress={() => setRevealed((current) => !current)}
        >
          <SymbolView
            name={revealed ? "eye.slash" : "eye"}
            size={18}
            tintColor={iconColor}
            type="monochrome"
          />
        </Pressable>
      </View>
      <Text className="font-sans text-xs text-neutral-500 dark:text-neutral-400">
        {SECRET_REQUEST_PRIVACY_NOTE}
      </Text>
      {error ? (
        <Text
          accessibilityRole="alert"
          className="font-sans text-xs text-red-600 dark:text-red-400"
        >
          {error}
        </Text>
      ) : null}
      <View className="flex-row gap-2.5">
        <Pressable
          className="flex-1 items-center justify-center rounded-2xl border border-neutral-200 bg-white px-4 py-3.5 dark:border-white/6 dark:bg-neutral-950/70"
          accessibilityRole="button"
          disabled={busy !== null}
          onPress={() => void send("decline")}
        >
          <Text className="font-t3-bold text-sm text-neutral-600 dark:text-neutral-300">
            {busy === "decline" ? "Declining..." : "Decline"}
          </Text>
        </Pressable>
        <Pressable
          className={cn(
            "flex-1 items-center justify-center rounded-2xl px-4 py-3.5",
            saveInput ? "bg-blue-500" : "bg-neutral-200 dark:bg-neutral-700/60",
          )}
          accessibilityRole="button"
          disabled={busy !== null || saveInput === null}
          onPress={() => void send("save")}
        >
          <Text className="font-t3-extrabold text-sm text-white">
            {busy === "save" ? "Saving..." : "Save"}
          </Text>
        </Pressable>
      </View>
    </View>
  );
}
