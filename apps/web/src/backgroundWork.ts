import type { OrchestrationSessionStatus, OrchestrationThreadActivity } from "@t3tools/contracts";

/**
 * What a conversation has running behind its replies: subagents and background
 * commands, which outlive the turn that started them.
 */
export interface BackgroundTask {
  readonly taskId: string;
  readonly kind: "agent" | "command";
  readonly title: string;
  readonly startedAt: string;
  /** Last time it reported anything; its start when it has not yet. */
  readonly lastActivityAt: string;
  /** What it has reported doing, newest last. Commands report nothing. */
  readonly steps: ReadonlyArray<{ readonly at: string; readonly text: string }>;
}

export interface BackgroundWork {
  readonly running: ReadonlyArray<BackgroundTask>;
  /** Subagents cut off by their session ending, since the user last wrote. */
  readonly interrupted: ReadonlyArray<BackgroundTask>;
}

const EMPTY_BACKGROUND_WORK: BackgroundWork = { running: [], interrupted: [] };
const MAX_STEPS = 30;

// Background work lives inside the provider process, so none of it can be
// running once the process is gone, whatever the last event said.
const LIVE_SESSION_STATUSES: ReadonlySet<OrchestrationSessionStatus> = new Set([
  "starting",
  "running",
  "ready",
  "interrupted",
]);

function taskKind(taskType: unknown): BackgroundTask["kind"] | null {
  if (taskType === "local_agent" || taskType === "local_workflow") return "agent";
  return taskType === "local_bash" ? "command" : null;
}

export function isSessionEndedTask(activity: OrchestrationThreadActivity): boolean {
  return (
    activity.kind === "task.completed" &&
    (activity.payload as { endedBy?: unknown } | null)?.endedBy === "session"
  );
}

export function deriveBackgroundWork(input: {
  readonly activities: ReadonlyArray<OrchestrationThreadActivity>;
  readonly sessionStatus: OrchestrationSessionStatus | null;
  readonly latestUserMessageAt: string | null;
}): BackgroundWork {
  const tasks = new Map<
    string,
    Omit<BackgroundTask, "lastActivityAt" | "steps"> & {
      lastActivityAt: string;
      steps: Array<{ at: string; text: string }>;
    }
  >();
  const ended = new Map<string, "normal" | "session">();

  for (const activity of input.activities) {
    if (!activity.kind.startsWith("task.")) continue;
    const payload = activity.payload as Record<string, unknown> | null;
    const taskId = payload?.taskId;
    if (typeof taskId !== "string") continue;
    const detail = typeof payload?.detail === "string" ? payload.detail : null;

    if (activity.kind === "task.started") {
      const kind = taskKind(payload?.taskType);
      if (kind === null) continue;
      tasks.set(taskId, {
        taskId,
        kind,
        title: detail ?? (kind === "agent" ? "Subagent" : "Background command"),
        startedAt: activity.createdAt,
        lastActivityAt: activity.createdAt,
        steps: [],
      });
    } else if (activity.kind === "task.progress") {
      const task = tasks.get(taskId);
      if (!task) continue;
      task.lastActivityAt = activity.createdAt;
      if (detail) {
        task.steps.push({ at: activity.createdAt, text: detail });
        if (task.steps.length > MAX_STEPS) task.steps.shift();
      }
    } else if (activity.kind === "task.completed") {
      ended.set(taskId, isSessionEndedTask(activity) ? "session" : "normal");
    }
  }

  const sessionIsLive =
    input.sessionStatus !== null && LIVE_SESSION_STATUSES.has(input.sessionStatus);
  const running: BackgroundTask[] = [];
  const interrupted: BackgroundTask[] = [];
  for (const task of tasks.values()) {
    const end = ended.get(task.taskId);
    if (end === "normal") continue;
    if (end === undefined && sessionIsLive) {
      running.push(task);
    } else if (
      task.kind === "agent" &&
      // Once the user has written again they have dealt with it.
      (input.latestUserMessageAt === null || task.startedAt > input.latestUserMessageAt)
    ) {
      interrupted.push(task);
    }
  }
  if (running.length === 0 && interrupted.length === 0) return EMPTY_BACKGROUND_WORK;
  const rank = (task: BackgroundTask) => (task.kind === "agent" ? 0 : 1);
  running.sort(
    (left, right) => rank(left) - rank(right) || left.startedAt.localeCompare(right.startedAt),
  );
  return { running, interrupted };
}

export function summarizeBackgroundWork(tasks: ReadonlyArray<BackgroundTask>): string {
  const agents = tasks.filter((task) => task.kind === "agent").length;
  const commands = tasks.length - agents;
  return [
    agents > 0 ? `${agents} ${agents === 1 ? "subagent" : "subagents"}` : null,
    commands > 0 ? `${commands} ${commands === 1 ? "command" : "commands"}` : null,
  ]
    .filter((part) => part !== null)
    .join(" and ");
}

export function buildResumeInterruptedPrompt(tasks: ReadonlyArray<BackgroundTask>): string {
  return [
    "The session ended before these subagents reported back, so they are no longer running and will not report:",
    "",
    ...tasks.map((task) => `- ${task.title}`),
    "",
    "Check what they had already finished, then pick the work up from there.",
  ].join("\n");
}
