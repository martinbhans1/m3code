import * as React from "react";
import type { SidebarProjectSortOrder, SidebarThreadSortOrder } from "@t3tools/contracts/settings";
import {
  getThreadSortTimestamp,
  sortThreads,
  toSortableTimestamp,
  type ThreadSortInput,
} from "../lib/threadSort";
import type { SidebarThreadSummary, Thread } from "../types";
import {
  BACKGROUND_WORK_SILENCE_LIMIT_MS,
  isStaleRunningTurn,
} from "@t3tools/shared/agentAwareness";
import { cn } from "../lib/utils";
import { isLatestTurnSettled } from "../session-logic";

export const THREAD_SELECTION_SAFE_SELECTOR = "[data-thread-item], [data-thread-selection-safe]";
export const THREAD_JUMP_HINT_SHOW_DELAY_MS = 100;
// Visible sidebar rows are prewarmed into the thread-detail cache so opening a
// nearby thread usually reuses an already-hot subscription.
export const SIDEBAR_THREAD_PREWARM_LIMIT = 10;
export type SidebarNewThreadEnvMode = "local" | "worktree";
type SidebarProject = {
  id: string;
  name: string;
  createdAt?: string | undefined;
  updatedAt?: string | undefined;
};

export type ThreadTraversalDirection = "previous" | "next";

export interface ThreadStatusPill {
  label:
    | "Working"
    | "Connecting"
    | "Completed"
    | "Pending Approval"
    | "Awaiting Input"
    | "Plan Ready"
    | "Stalled"
    | "Waiting on You"
    | "Subagents Working"
    | "Failed";
  colorClass: string;
  dotClass: string;
  pulse: boolean;
  /** Extra line for the tooltip, e.g. what the agent is waiting on. */
  detail?: string | undefined;
}

const THREAD_STATUS_PRIORITY: Record<ThreadStatusPill["label"], number> = {
  // A broken thread is the most urgent thing on the list: nothing moves in it
  // until someone looks.
  Failed: 8,
  "Pending Approval": 7,
  "Awaiting Input": 6,
  // Outranks Working: in a collapsed project, one thread stuck on the user
  // matters more than another still churning.
  "Waiting on You": 5,
  Working: 4,
  Connecting: 4,
  "Subagents Working": 4,
  Stalled: 3,
  "Plan Ready": 2,
  Completed: 1,
};

export type ThreadStatusInput = Pick<
  SidebarThreadSummary,
  | "hasActionableProposedPlan"
  | "hasPendingApprovals"
  | "hasPendingUserInput"
  | "attention"
  | "interactionMode"
  | "latestTurn"
  | "session"
> & {
  /** Absent on callers that predate it; treated as none running. */
  runningSubagentCount?: number | undefined;
  lastVisitedAt?: string | undefined;
  updatedAt?: string | undefined;
};

export interface ThreadJumpHintVisibilityController {
  sync: (shouldShow: boolean) => void;
  dispose: () => void;
}

export function createThreadJumpHintVisibilityController(input: {
  delayMs: number;
  onVisibilityChange: (visible: boolean) => void;
  setTimeoutFn?: typeof globalThis.setTimeout;
  clearTimeoutFn?: typeof globalThis.clearTimeout;
}): ThreadJumpHintVisibilityController {
  const setTimeoutFn = input.setTimeoutFn ?? globalThis.setTimeout;
  const clearTimeoutFn = input.clearTimeoutFn ?? globalThis.clearTimeout;
  let isVisible = false;
  let timeoutId: NodeJS.Timeout | null = null;

  const clearPendingShow = () => {
    if (timeoutId === null) {
      return;
    }
    clearTimeoutFn(timeoutId);
    timeoutId = null;
  };

  return {
    sync: (shouldShow) => {
      if (!shouldShow) {
        clearPendingShow();
        if (isVisible) {
          isVisible = false;
          input.onVisibilityChange(false);
        }
        return;
      }

      if (isVisible || timeoutId !== null) {
        return;
      }

      timeoutId = setTimeoutFn(() => {
        timeoutId = null;
        isVisible = true;
        input.onVisibilityChange(true);
      }, input.delayMs);
    },
    dispose: () => {
      clearPendingShow();
    },
  };
}

export function useThreadJumpHintVisibility(): {
  showThreadJumpHints: boolean;
  updateThreadJumpHintsVisibility: (shouldShow: boolean) => void;
} {
  const [showThreadJumpHints, setShowThreadJumpHints] = React.useState(false);
  const controllerRef = React.useRef<ThreadJumpHintVisibilityController | null>(null);

  React.useEffect(() => {
    const controller = createThreadJumpHintVisibilityController({
      delayMs: THREAD_JUMP_HINT_SHOW_DELAY_MS,
      onVisibilityChange: (visible) => {
        setShowThreadJumpHints(visible);
      },
      setTimeoutFn: window.setTimeout.bind(window),
      clearTimeoutFn: window.clearTimeout.bind(window),
    });
    controllerRef.current = controller;

    return () => {
      controller.dispose();
      controllerRef.current = null;
    };
  }, []);

  const updateThreadJumpHintsVisibility = React.useCallback((shouldShow: boolean) => {
    controllerRef.current?.sync(shouldShow);
  }, []);

  return {
    showThreadJumpHints,
    updateThreadJumpHintsVisibility,
  };
}

/**
 * The agent's turn has ended but subagents it started are still out. Only
 * counted while the session is alive (a stopped or crashed session took its
 * subagents with it) and while the thread is still hearing from them: every
 * subagent progress update bumps the thread's `updatedAt`, so hours of
 * silence mean the "finished" report was lost, not that work is happening.
 */
export function hasLiveSubagents(thread: ThreadStatusInput, now: number): boolean {
  if ((thread.runningSubagentCount ?? 0) <= 0) return false;
  const status = thread.session?.orchestrationStatus;
  if (
    status !== "ready" &&
    status !== "running" &&
    status !== "starting" &&
    status !== "interrupted"
  ) {
    return false;
  }
  const lastActivityAt = Date.parse(thread.updatedAt ?? thread.session?.updatedAt ?? "");
  return !(now - lastActivityAt >= BACKGROUND_WORK_SILENCE_LIMIT_MS);
}

export function hasUnseenCompletion(thread: ThreadStatusInput): boolean {
  if (!thread.latestTurn?.completedAt) return false;
  // A turn the server ran on its own (an idle `/compact`) is housekeeping, not
  // news: it must not light the thread up as unread an hour after you left.
  if (thread.latestTurn.initiatedBy !== undefined) return false;
  const completedAt = Date.parse(thread.latestTurn.completedAt);
  if (Number.isNaN(completedAt)) return false;
  if (!thread.lastVisitedAt) return true;

  const lastVisitedAt = Date.parse(thread.lastVisitedAt);
  if (Number.isNaN(lastVisitedAt)) return true;
  return completedAt > lastVisitedAt;
}

/**
 * Statuses that mean the thread is holding something the user has not read yet.
 * Working/Connecting/Stalled are excluded: an agent still churning has produced
 * nothing to read, so the row stays quiet until it settles.
 */
const UNREAD_THREAD_STATUS_LABELS: ReadonlySet<ThreadStatusPill["label"]> = new Set([
  "Pending Approval",
  "Awaiting Input",
  "Waiting on You",
  "Failed",
  "Plan Ready",
  "Completed",
]);

export function isUnreadThreadStatus(status: ThreadStatusPill | null): boolean {
  return status !== null && UNREAD_THREAD_STATUS_LABELS.has(status.label);
}

/**
 * Collapsing a project hides the threads that are finished and already read.
 * Anything still carrying a status dot — working, waiting on the user, or
 * completed but unseen — stays in view, so collapsing every project leaves
 * exactly the list of threads that still want attention. The open thread is
 * kept too, otherwise the row would vanish from under the cursor the moment
 * reading it cleared its unread state.
 */
export function selectThreadsVisibleWhileCollapsed<T>(input: {
  threads: readonly T[];
  activeThreadKey: string | null;
  getThreadKey: (thread: T) => string;
  getStatus: (thread: T) => ThreadStatusPill | null;
}): T[] {
  const { activeThreadKey, getStatus, getThreadKey, threads } = input;
  return threads.filter(
    (thread) =>
      getStatus(thread) !== null ||
      (activeThreadKey !== null && getThreadKey(thread) === activeThreadKey),
  );
}

export function shouldClearThreadSelectionOnMouseDown(target: HTMLElement | null): boolean {
  if (target === null) return true;
  return !target.closest(THREAD_SELECTION_SAFE_SELECTOR);
}

// A double-click dispatches two `click` events before `dblclick`: the first has
// `detail === 1`, the second `detail === 2`. The second click must not run the
// row's single-click navigation, otherwise double-click-to-rename would also
// navigate. `MouseEvent.detail` is 0 for synthetic/keyboard activations, which
// still count as a normal single activation.
export function isTrailingDoubleClick(detail: number): boolean {
  return detail > 1;
}

export function resolveSidebarNewThreadEnvMode(input: {
  requestedEnvMode?: SidebarNewThreadEnvMode;
  defaultEnvMode: SidebarNewThreadEnvMode;
}): SidebarNewThreadEnvMode {
  return input.requestedEnvMode ?? input.defaultEnvMode;
}

export function resolveSidebarNewThreadSeedContext(input: {
  projectId: string;
  defaultEnvMode: SidebarNewThreadEnvMode;
  activeThread?: {
    projectId: string;
    branch: string | null;
    worktreePath: string | null;
  } | null;
  activeDraftThread?: {
    projectId: string;
    branch: string | null;
    worktreePath: string | null;
    envMode: SidebarNewThreadEnvMode;
  } | null;
}): {
  branch?: string | null;
  worktreePath?: string | null;
  envMode: SidebarNewThreadEnvMode;
} {
  if (input.defaultEnvMode === "worktree") {
    return {
      envMode: "worktree",
    };
  }

  if (input.activeDraftThread?.projectId === input.projectId) {
    return {
      branch: input.activeDraftThread.branch,
      worktreePath: input.activeDraftThread.worktreePath,
      envMode: input.activeDraftThread.envMode,
    };
  }

  if (input.activeThread?.projectId === input.projectId) {
    return {
      branch: input.activeThread.branch,
      worktreePath: input.activeThread.worktreePath,
      envMode: input.activeThread.worktreePath ? "worktree" : "local",
    };
  }

  return {
    envMode: input.defaultEnvMode,
  };
}

export function orderItemsByPreferredIds<TItem, TId>(input: {
  items: readonly TItem[];
  preferredIds: readonly TId[];
  getId: (item: TItem) => TId;
}): TItem[] {
  const { getId, items, preferredIds } = input;
  if (preferredIds.length === 0) {
    return [...items];
  }

  const itemsById = new Map(items.map((item) => [getId(item), item] as const));
  const preferredIdSet = new Set(preferredIds);
  const emittedPreferredIds = new Set<TId>();
  const ordered = preferredIds.flatMap((id) => {
    if (emittedPreferredIds.has(id)) {
      return [];
    }
    const item = itemsById.get(id);
    if (!item) {
      return [];
    }
    emittedPreferredIds.add(id);
    return [item];
  });
  const remaining = items.filter((item) => !preferredIdSet.has(getId(item)));
  return [...ordered, ...remaining];
}

export function getVisibleSidebarThreadIds<TThreadId>(
  renderedProjects: readonly {
    shouldShowThreadPanel?: boolean;
    renderedThreadIds: readonly TThreadId[];
  }[],
): TThreadId[] {
  return renderedProjects.flatMap((renderedProject) =>
    renderedProject.shouldShowThreadPanel === false ? [] : renderedProject.renderedThreadIds,
  );
}

export function getSidebarThreadIdsToPrewarm<TThreadId>(
  visibleThreadIds: readonly TThreadId[],
  limit = SIDEBAR_THREAD_PREWARM_LIMIT,
): TThreadId[] {
  return visibleThreadIds.slice(0, Math.max(0, limit));
}

export function resolveAdjacentThreadId<T>(input: {
  threadIds: readonly T[];
  currentThreadId: T | null;
  direction: ThreadTraversalDirection;
}): T | null {
  const { currentThreadId, direction, threadIds } = input;

  if (threadIds.length === 0) {
    return null;
  }

  if (currentThreadId === null) {
    return direction === "previous" ? (threadIds.at(-1) ?? null) : (threadIds[0] ?? null);
  }

  const currentIndex = threadIds.indexOf(currentThreadId);
  if (currentIndex === -1) {
    return null;
  }

  if (direction === "previous") {
    return currentIndex > 0 ? (threadIds[currentIndex - 1] ?? null) : null;
  }

  return currentIndex < threadIds.length - 1 ? (threadIds[currentIndex + 1] ?? null) : null;
}

export function isContextMenuPointerDown(input: {
  button: number;
  ctrlKey: boolean;
  isMac: boolean;
}): boolean {
  if (input.button === 2) return true;
  return input.isMac && input.button === 0 && input.ctrlKey;
}

export function resolveThreadRowClassName(input: {
  isActive: boolean;
  isSelected: boolean;
  isUnread: boolean;
}): string {
  const baseClassName =
    "h-8 w-full translate-x-0 cursor-pointer justify-start px-2 text-left select-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring sm:h-7";

  if (input.isSelected && input.isActive) {
    return cn(
      baseClassName,
      "bg-primary/22 text-foreground font-medium hover:bg-primary/26 hover:text-foreground dark:bg-primary/30 dark:hover:bg-primary/36",
    );
  }

  if (input.isSelected) {
    return cn(
      baseClassName,
      "bg-primary/15 text-foreground hover:bg-primary/19 hover:text-foreground dark:bg-primary/22 dark:hover:bg-primary/28",
    );
  }

  if (input.isActive) {
    return cn(
      baseClassName,
      "bg-accent/85 text-foreground font-medium hover:bg-accent hover:text-foreground dark:bg-accent/55 dark:hover:bg-accent/70",
    );
  }

  if (input.isUnread) {
    return cn(baseClassName, "text-foreground font-medium hover:bg-accent hover:text-foreground");
  }

  return cn(baseClassName, "text-muted-foreground hover:bg-accent hover:text-foreground");
}

export function resolveThreadStatusPill(input: {
  thread: ThreadStatusInput;
  /** Epoch milliseconds; defaults to now. Injected by tests. */
  now?: number;
}): ThreadStatusPill | null {
  const { thread } = input;

  if (thread.hasPendingApprovals) {
    return {
      label: "Pending Approval",
      colorClass: "text-amber-600 dark:text-amber-300/90",
      dotClass: "bg-amber-500 dark:bg-amber-300/90",
      pulse: false,
    };
  }

  if (thread.hasPendingUserInput) {
    return {
      label: "Awaiting Input",
      colorClass: "text-indigo-600 dark:text-indigo-300/90",
      dotClass: "bg-indigo-500 dark:bg-indigo-300/90",
      pulse: false,
    };
  }

  // Sticky like the "waiting on you" flag, not gated on unread: the thread
  // stays red until a later turn succeeds, which is when the server clears
  // the error. Checked after the blocking prompts (an open approval is the
  // more specific thing to do) and before running, because a session that
  // errored is not running whatever its turn row last said.
  if (
    thread.session?.status !== "running" &&
    thread.session?.status !== "connecting" &&
    (thread.session?.status === "error" ||
      thread.latestTurn?.state === "error" ||
      thread.session?.lastError !== undefined)
  ) {
    return {
      label: "Failed",
      colorClass: "text-red-600 dark:text-red-400/90",
      dotClass: "bg-red-500 dark:bg-red-400/90",
      pulse: false,
      detail: thread.session?.lastError,
    };
  }

  // A turn only leaves "running" because an event says so, and that event is
  // lost whenever the app is killed or a provider dies — so a thread can claim
  // to be working for weeks with nothing behind it. Those crowd out the threads
  // that really are working, which is the one thing this dot exists to show.
  if (
    isStaleRunningTurn({
      isRunning: thread.session?.status === "running" || thread.session?.status === "connecting",
      lastActivityAt: thread.session?.updatedAt ?? thread.updatedAt,
      now: input.now ?? Date.now(),
    })
  ) {
    return {
      label: "Stalled",
      colorClass: "text-orange-600 dark:text-orange-300/90",
      dotClass: "bg-orange-500 dark:bg-orange-300/90",
      pulse: false,
    };
  }

  if (thread.session?.status === "running") {
    return {
      label: "Working",
      colorClass: "text-sky-600 dark:text-sky-300/80",
      dotClass: "bg-sky-500 dark:bg-sky-300/80",
      pulse: true,
    };
  }

  if (thread.session?.status === "connecting") {
    return {
      label: "Connecting",
      colorClass: "text-sky-600 dark:text-sky-300/80",
      dotClass: "bg-sky-500 dark:bg-sky-300/80",
      pulse: true,
    };
  }

  if (hasLiveSubagents(thread, input.now ?? Date.now())) {
    const count = thread.runningSubagentCount ?? 0;
    return {
      label: "Subagents Working",
      // Violet-fuchsia rather than Working's sky: the agent's own turn is over,
      // but it is waiting on helpers, so it is not your move yet either.
      colorClass: "text-fuchsia-600 dark:text-fuchsia-300/90",
      dotClass: "bg-fuchsia-500 dark:bg-fuchsia-300/90",
      pulse: true,
      detail:
        count === 1
          ? "1 subagent still working; the agent picks up when it reports back"
          : `${count} subagents still working; the agent picks up when they report back`,
    };
  }

  // Deliberately not gated on unread, unlike Completed: the point of the flag
  // is that it survives a glance. Only a reply (which clears it server-side)
  // or an explicit dismiss takes it away.
  if (thread.attention?.state === "needs_you") {
    return {
      label: "Waiting on You",
      // Same purple as a question the agent is asking: both mean "your move".
      // The tooltip tells them apart.
      colorClass: "text-indigo-600 dark:text-indigo-300/90",
      dotClass: "bg-indigo-500 dark:bg-indigo-300/90",
      pulse: false,
      detail: thread.attention.reason ?? undefined,
    };
  }

  const hasPlanReadyPrompt =
    !thread.hasPendingUserInput &&
    thread.interactionMode === "plan" &&
    isLatestTurnSettled(thread.latestTurn, thread.session) &&
    thread.hasActionableProposedPlan;
  if (hasPlanReadyPrompt) {
    return {
      label: "Plan Ready",
      colorClass: "text-violet-600 dark:text-violet-300/90",
      dotClass: "bg-violet-500 dark:bg-violet-300/90",
      pulse: false,
    };
  }

  if (hasUnseenCompletion(thread)) {
    return {
      label: "Completed",
      colorClass: "text-emerald-600 dark:text-emerald-300/90",
      dotClass: "bg-emerald-500 dark:bg-emerald-300/90",
      pulse: false,
    };
  }

  return null;
}

/**
 * `resolveThreadStatusPill` with the row's last-visited timestamp folded in —
 * the "Completed" dot only means "completed since you last looked".
 */
export function resolveVisitedThreadStatusPill(
  thread: ThreadStatusInput,
  lastVisitedAt: string | null | undefined,
): ThreadStatusPill | null {
  return resolveThreadStatusPill({
    thread: {
      ...thread,
      ...(lastVisitedAt !== null && lastVisitedAt !== undefined ? { lastVisitedAt } : {}),
    },
  });
}

export function resolveProjectStatusIndicator(
  statuses: ReadonlyArray<ThreadStatusPill | null>,
): ThreadStatusPill | null {
  let highestPriorityStatus: ThreadStatusPill | null = null;

  for (const status of statuses) {
    if (status === null) continue;
    if (
      highestPriorityStatus === null ||
      THREAD_STATUS_PRIORITY[status.label] > THREAD_STATUS_PRIORITY[highestPriorityStatus.label]
    ) {
      highestPriorityStatus = status;
    }
  }

  return highestPriorityStatus;
}

export function getVisibleThreadsForProject<T extends Pick<Thread, "id">>(input: {
  threads: readonly T[];
  activeThreadId: T["id"] | undefined;
  isThreadListExpanded: boolean;
  previewLimit: number;
}): {
  hasHiddenThreads: boolean;
  visibleThreads: T[];
  hiddenThreads: T[];
} {
  const { activeThreadId, isThreadListExpanded, previewLimit, threads } = input;
  const hasHiddenThreads = threads.length > previewLimit;

  if (!hasHiddenThreads || isThreadListExpanded) {
    return {
      hasHiddenThreads,
      hiddenThreads: [],
      visibleThreads: [...threads],
    };
  }

  const previewThreads = threads.slice(0, previewLimit);
  if (!activeThreadId || previewThreads.some((thread) => thread.id === activeThreadId)) {
    return {
      hasHiddenThreads: true,
      hiddenThreads: threads.slice(previewLimit),
      visibleThreads: previewThreads,
    };
  }

  const activeThread = threads.find((thread) => thread.id === activeThreadId);
  if (!activeThread) {
    return {
      hasHiddenThreads: true,
      hiddenThreads: threads.slice(previewLimit),
      visibleThreads: previewThreads,
    };
  }

  const visibleThreadIds = new Set([...previewThreads, activeThread].map((thread) => thread.id));

  return {
    hasHiddenThreads: true,
    hiddenThreads: threads.filter((thread) => !visibleThreadIds.has(thread.id)),
    visibleThreads: threads.filter((thread) => visibleThreadIds.has(thread.id)),
  };
}

export function getFallbackThreadIdAfterDelete<
  T extends Pick<Thread, "id" | "projectId" | "createdAt" | "updatedAt"> & ThreadSortInput,
>(input: {
  threads: readonly T[];
  deletedThreadId: T["id"];
  sortOrder: SidebarThreadSortOrder;
  deletedThreadIds?: ReadonlySet<T["id"]>;
}): T["id"] | null {
  const { deletedThreadId, deletedThreadIds, sortOrder, threads } = input;
  const deletedThread = threads.find((thread) => thread.id === deletedThreadId);
  if (!deletedThread) {
    return null;
  }

  return (
    sortThreads(
      threads.filter(
        (thread) =>
          thread.projectId === deletedThread.projectId &&
          thread.id !== deletedThreadId &&
          !deletedThreadIds?.has(thread.id),
      ),
      sortOrder,
    )[0]?.id ?? null
  );
}
export function getProjectSortTimestamp(
  project: SidebarProject,
  projectThreads: readonly ThreadSortInput[],
  sortOrder: Exclude<SidebarProjectSortOrder, "manual">,
): number {
  if (projectThreads.length > 0) {
    return projectThreads.reduce(
      (latest, thread) => Math.max(latest, getThreadSortTimestamp(thread, sortOrder)),
      Number.NEGATIVE_INFINITY,
    );
  }

  if (sortOrder === "created_at") {
    return toSortableTimestamp(project.createdAt) ?? Number.NEGATIVE_INFINITY;
  }
  return toSortableTimestamp(project.updatedAt ?? project.createdAt) ?? Number.NEGATIVE_INFINITY;
}

export function sortProjectsForSidebar<
  TProject extends SidebarProject,
  TThread extends Pick<Thread, "projectId" | "createdAt" | "updatedAt"> & ThreadSortInput,
>(
  projects: readonly TProject[],
  threads: readonly TThread[],
  sortOrder: SidebarProjectSortOrder,
): TProject[] {
  if (sortOrder === "manual") {
    return [...projects];
  }

  const threadsByProjectId = new Map<string, TThread[]>();
  for (const thread of threads) {
    const existing = threadsByProjectId.get(thread.projectId) ?? [];
    existing.push(thread);
    threadsByProjectId.set(thread.projectId, existing);
  }

  return [...projects].toSorted((left, right) => {
    const rightTimestamp = getProjectSortTimestamp(
      right,
      threadsByProjectId.get(right.id) ?? [],
      sortOrder,
    );
    const leftTimestamp = getProjectSortTimestamp(
      left,
      threadsByProjectId.get(left.id) ?? [],
      sortOrder,
    );
    const byTimestamp =
      rightTimestamp === leftTimestamp ? 0 : rightTimestamp > leftTimestamp ? 1 : -1;
    if (byTimestamp !== 0) return byTimestamp;
    return left.name.localeCompare(right.name) || left.id.localeCompare(right.id);
  });
}

export interface NestedSidebarThread<T> {
  readonly thread: T;
  /** 0 for a top-level row; one more for each conversation it was spun off from. */
  readonly depth: number;
}

/** Past this, deeper spin-offs line up with the deepest indent rather than walking off the row. */
export const MAX_SIDEBAR_THREAD_NESTING_DEPTH = 2;

/**
 * Tucks each conversation that was spun off another under that one, keeping
 * the list's order otherwise. A group sits where its first member in the
 * incoming order would have, so with the list sorted newest first, a parent
 * rises with its busiest spin-off. A conversation whose source is not in the
 * list (archived, pinned, filtered out, in another project) stays top level.
 */
export function nestSpunOffThreads<T, TKey>(input: {
  readonly threads: ReadonlyArray<T>;
  readonly getKey: (thread: T) => TKey;
  readonly getSourceKey: (thread: T) => TKey | null;
}): NestedSidebarThread<T>[] {
  const { threads, getKey, getSourceKey } = input;
  const byKey = new Map<TKey, T>();
  for (const thread of threads) byKey.set(getKey(thread), thread);

  const parentOf = (thread: T): TKey | null => {
    const sourceKey = getSourceKey(thread);
    return sourceKey !== null && sourceKey !== getKey(thread) && byKey.has(sourceKey)
      ? sourceKey
      : null;
  };

  // A cycle cannot come from real spin-offs, but a broken record must not hide
  // its rows: anything whose chain loops stays top level.
  const rootOf = (thread: T): TKey | null => {
    const seen = new Set<TKey>([getKey(thread)]);
    let current = thread;
    for (;;) {
      const parentKey = parentOf(current);
      if (parentKey === null) return getKey(current);
      if (seen.has(parentKey)) return null;
      seen.add(parentKey);
      current = byKey.get(parentKey)!;
    }
  };

  const groupOf = new Map<TKey, TKey>();
  const children = new Map<TKey, T[]>();
  const roots: T[] = [];
  for (const thread of threads) {
    const key = getKey(thread);
    const root = rootOf(thread);
    const parentKey = root === null ? null : parentOf(thread);
    groupOf.set(key, root ?? key);
    if (parentKey === null) {
      roots.push(thread);
      continue;
    }
    const siblings = children.get(parentKey);
    if (siblings) siblings.push(thread);
    else children.set(parentKey, [thread]);
  }

  // Where each group first appears in the incoming order decides where it goes.
  const firstIndexByGroup = new Map<TKey, number>();
  threads.forEach((thread, index) => {
    const group = groupOf.get(getKey(thread))!;
    if (!firstIndexByGroup.has(group)) firstIndexByGroup.set(group, index);
  });
  const orderedRoots = roots.toSorted(
    (left, right) => firstIndexByGroup.get(getKey(left))! - firstIndexByGroup.get(getKey(right))!,
  );

  const nested: NestedSidebarThread<T>[] = [];
  const visit = (thread: T, depth: number) => {
    nested.push({ thread, depth: Math.min(depth, MAX_SIDEBAR_THREAD_NESTING_DEPTH) });
    for (const child of children.get(getKey(thread)) ?? []) visit(child, depth + 1);
  };
  for (const root of orderedRoots) visit(root, 0);
  return nested;
}
