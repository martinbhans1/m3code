import type { OrchestrationSessionStatus, OrchestrationThreadActivity } from "@t3tools/contracts";
import { BACKGROUND_WORK_SILENCE_LIMIT_MS } from "@t3tools/shared/agentAwareness";

/**
 * What a conversation has running behind its replies: subagents and background
 * commands, which outlive the turn that started them.
 */
export interface BackgroundTask {
  readonly taskId: string;
  readonly kind: "agent" | "command";
  readonly title: string;
  /** The model a subagent is running on, once the provider has said. */
  readonly model: string | null;
  readonly startedAt: string;
  /** Last time it reported anything; its start when it has not yet. */
  readonly lastActivityAt: string;
  /** What it has reported doing, newest last. Commands report nothing. */
  readonly steps: ReadonlyArray<{ readonly at: string; readonly text: string }>;
  /**
   * A subagent's own present-tense line about what it is doing right now,
   * refreshed by the provider about every 30 seconds. Null until the first.
   */
  readonly currentActivity: { readonly at: string; readonly text: string } | null;
}

export interface BackgroundWork {
  readonly running: ReadonlyArray<BackgroundTask>;
  /** Subagents cut off by their session ending, since the user last wrote. */
  readonly interrupted: ReadonlyArray<BackgroundTask>;
}

const EMPTY_BACKGROUND_WORK: BackgroundWork = { running: [], interrupted: [] };
const MAX_STEPS = 30;
/** Past this, cut-off work is history rather than something to pick up. */
const INTERRUPTED_NOTICE_MAX_AGE_MS = 3 * 24 * 60 * 60 * 1000;

// Background work lives inside the provider process, so none of it can be
// running once the process is gone, whatever the last event said. "error" is
// a failed turn, which the process and its helpers survive.
const LIVE_SESSION_STATUSES: ReadonlySet<OrchestrationSessionStatus> = new Set([
  "starting",
  "running",
  "ready",
  "interrupted",
  "error",
]);

/** Whether a task's provider type is a subagent (as opposed to a shell command). */
export function isSubagentTaskType(taskType: unknown): boolean {
  return taskType === "local_agent" || taskType === "local_workflow";
}

function taskKind(taskType: unknown): BackgroundTask["kind"] | null {
  if (isSubagentTaskType(taskType)) return "agent";
  return taskType === "local_bash" ? "command" : null;
}

/**
 * Whether a thread's provider can stop one subagent without stopping the turn
 * and read back each subagent's own working. Only Claude reports subagents as
 * tasks and offers both today.
 */
export function providerControlsSubagents(providerName: string | null | undefined): boolean {
  return providerName === "claudeAgent";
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
  readonly now: number;
}): BackgroundWork {
  const tasks = new Map<
    string,
    Omit<BackgroundTask, "lastActivityAt" | "steps" | "model" | "currentActivity"> & {
      model: string | null;
      lastActivityAt: string;
      steps: Array<{ at: string; text: string }>;
      currentActivity: { at: string; text: string } | null;
    }
  >();
  const ended = new Map<string, { bySession: boolean; at: string; exit: boolean }>();

  for (const activity of input.activities) {
    if (!activity.kind.startsWith("task.")) continue;
    const payload = activity.payload as Record<string, unknown> | null;
    const taskId = payload?.taskId;
    if (typeof taskId !== "string") continue;
    const detail = typeof payload?.detail === "string" ? payload.detail : null;
    const model = typeof payload?.model === "string" && payload.model ? payload.model : null;

    if (activity.kind === "task.started") {
      const previous = tasks.get(taskId);
      const kind = taskKind(payload?.taskType) ?? previous?.kind ?? null;
      if (kind === null) continue;
      // A resumed agent starts again under the id it already finished with.
      if (previous) ended.delete(taskId);
      tasks.set(taskId, {
        taskId,
        kind,
        title: detail ?? (kind === "agent" ? "Subagent" : "Background command"),
        model: model ?? previous?.model ?? null,
        startedAt: activity.createdAt,
        lastActivityAt: activity.createdAt,
        steps: [],
        currentActivity: null,
      });
    } else if (activity.kind === "task.progress") {
      const task = tasks.get(taskId);
      if (!task) continue;
      task.lastActivityAt = activity.createdAt;
      if (model) task.model = model;
      const summary = typeof payload?.summary === "string" ? payload.summary.trim() : "";
      if (summary) task.currentActivity = { at: activity.createdAt, text: summary };
      if (detail) {
        task.steps.push({ at: activity.createdAt, text: detail });
        if (task.steps.length > MAX_STEPS) task.steps.shift();
      }
    } else if (activity.kind === "task.completed") {
      const task = tasks.get(taskId);
      if (task && model) task.model = model;
      ended.set(taskId, {
        bySession: isSessionEndedTask(activity),
        at: activity.createdAt,
        exit: payload?.endedOn === "session.exited",
      });
    }
  }

  const sessionIsLive =
    input.sessionStatus !== null && LIVE_SESSION_STATUSES.has(input.sessionStatus);
  const running: BackgroundTask[] = [];
  const interrupted: BackgroundTask[] = [];
  for (const task of tasks.values()) {
    const end = ended.get(task.taskId);
    if (end && !end.bySession) continue;
    const isSilent =
      input.now - Date.parse(task.lastActivityAt) >= BACKGROUND_WORK_SILENCE_LIMIT_MS;
    if (end === undefined && sessionIsLive && !isSilent) {
      running.push(task);
      continue;
    }
    if (task.kind !== "agent") continue;
    // Once the user has written after the cut-off they have dealt with it. A
    // close recorded when the next session started says nothing about when the
    // work really stopped, so the last thing it reported stands in for that.
    const cutOffAt = end?.exit ? end.at : task.lastActivityAt;
    if (input.now - Date.parse(cutOffAt) > INTERRUPTED_NOTICE_MAX_AGE_MS) continue;
    if (input.latestUserMessageAt !== null && cutOffAt <= input.latestUserMessageAt) continue;
    interrupted.push(task);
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
