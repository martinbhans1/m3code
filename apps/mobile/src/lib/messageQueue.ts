import { ClientOrchestrationCommand } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import type { QueuedThreadMessage } from "./threadActivity";
import { scopedThreadKey } from "./scopedEntities";
const isCommand = Schema.is(ClientOrchestrationCommand);
export function restoreMessageQueue(
  document: unknown,
): Record<string, readonly QueuedThreadMessage[]> {
  if (
    !document ||
    typeof document !== "object" ||
    !("version" in document) ||
    document.version !== 1 ||
    !("queues" in document) ||
    !document.queues ||
    typeof document.queues !== "object"
  )
    return {};
  const queues: Record<string, readonly QueuedThreadMessage[]> = {};
  for (const [key, values] of Object.entries(document.queues)) {
    if (!Array.isArray(values)) continue;
    queues[key] = values
      .filter((m): m is QueuedThreadMessage => {
        if (
          !m ||
          typeof m.environmentId !== "string" ||
          typeof m.threadId !== "string" ||
          typeof m.createdAt !== "string" ||
          !Number.isFinite(Date.parse(m.createdAt)) ||
          !Array.isArray(m.attachments)
        )
          return false;
        return (
          (!m.followupUpdate ||
            (m.followupUpdate.type === "thread.followup.upsert" &&
              m.followupUpdate.threadId === m.threadId &&
              isCommand(m.followupUpdate))) &&
          scopedThreadKey(m.environmentId, m.threadId) === key &&
          isCommand({
            type: "thread.turn.start",
            commandId: m.commandId,
            threadId: m.threadId,
            message: {
              messageId: m.messageId,
              role: "user",
              text: m.text,
              attachments: m.attachments,
              ...(m.replyToMessageId ? { replyToMessageId: m.replyToMessageId } : {}),
            },
            runtimeMode: "full-access",
            interactionMode: m.interactionMode ?? "default",
            ...(m.sourceProposedPlan ? { sourceProposedPlan: m.sourceProposedPlan } : {}),
            createdAt: m.createdAt,
          })
        );
      })
      .map((m) => ({
        ...m,
        error:
          typeof m.error === "string" && m.error
            ? m.error
            : "Restored after restarting. Send when you’re ready.",
      }));
  }
  return queues;
}
export function moveQueueItem<T extends { readonly messageId: string }>(
  items: readonly T[],
  id: string,
  direction: -1 | 1,
  sending: string | null,
): readonly T[] {
  const index = items.findIndex((m) => m.messageId === id),
    target = index + direction;
  if (
    index < 0 ||
    target < 0 ||
    target >= items.length ||
    id === sending ||
    items[target]?.messageId === sending
  )
    return items;
  const next = [...items];
  [next[index], next[target]] = [next[target]!, next[index]!];
  return next;
}
