import {
  partitionSnoozedThreads,
  withSnoozeWake,
  type ThreadSnoozeFields,
} from "@t3tools/client-runtime";

interface ThreadActivityFields extends ThreadSnoozeFields {
  readonly createdAt: string;
  readonly updatedAt?: string | undefined;
}

/**
 * When a conversation last counts as active, for ordering lists: its last
 * update, lifted to the moment it woke from a snooze, so a woken conversation
 * lands at the top as if it had fresh activity.
 */
export function threadActivityMs(thread: ThreadActivityFields, nowMs?: number): number {
  const base = Date.parse(thread.updatedAt ?? thread.createdAt);
  return withSnoozeWake(Number.isNaN(base) ? 0 : base, thread, nowMs);
}

/**
 * Split the home list into the conversations to list and the Snoozed section.
 * While searching, snoozed conversations are listed with the rest so they stay
 * findable, and the Snoozed section is empty.
 */
export function splitHomeThreads<T extends ThreadSnoozeFields>(
  threads: ReadonlyArray<T>,
  options: { readonly nowMs: number; readonly searching: boolean },
): { readonly listed: ReadonlyArray<T>; readonly snoozed: ReadonlyArray<T> } {
  if (options.searching) return { listed: threads, snoozed: [] };
  const { awake, snoozed } = partitionSnoozedThreads(threads, options.nowMs);
  return { listed: awake, snoozed };
}
