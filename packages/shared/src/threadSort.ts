import type { SidebarProjectSortOrder, SidebarThreadSortOrder } from "@t3tools/contracts/settings";

export type ThreadSortInput = { createdAt: string; updatedAt?: string | undefined } & {
  latestUserMessageAt?: string | null;
  messages?: ReadonlyArray<{ createdAt: string; role: string }>;
};

/**
 * Lets a caller move a thread's sort position, e.g. a conversation waking from
 * a snooze counts as fresh activity. Shared code cannot depend on the client
 * runtime that knows about snoozes, so clients pass it in.
 */
export type ThreadSortTimestampAdjuster<T extends ThreadSortInput = ThreadSortInput> = (
  timestamp: number,
  thread: T,
) => number;

export function toSortableTimestamp(iso: string | undefined): number | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : null;
}

function getFirstSortableTimestamp(...values: Array<string | null | undefined>): number | null {
  for (const value of values) {
    const timestamp = toSortableTimestamp(value ?? undefined);
    if (timestamp !== null) {
      return timestamp;
    }
  }

  return null;
}

function getLatestUserMessageTimestamp(thread: ThreadSortInput): number {
  if (thread.latestUserMessageAt) {
    return toSortableTimestamp(thread.latestUserMessageAt) ?? Number.NEGATIVE_INFINITY;
  }

  let latestUserMessageTimestamp: number | null = null;

  for (const message of thread.messages ?? []) {
    if (message.role !== "user") continue;
    const messageTimestamp = toSortableTimestamp(message.createdAt);
    if (messageTimestamp === null) continue;
    latestUserMessageTimestamp =
      latestUserMessageTimestamp === null
        ? messageTimestamp
        : Math.max(latestUserMessageTimestamp, messageTimestamp);
  }

  if (latestUserMessageTimestamp !== null) {
    return latestUserMessageTimestamp;
  }

  return getFirstSortableTimestamp(thread.updatedAt, thread.createdAt) ?? Number.NEGATIVE_INFINITY;
}

export function getThreadSortTimestamp<T extends ThreadSortInput>(
  thread: T,
  sortOrder: SidebarThreadSortOrder | Exclude<SidebarProjectSortOrder, "manual">,
  adjust?: ThreadSortTimestampAdjuster<T>,
): number {
  const base =
    sortOrder === "created_at"
      ? (getFirstSortableTimestamp(thread.createdAt, thread.updatedAt) ?? Number.NEGATIVE_INFINITY)
      : getLatestUserMessageTimestamp(thread);
  return adjust ? adjust(base, thread) : base;
}

export function sortThreads<T extends { id: string } & ThreadSortInput>(
  threads: readonly T[],
  sortOrder: SidebarThreadSortOrder,
  adjust?: ThreadSortTimestampAdjuster<T>,
): T[] {
  // Hermes does not implement Array.toSorted; copy before sorting shared snapshots.
  return threads.slice().sort((left, right) => {
    const rightTimestamp = getThreadSortTimestamp(right, sortOrder, adjust);
    const leftTimestamp = getThreadSortTimestamp(left, sortOrder, adjust);
    const byTimestamp =
      rightTimestamp === leftTimestamp ? 0 : rightTimestamp > leftTimestamp ? 1 : -1;
    if (byTimestamp !== 0) return byTimestamp;
    return right.id.localeCompare(left.id);
  });
}
