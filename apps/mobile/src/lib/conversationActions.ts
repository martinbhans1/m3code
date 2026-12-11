import type { MessageId, OrchestrationThread } from "@t3tools/contracts";
export { readRecordedFollowups as conversationFollowups } from "@t3tools/shared/followup";
/** Match the web rewind boundary: the checkpoint belonging to the answer after this prompt. */
export function rewindTarget(thread: OrchestrationThread, messageId: MessageId): number | null {
  const start = thread.messages.findIndex((m) => m.id === messageId && m.role === "user");
  if (start < 0) return null;
  for (const m of thread.messages.slice(start + 1)) {
    if (m.role === "user") break;
    const checkpoint = thread.checkpoints.find(
      (c) => c.assistantMessageId === m.id && c.status === "ready",
    );
    if (checkpoint) return Math.max(0, checkpoint.checkpointTurnCount - 1);
  }
  return null;
}
