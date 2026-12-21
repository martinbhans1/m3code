import {
  partitionMessageThreads,
  type MessageThreadEntry,
  type MessageThreadSummary,
} from "@t3tools/shared/messageThreads";
import type { MessageId } from "@t3tools/contracts";
import type { ThreadFeedEntry } from "./threadActivity";
type MobileEntry = MessageThreadEntry & { original: ThreadFeedEntry };
export function partitionMobileMessages(feed: readonly ThreadFeedEntry[]) {
  const entries: MobileEntry[] = feed
    .filter((e) => e.type !== "queued-message")
    .map((entry) => ({
      id: entry.id,
      createdAt: entry.createdAt,
      ...(entry.type === "message"
        ? { kind: "message" as const, message: entry.message }
        : entry.type === "proposed-plan"
          ? { kind: "proposed-plan" as const, proposedPlan: entry.plan }
          : { kind: "work" as const, entry: { turnId: "turnId" in entry ? entry.turnId : null } }),
      original: entry,
    }));
  const partition = partitionMessageThreads(entries);
  const threads = new Map<MessageId, MessageThreadSummary<MobileEntry>>(
    partition.threadsByAnchorId,
  );
  const main = [...partition.mainEntries];
  // Unsent replies must not claim the running agent's turn before they are dispatched.
  for (const entry of feed) {
    if (entry.type !== "queued-message") continue;
    const m = entry.queuedMessage;
    const queued: MobileEntry = {
      id: entry.id,
      createdAt: entry.createdAt,
      kind: "message",
      message: { id: m.messageId, role: "user", replyToMessageId: m.replyToMessageId },
      original: entry,
    };
    const anchor = m.replyToMessageId;
    if (!anchor || !entries.some((e) => e.kind === "message" && e.message.id === anchor)) {
      main.push(queued);
      continue;
    }
    const existing = threads.get(anchor);
    threads.set(anchor, {
      anchorMessageId: anchor,
      entries: [...(existing?.entries ?? []), queued],
      replyCount: (existing?.replyCount ?? 0) + 1,
      lastActivityAt: entry.createdAt,
      streaming: existing?.streaming ?? false,
    });
  }
  return { ...partition, mainEntries: main, threadsByAnchorId: threads };
}
