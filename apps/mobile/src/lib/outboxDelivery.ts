import type { EnvironmentId, MessageId, ProjectId, ThreadId } from "@t3tools/contracts";
import type { ConnectedEnvironmentSummary } from "../state/remote-runtime-types";
import type { OutboxItem } from "./mobileOutbox";
import { scopedThreadKey } from "./scopedEntities";

type Connection = Pick<
  ConnectedEnvironmentSummary,
  "environmentId" | "connectionState" | "isRelayManaged"
>;

export function visibleTurns(
  items: readonly OutboxItem[],
  environments: readonly Connection[],
  accountId: string | undefined,
) {
  return items.filter((item) => {
    const env = environments.find((e) => e.environmentId === item.environmentId);
    return env && item.accountId === (env.isRelayManaged ? accountId : null);
  });
}

interface DrainState {
  readonly visible: readonly OutboxItem[];
  readonly connectedEnvironments: readonly Connection[];
  readonly threads: readonly {
    readonly environmentId: EnvironmentId;
    readonly id: ThreadId;
    readonly session: { readonly status: string } | null;
    readonly archivedAt: string | null;
    readonly worktreePath: string | null;
  }[];
  readonly projects: readonly { readonly environmentId: EnvironmentId; readonly id: ProjectId }[];
  readonly cached: Readonly<Partial<Record<EnvironmentId, unknown>>>;
  readonly retryAt: ReadonlyMap<MessageId, number>;
  readonly now: number;
}

export function nextOutboxTurn({
  visible,
  connectedEnvironments,
  threads,
  projects,
  cached,
  retryAt,
  now,
}: DrainState) {
  let next = Infinity;
  const seen = new Set<string>();
  for (const item of visible) {
    const { environmentId, command } = item;
    if (
      cached[environmentId] ||
      !connectedEnvironments.some(
        (env) => env.environmentId === environmentId && env.connectionState === "ready",
      )
    )
      continue;
    // A waiting head blocks only its own thread, including during retry backoff.
    const key = scopedThreadKey(environmentId, command.threadId);
    if (seen.has(key)) continue;
    seen.add(key);
    const thread = threads.find(
      (t) => t.environmentId === environmentId && t.id === command.threadId,
    );
    if (
      !thread &&
      !projects.some(
        (p) =>
          p.environmentId === environmentId && p.id === command.bootstrap?.createThread?.projectId,
      )
    )
      continue;
    if (
      thread?.archivedAt ||
      thread?.session?.status === "running" ||
      thread?.session?.status === "starting"
    )
      continue;
    if (thread && command.bootstrap?.prepareWorktree && !thread.worktreePath) continue;
    const retry = retryAt.get(command.message.messageId) ?? 0;
    if (retry > now) {
      next = Math.min(next, retry);
      continue;
    }
    return { kind: "send", item, alreadyCreated: !!thread } as const;
  }
  return Number.isFinite(next)
    ? ({ kind: "wait", until: next } as const)
    : ({ kind: "idle" } as const);
}
