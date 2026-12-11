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
import type { TurnId } from "@t3tools/contracts";
import { useEffect, useMemo } from "react";

import { derivePendingApprovals, derivePendingUserInputs } from "../lib/threadActivity";
import { appAtomRegistry } from "./atom-registry";
import {
  getEnvironmentClient,
  subscribeEnvironmentConnections,
} from "./environment-session-registry";
import { useThreadSelection } from "./use-thread-selection";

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
});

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

  useEffect(
    () =>
      pending?.status === "sending"
        ? undefined
        : threadDetailManager.watch({ environmentId, threadId }),
    [environmentId, threadId, pending?.status],
  );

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
export function prefetchThreadDetail(target: ThreadDetailTarget): () => void {
  return threadDetailManager.retain(target);
}
