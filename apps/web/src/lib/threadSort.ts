import { withSnoozeWake } from "@t3tools/client-runtime";
import type { ProjectId } from "@t3tools/contracts";
import type { SidebarProjectSortOrder, SidebarThreadSortOrder } from "@t3tools/contracts/settings";
import type { Thread } from "../types";

import {
  getThreadSortTimestamp as getSharedThreadSortTimestamp,
  sortThreads as sortSharedThreads,
  type ThreadSortInput as SharedThreadSortInput,
} from "@t3tools/shared/threadSort";

export { toSortableTimestamp } from "@t3tools/shared/threadSort";

export type ThreadSortInput = Pick<Thread, "createdAt" | "updatedAt"> &
  SharedThreadSortInput & {
    /** When the thread last woke from a snooze; counts as fresh activity. */
    snoozeWokeAt?: string | null | undefined;
  };

// A conversation coming back from a snooze lands at the top under either
// sort, as if it had just had activity, so the user notices it.
const withSnoozeWakeAdjuster = (timestamp: number, thread: ThreadSortInput) =>
  withSnoozeWake(timestamp, thread);

export function getThreadSortTimestamp(
  thread: ThreadSortInput,
  sortOrder: SidebarThreadSortOrder | Exclude<SidebarProjectSortOrder, "manual">,
): number {
  return getSharedThreadSortTimestamp(thread, sortOrder, withSnoozeWakeAdjuster);
}

export function sortThreads<T extends Pick<Thread, "id"> & ThreadSortInput>(
  threads: readonly T[],
  sortOrder: SidebarThreadSortOrder,
): T[] {
  return sortSharedThreads(threads, sortOrder, withSnoozeWakeAdjuster);
}

export function getLatestThreadForProject<
  T extends Pick<Thread, "id" | "projectId" | "archivedAt"> & ThreadSortInput,
>(threads: readonly T[], projectId: ProjectId, sortOrder: SidebarThreadSortOrder): T | null {
  return (
    sortThreads(
      threads.filter((thread) => thread.projectId === projectId && thread.archivedAt === null),
      sortOrder,
    )[0] ?? null
  );
}
