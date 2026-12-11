import type { TimelineEntry } from "./session-logic";
import {
  partitionMessageThreads as partition,
  type MessageThreadSummary as Summary,
  type MessageThreadPartition as Partition,
} from "@t3tools/shared/messageThreads";
export { anchorForActiveTurn, summarizeAnchorText } from "@t3tools/shared/messageThreads";
export type MessageThreadSummary = Summary<TimelineEntry>;
export type MessageThreadPartition = Partition<TimelineEntry>;
export function partitionMessageThreads(
  entries: ReadonlyArray<TimelineEntry>,
): MessageThreadPartition {
  return partition(entries);
}
