import { reconcileCreatedThread } from "../lib/optimisticThreadCreation";
import { pendingThreadCreations, usePendingThreadCreations } from "./use-pending-thread-creations";
import { useAtomValue } from "@effect/atom-react";
import {
  EMPTY_THREAD_DETAIL_ATOM,
  EMPTY_THREAD_DETAIL_STATE,
  createThreadDetailManager,
  derivePendingSecretRequests,
  getThreadDetailTargetKey,
  threadDetailStateAtom,
  type ThreadDetailState,
  type ThreadDetailTarget,
} from "@t3tools/client-runtime";
import type { EnvironmentId, OrchestrationThread, ThreadId, TurnId } from "@t3tools/contracts";
import { useEffect, useMemo } from "react";

import {
  clearCachedThreadDetail,
  loadCachedThreadDetail,
  saveCachedThreadDetail,
} from "../lib/storage";
import { derivePendingApprovals, derivePendingUserInputs } from "../lib/threadActivity";
import { appAtomRegistry } from "./atom-registry";
import {
  getEnvironmentClient,
  subscribeEnvironmentConnections,
} from "./environment-session-registry";
import { useThreadSelection } from "./use-thread-selection";

const THREAD_CACHE_PERSIST_DEBOUNCE_MS = 1_500;
const THREAD_PREFETCH_HOLD_MS = 8_000;

const cachePersistTimers = new Map<string, ReturnType<typeof setTimeout>>();
const cacheHydrationInFlight = new Set<string>();
const cacheKnownMisses = new Set<string>();
const prefetchHolds = new Map<
  string,
  {
    readonly release: () => void;
    timer: ReturnType<typeof setTimeout>;
  }
>();

function isThreadActivelyStreaming(thread: OrchestrationThread): boolean {
  for (let index = thread.messages.length - 1; index >= 0; index -= 1) {
    if (thread.messages[index]?.streaming) {
      return true;
    }
  }
  return false;
}

function cancelScheduledPersist(targetKey: string): void {
  const timer = cachePersistTimers.get(targetKey);
  if (timer !== undefined) {
    clearTimeout(timer);
    cachePersistTimers.delete(targetKey);
  }
}

function schedulePersistThreadDetail(
  target: { readonly environmentId: EnvironmentId; readonly threadId: ThreadId },
  thread: OrchestrationThread,
): void {
  const targetKey = getThreadDetailTargetKey(target);
  if (targetKey === null || isThreadActivelyStreaming(thread)) {
    return;
  }

  cancelScheduledPersist(targetKey);
  const timer = setTimeout(() => {
    cachePersistTimers.delete(targetKey);
    cacheKnownMisses.delete(targetKey);
    void saveCachedThreadDetail(target.environmentId, thread);
  }, THREAD_CACHE_PERSIST_DEBOUNCE_MS);
  cachePersistTimers.set(targetKey, timer);
}

function shouldKeepThreadDetailWarm(state: ThreadDetailState): boolean {
  const thread = state.data;
  if (!thread || state.isDeleted) {
    return false;
  }

  if (thread.latestTurn?.sourceProposedPlan) {
    return true;
  }

  const sessionStatus = thread.session?.status;
  if (sessionStatus && sessionStatus !== "idle" && sessionStatus !== "stopped") {
    return true;
  }

  return (
    derivePendingApprovals(thread.activities).length > 0 ||
    derivePendingUserInputs(thread.activities).length > 0 ||
    derivePendingSecretRequests(thread.activities, thread.latestTurn).length > 0
  );
}

const threadDetailManager = createThreadDetailManager({
  getRegistry: () => appAtomRegistry,
  getClient: (environmentId) => {
    const client = getEnvironmentClient(environmentId);
    return client ? client.orchestration : null;
  },
  getClientIdentity: (environmentId) => {
    return getEnvironmentClient(environmentId) ? environmentId : null;
  },
  subscribeClientChanges: subscribeEnvironmentConnections,
  retention: {
    idleTtlMs: 5 * 60 * 1_000,
    maxRetainedEntries: 24,
    shouldKeepWarm: (_target, state) => shouldKeepThreadDetailWarm(state),
  },
  onSnapshot: (target, thread) => {
    schedulePersistThreadDetail(target, thread);
  },
  onThreadUpdated: (target, thread) => {
    schedulePersistThreadDetail(target, thread);
  },
  onThreadDeleted: (target) => {
    const targetKey = getThreadDetailTargetKey(target);
    if (targetKey !== null) {
      cancelScheduledPersist(targetKey);
      cacheKnownMisses.add(targetKey);
    }
    void clearCachedThreadDetail(target.environmentId, target.threadId);
  },
});

/**
 * Hydrate a thread from the local disk cache if it is not already in memory.
 * Zero network cost — safe to call on press-in before navigation starts.
 */
export function primeThreadDetailFromCache(target: ThreadDetailTarget): void {
  const { environmentId, threadId } = target;
  const targetKey = getThreadDetailTargetKey(target);
  if (targetKey === null || environmentId === null || threadId === null) {
    return;
  }

  const current = threadDetailManager.getSnapshot(target);
  if (current.data !== null || current.isDeleted) {
    return;
  }

  if (cacheHydrationInFlight.has(targetKey) || cacheKnownMisses.has(targetKey)) {
    return;
  }

  cacheHydrationInFlight.add(targetKey);
  void loadCachedThreadDetail(environmentId, threadId)
    .then((cached) => {
      if (cached) {
        threadDetailManager.hydrate(target, cached);
      } else {
        cacheKnownMisses.add(targetKey);
      }
    })
    .finally(() => {
      cacheHydrationInFlight.delete(targetKey);
    });
}

/**
 * Start both local cache hydration and the live WebSocket thread subscription
 * ahead of navigation so the RPC overlaps with the screen transition.
 */
export function prefetchThreadDetail(target: ThreadDetailTarget): void {
  const targetKey = getThreadDetailTargetKey(target);
  if (targetKey === null) {
    return;
  }

  primeThreadDetailFromCache(target);

  const existing = prefetchHolds.get(targetKey);
  if (existing) {
    clearTimeout(existing.timer);
    existing.timer = setTimeout(() => {
      prefetchHolds.delete(targetKey);
      existing.release();
    }, THREAD_PREFETCH_HOLD_MS);
    return;
  }

  const release = threadDetailManager.retain(target);
  const timer = setTimeout(() => {
    prefetchHolds.delete(targetKey);
    release();
  }, THREAD_PREFETCH_HOLD_MS);
  prefetchHolds.set(targetKey, { release, timer });
}

/** Fetch the steps of an older turn the reader opened. */
export async function loadTurnActivities(
  target: ThreadDetailTarget,
  turnId: TurnId,
): Promise<void> {
  try {
    await threadDetailManager.loadTurnActivities(target, turnId);
  } catch (error) {
    console.warn("Failed to load the steps of an older turn", { turnId, error });
  }
}

export function useThreadDetail(target: ThreadDetailTarget): ThreadDetailState {
  const { environmentId, threadId } = target;
  const targetKey = getThreadDetailTargetKey(target);
  const pending = usePendingThreadCreations().find((entry) => entry.key === targetKey);

  useEffect(() => {
    if (pending?.status === "sending") return;
    primeThreadDetailFromCache({ environmentId, threadId });
    return threadDetailManager.watch({ environmentId, threadId });
  }, [environmentId, threadId, pending?.status]);

  const state = useAtomValue(
    targetKey !== null ? threadDetailStateAtom(targetKey) : EMPTY_THREAD_DETAIL_ATOM,
  );
  useEffect(() => {
    if (
      pending?.status === "accepted" &&
      state.data?.messages.some((m) => m.id === pending.command.message.messageId)
    ) {
      pendingThreadCreations.complete(pending.key);
    }
  }, [pending, state.data]);
  return useMemo(
    () =>
      pending?.thread
        ? {
            data: reconcileCreatedThread(pending.thread, state.data),
            error: null,
            isPending: pending.status === "sending",
            isDeleted: false,
          }
        : targetKey === null
          ? EMPTY_THREAD_DETAIL_STATE
          : state,
    [pending, state, targetKey],
  );
}

export function useSelectedThreadDetailState() {
  const { selectedThread } = useThreadSelection();
  const state = useThreadDetail({
    environmentId: selectedThread?.environmentId ?? null,
    threadId: selectedThread?.id ?? null,
  });

  return state;
}

export function useSelectedThreadDetail() {
  const state = useSelectedThreadDetailState();
  return useMemo(() => state.data, [state.data]);
}

export function retryThreadDetail(target: ThreadDetailTarget): void {
  threadDetailManager.retry(target);
}

// Fetch only the conversation the user is touching, using the existing bounded
// five-minute detail cache. Releasing a cancelled tap leaves no active watcher.
export function retainTouchedThread(target: ThreadDetailTarget): () => void {
  primeThreadDetailFromCache(target);
  return threadDetailManager.retain(target);
}
