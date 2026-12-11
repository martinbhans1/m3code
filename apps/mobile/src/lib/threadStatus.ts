import {
  resolveThreadAwarenessPhase,
  type ProjectThreadAwarenessInput,
} from "@t3tools/shared/agentAwareness";

type StatusInput = ProjectThreadAwarenessInput["thread"] & {
  interactionMode: string;
  hasActionableProposedPlan: boolean;
};
export function resolveMobileThreadStatus(
  thread: StatusInput,
  now: number,
  lastVisitedAt?: string,
): { color: string; label: string } | null {
  const phase = resolveThreadAwarenessPhase(thread, now);
  if (phase === "waiting_for_approval" || phase === "waiting_for_input")
    return { color: "#a855f7", label: "Waiting for you" };
  if (phase === "stale") return { color: "#eab308", label: "Stalled" };
  if (phase === "running" || phase === "starting")
    return { color: "#3b82f6", label: "Actively working" };
  if (phase === "failed") return { color: "#ef4444", label: "Error" };
  if (
    thread.interactionMode === "plan" &&
    thread.hasActionableProposedPlan &&
    thread.latestTurn?.completedAt
  )
    return { color: "#a855f7", label: "Plan ready" };
  if (
    phase === "completed" &&
    (!lastVisitedAt || (thread.latestTurn?.completedAt ?? "") > lastVisitedAt)
  )
    return { color: "#22c55e", label: "Completed" };
  return null;
}
