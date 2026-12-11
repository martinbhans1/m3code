import { Alert } from "react-native";
import { CommandId, type EnvironmentId, type ThreadId } from "@t3tools/contracts";
import { getEnvironmentClient } from "../../state/environment-session-registry";
import { uuidv4 } from "../../lib/uuid";

export async function changeChat(
  input: { environmentId: EnvironmentId; id: ThreadId },
  type: "thread.archive" | "thread.unarchive" | "thread.delete" | "thread.pin" | "thread.unpin",
  onSuccess?: () => void,
) {
  try {
    const client = getEnvironmentClient(input.environmentId);
    if (!client) throw new Error("Connect to your desktop and try again.");
    await client.orchestration.dispatchCommand({
      type,
      threadId: input.id,
      commandId: CommandId.make(uuidv4()),
    });
    onSuccess?.();
  } catch (error) {
    Alert.alert(
      "Could not update conversation",
      error instanceof Error ? error.message : "Please try again.",
    );
  }
}
export function renameChat(thread: { environmentId: EnvironmentId; id: ThreadId; title: string }) {
  Alert.prompt(
    "Rename conversation",
    undefined,
    [
      { text: "Cancel", style: "cancel" },
      {
        text: "Save",
        onPress: (value?: string) => {
          const title = value?.trim();
          if (!title || title === thread.title) return;
          const client = getEnvironmentClient(thread.environmentId);
          if (!client) {
            Alert.alert("Desktop disconnected", "Reconnect and try again.");
            return;
          }
          void client.orchestration
            .dispatchCommand({
              type: "thread.meta.update",
              threadId: thread.id,
              commandId: CommandId.make(uuidv4()),
              title,
            })
            .catch((error) =>
              Alert.alert(
                "Could not rename",
                error instanceof Error ? error.message : "Please try again.",
              ),
            );
        },
      },
    ],
    "plain-text",
    thread.title,
  );
}
export function showChatActions(
  thread: {
    environmentId: EnvironmentId;
    id: ThreadId;
    title: string;
    pinnedAt: string | null;
    archivedAt?: string | null;
  },
  onRemoved?: () => void,
  /** Opens the snooze picker; the entry is left out when not given. */
  onSnooze?: () => void,
) {
  Alert.alert(thread.title, undefined, [
    { text: "Rename", onPress: () => renameChat(thread) },
    {
      text: thread.pinnedAt ? "Unpin" : "Pin",
      onPress: () => void changeChat(thread, thread.pinnedAt ? "thread.unpin" : "thread.pin"),
    },
    ...(onSnooze ? [{ text: "Snooze…", onPress: onSnooze }] : []),
    {
      text: thread.archivedAt ? "Restore" : "Archive",
      onPress: () =>
        void changeChat(
          thread,
          thread.archivedAt ? "thread.unarchive" : "thread.archive",
          onRemoved,
        ),
    },
    {
      text: "Delete",
      style: "destructive",
      onPress: () =>
        Alert.alert(
          "Delete conversation?",
          "This permanently removes the conversation and its history.",
          [
            { text: "Cancel", style: "cancel" },
            {
              text: "Delete",
              style: "destructive",
              onPress: () => void changeChat(thread, "thread.delete", onRemoved),
            },
          ],
        ),
    },
    { text: "Cancel", style: "cancel" },
  ]);
}
