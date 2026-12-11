import {
  type ChatAttachmentId,
  type ClientOrchestrationCommand,
  type EnvironmentId,
  type OrchestrationThread,
} from "@t3tools/contracts";
import type { EnvironmentScopedThreadShell } from "@t3tools/client-runtime";

export type CreateTurnCommand = Extract<ClientOrchestrationCommand, { type: "thread.turn.start" }>;
export function optimisticThread(command: CreateTurnCommand): OrchestrationThread {
  const seed = command.bootstrap?.createThread;
  if (!seed) throw new Error("New conversations require a thread seed.");
  if (seed.modelSelection === "default")
    throw new Error(
      "The desktop must resolve the default model before this conversation can be previewed.",
    );
  // A side chat seed names its conversation; the thread records it as its source.
  const { sideChatOf, ...threadSeed } = seed;
  return {
    ...threadSeed,
    modelSelection: seed.modelSelection,
    id: command.threadId,
    updatedAt: command.createdAt,
    latestTurn: null,
    archivedAt: null,
    pinnedAt: null,
    doneAt: null,
    attention: null,
    deletedAt: null,
    session: null,
    handoffThreadId: null,
    sourceThreadId: sideChatOf ?? null,
    sideChat: sideChatOf !== undefined,
    goal: null,
    tags: [],
    proposedPlans: [],
    activities: [],
    checkpoints: [],
    messages: [
      {
        id: command.message.messageId,
        role: "user",
        text: command.message.text,
        attachments: command.message.attachments.map((a, i) => ({
          type: a.type,
          name: a.name,
          mimeType: a.mimeType,
          sizeBytes: a.sizeBytes,
          id: `${command.message.messageId}-${i}` as ChatAttachmentId,
        })),
        turnId: null,
        replyToMessageId: null,
        streaming: false,
        createdAt: command.createdAt,
        updatedAt: command.createdAt,
      },
    ],
  };
}
export function optimisticShell(
  environmentId: EnvironmentId,
  thread: OrchestrationThread,
): EnvironmentScopedThreadShell {
  return {
    ...thread,
    environmentId,
    latestUserMessageAt: thread.createdAt,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    hasPendingFollowups: false,
    hasActionableProposedPlan: false,
    runningSubagentCount: 0,
  };
}

export interface PendingCreation {
  readonly key: string;
  readonly environmentId: EnvironmentId;
  readonly thread: OrchestrationThread | null;
  readonly command: CreateTurnCommand;
  readonly status: "sending" | "accepted" | "failed";
  readonly error: string | null;
}
/** Local creation survives navigation; retries keep the server's idempotency key. */
export function createOptimisticCreationStore() {
  let state: readonly PendingCreation[] = [];
  const sends = new Map<string, () => Promise<unknown>>();
  const listeners = new Set<() => void>();
  const expiryTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const publish = () => {
    for (const fn of listeners) fn();
  };
  const update = (key: string, patch: Partial<PendingCreation>) => {
    state = state.map((entry) => (entry.key === key ? { ...entry, ...patch } : entry));
    publish();
  };
  const complete = (key: string) => {
    if (!state.some((entry) => entry.key === key)) return;
    state = state.filter((entry) => entry.key !== key);
    sends.delete(key);
    clearTimeout(expiryTimers.get(key));
    expiryTimers.delete(key);
    publish();
  };
  const submit = (key: string) => {
    const send = sends.get(key);
    if (!send) return;
    update(key, { status: "sending", error: null });
    // Let the navigation commit before serializing/sending the first turn.
    setTimeout(() => {
      if (!sends.has(key)) return;
      void Promise.resolve()
        .then(send)
        .then(
          () => {
            if (sends.get(key) !== send) return;
            update(key, { status: "accepted" });
            sends.delete(key);
            // The server owns accepted creations; bound the local bridge if the
            // user leaves before the detail snapshot arrives. Failed drafts stay retryable.
            expiryTimers.set(
              key,
              setTimeout(() => complete(key), 5 * 60_000),
            );
            const accepted = state.filter((entry) => entry.status === "accepted");
            for (const old of accepted.slice(0, Math.max(0, accepted.length - 8)))
              complete(old.key);
          },
          (error: unknown) =>
            update(key, {
              status: "failed",
              error: error instanceof Error ? error.message : "Could not start this conversation.",
            }),
        );
    }, 0);
  };
  return {
    getSnapshot: () => state,
    subscribe: (fn: () => void) => {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    begin(environmentId: EnvironmentId, command: CreateTurnCommand, send: () => Promise<unknown>) {
      const key = `${environmentId}:${command.threadId}`;
      if (state.some((entry) => entry.key === key))
        return { environmentId, threadId: command.threadId };
      const thread =
        command.bootstrap?.createThread?.modelSelection === "default"
          ? null
          : optimisticThread(command);
      state = [...state, { key, environmentId, command, thread, status: "sending", error: null }];
      sends.set(key, send);
      submit(key);
      return { environmentId, threadId: command.threadId };
    },
    retry(key: string) {
      if (state.find((entry) => entry.key === key)?.status === "failed") submit(key);
    },
    complete,
    removeEnvironment(environmentId: EnvironmentId) {
      for (const entry of state.filter((entry) => entry.environmentId === environmentId))
        complete(entry.key);
    },
  };
}

/** Keep the first message visible if the shell/detail stream outruns turn acceptance. */
export function reconcileCreatedThread(
  local: OrchestrationThread,
  remote: OrchestrationThread | null,
): OrchestrationThread {
  if (!remote) return local;
  const message = local.messages[0];
  if (!message || remote.messages.some((entry) => entry.id === message.id)) return remote;
  return { ...remote, messages: [message, ...remote.messages] };
}

/** Bookkeeping must never hold an accepted conversation in its startup state. */
export function runPostCreationAction(
  action: () => Promise<unknown>,
  onFailure: (error: unknown, retry: () => void) => void,
): void {
  void Promise.resolve()
    .then(action)
    .catch((error) => onFailure(error, () => runPostCreationAction(action, onFailure)));
}
