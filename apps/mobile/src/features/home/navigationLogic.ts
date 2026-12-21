export { sortThreads as sortNavigationThreads } from "@t3tools/shared/threadSort";

export const THREAD_PAGE_SIZE = 6;
export function visibleThreadPage<T>(
  threads: readonly T[],
  requestedCount = THREAD_PAGE_SIZE,
  minimumCount = THREAD_PAGE_SIZE,
): readonly T[] {
  return threads.slice(0, Math.max(minimumCount, requestedCount));
}
