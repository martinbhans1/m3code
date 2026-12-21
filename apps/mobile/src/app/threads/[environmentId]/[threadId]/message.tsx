import {
  useComposerDraft,
  setComposerDraftText,
  clearComposerDraft,
} from "../../../../state/use-composer-drafts";
import { useNavigationPreferences } from "../../../../state/use-navigation-preferences";
import { useMemo } from "react";
import { useLocalSearchParams } from "expo-router";
import { KeyboardAvoidingView, Pressable, TextInput, View } from "react-native";
import { MessageId } from "@t3tools/contracts";
import { AppText as Text } from "../../../../components/AppText";
import { ThreadFeed } from "../../../../features/threads/ThreadFeed";
import { useThreadComposerState } from "../../../../state/use-thread-composer-state";
import { useThreadSelection } from "../../../../state/use-thread-selection";
import { partitionMobileMessages } from "../../../../lib/messageThreads";
import { useThemeColor } from "../../../../lib/useThemeColor";
import { useSafeAreaInsets } from "react-native-safe-area-context";
export default function MessageThreadScreen() {
  const { messageId } = useLocalSearchParams<{ messageId: string }>();
  const { selectedThread: thread, selectedEnvironmentConnection: connection } =
    useThreadSelection();
  const composer = useThreadComposerState();
  const partition = useMemo(
    () => partitionMobileMessages(composer.selectedThreadFeed),
    [composer.selectedThreadFeed],
  );
  const entries = partition.threadsByAnchorId.get(MessageId.make(messageId))?.entries ?? [];
  const anchor = composer.selectedThreadFeed.find(
    (e) => e.type === "message" && e.id === messageId,
  );
  const preferences = useNavigationPreferences();
  const draftKey = thread ? `reply:${thread.environmentId}:${thread.id}:${messageId}` : null;
  const draft = useComposerDraft(draftKey);
  const text = draft.text;
  const setText = (value: string) => {
    if (draftKey) setComposerDraftText(draftKey, value);
  };
  const fg = useThemeColor("--color-foreground");
  const insets = useSafeAreaInsets();
  const feed = useMemo(
    () => [
      ...(anchor ? [anchor] : []),
      ...entries
        .map((e) => e.original)
        .filter(
          (e) =>
            preferences.enableAssistantStreaming ||
            e.type !== "message" ||
            e.message.role !== "assistant" ||
            !e.message.streaming,
        ),
    ],
    [anchor, entries, preferences.enableAssistantStreaming],
  );
  if (!thread)
    return (
      <View className="flex-1 bg-sheet">
        <Text className="text-foreground">Conversation unavailable</Text>
      </View>
    );
  return (
    <KeyboardAvoidingView
      behavior="padding"
      keyboardVerticalOffset={100}
      style={{ flex: 1 }}
      className="bg-screen"
    >
      <ThreadFeed
        environmentId={thread.environmentId}
        threadId={thread.id}
        feed={feed}
        httpBaseUrl={connection?.httpBaseUrl ?? null}
        bearerToken={connection?.bearerToken ?? null}
        agentLabel="Agent"
        latestTurn={thread.latestTurn}
        contentTopInset={12}
        contentBottomInset={16}
        hideNavigator
      />
      <View
        className="gap-2 border-t border-separator bg-card px-4 pt-3"
        style={{ paddingBottom: Math.max(insets.bottom, 12) }}
      >
        <Text className="text-[12px] text-foreground-muted">
          Replying to this message · same agent context
        </Text>
        <TextInput
          accessibilityLabel="Side conversation message"
          autoComplete="off"
          textContentType="none"
          autoCorrect={false}
          placeholder="Reply…"
          placeholderTextColor={fg}
          multiline
          value={text}
          onChangeText={setText}
          style={{ color: fg, fontSize: 16, minHeight: 44, maxHeight: 160 }}
        />
        <Pressable
          accessibilityRole="button"
          disabled={!text.trim()}
          onPress={() => {
            const queued = composer.queueThreadPrompt({
              environmentId: thread.environmentId,
              threadId: thread.id,
              replyToMessageId: MessageId.make(messageId),
              text: text.trim(),
            });
            if (queued && draftKey) clearComposerDraft(draftKey);
          }}
          className="self-end rounded-xl bg-subtle px-4 py-3"
          style={{ opacity: text.trim() ? 1 : 0.4 }}
        >
          <Text className="font-t3-bold text-foreground">
            {composer.activeThreadBusy ? "Queue reply" : "Send reply"}
          </Text>
        </Pressable>
      </View>
    </KeyboardAvoidingView>
  );
}
