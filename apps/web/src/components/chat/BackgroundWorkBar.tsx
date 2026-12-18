import {
  BotIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  LoaderIcon,
  SquareIcon,
  TerminalIcon,
} from "lucide-react";
import type { OrchestrationSubagentTranscript } from "@t3tools/contracts";
import { memo, useEffect, useMemo, useState } from "react";

import {
  summarizeBackgroundWork,
  type BackgroundTask,
  type BackgroundWork,
} from "../../backgroundWork";
import { formatElapsed } from "../../session-logic";
import { Button } from "../ui/button";
import { SubagentModelBadge } from "./SubagentModelBadge";
import { SubagentTranscript } from "./SubagentTranscript";

/** Stops one subagent. Rejects with the reason when it could not. */
export type StopBackgroundTask = (taskId: string) => Promise<void>;
/** Reads one subagent's own working (brief, text, thinking, tool calls). */
export type LoadBackgroundTaskTranscript = (
  taskId: string,
) => Promise<OrchestrationSubagentTranscript>;

function StopTaskButton({ task, onStop }: { task: BackgroundTask; onStop: StopBackgroundTask }) {
  const [stopping, setStopping] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <span className="flex shrink-0 items-center gap-1">
      {error ? (
        <span role="alert" className="max-w-48 truncate text-destructive" title={error}>
          {error}
        </span>
      ) : null}
      <Button
        size="icon-xs"
        variant="ghost"
        aria-label={`Stop subagent: ${task.title}`}
        title="Stop this subagent. The rest of the turn keeps going."
        disabled={stopping}
        onClick={() => {
          setStopping(true);
          setError(null);
          onStop(task.taskId).catch((cause: unknown) => {
            setStopping(false);
            setError(cause instanceof Error ? cause.message : "Could not stop it");
          });
        }}
      >
        {stopping ? (
          <LoaderIcon aria-hidden className="size-3 animate-spin" />
        ) : (
          <SquareIcon aria-hidden className="size-3 fill-current" />
        )}
      </Button>
    </span>
  );
}

export function BackgroundTaskRow({
  task,
  now,
  onStop,
  onLoadTranscript,
}: {
  task: BackgroundTask;
  now: string;
  onStop: StopBackgroundTask | undefined;
  onLoadTranscript: LoadBackgroundTaskTranscript | undefined;
}) {
  const [expanded, setExpanded] = useState(false);
  const loadWorking = useMemo(
    () =>
      onLoadTranscript && task.kind === "agent" ? () => onLoadTranscript(task.taskId) : undefined,
    [onLoadTranscript, task.kind, task.taskId],
  );
  const Icon = task.kind === "agent" ? BotIcon : TerminalIcon;
  // The subagent's own "doing X now" line beats the last raw step: it is
  // written to be read, where a step can be a bare tool name.
  const latestLine = task.currentActivity ?? task.steps.at(-1);
  const canExpand = loadWorking !== undefined || task.steps.length > 1;

  return (
    <li>
      <div className="flex items-start gap-1">
        <button
          type="button"
          className="flex min-w-0 flex-1 items-start gap-2 rounded-md px-1.5 py-1 text-left enabled:cursor-pointer enabled:hover:bg-accent"
          disabled={!canExpand}
          aria-expanded={canExpand ? expanded : undefined}
          onClick={() => setExpanded((open) => !open)}
        >
          <Icon aria-hidden className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
          <span className="min-w-0 flex-1">
            <span className="flex min-w-0 items-center gap-1.5">
              <span className="truncate text-foreground">{task.title}</span>
              {task.model ? <SubagentModelBadge model={task.model} /> : null}
            </span>
            {latestLine && !expanded ? (
              <span
                data-testid="background-task-now"
                className="block truncate text-muted-foreground"
              >
                {latestLine.text} · {formatElapsed(latestLine.at, now) ?? "0s"} ago
              </span>
            ) : null}
          </span>
          <span className="shrink-0 text-muted-foreground tabular-nums">
            {formatElapsed(task.startedAt, now) ?? "0s"}
          </span>
        </button>
        {onStop && task.kind === "agent" ? <StopTaskButton task={task} onStop={onStop} /> : null}
      </div>
      {expanded && loadWorking ? (
        <div className="mb-1 ml-7 border-border border-l pl-2">
          <SubagentTranscript load={loadWorking} live />
        </div>
      ) : expanded ? (
        <ol className="mb-1 ml-7 max-h-48 space-y-0.5 overflow-y-auto border-border border-l pl-2 text-muted-foreground">
          {task.steps.map((step, index) => (
            <li key={`${step.at}:${index}`} className="flex gap-2">
              <span className="min-w-0 flex-1 break-words">{step.text}</span>
              <span className="shrink-0 tabular-nums">
                {formatElapsed(step.at, now) ?? "0s"} ago
              </span>
            </li>
          ))}
        </ol>
      ) : null}
    </li>
  );
}

/**
 * Claude reports every shell command as a task, foreground ones included, and
 * nearly all end within seconds of starting. Only a command that has outlived
 * that, and the turn, is something to wait for.
 */
const COMMAND_MIN_AGE_MS = 30_000;

function RunningWork({
  tasks: allTasks,
  turnIsRunning,
  onStopTask,
  onLoadTranscript,
}: {
  tasks: ReadonlyArray<BackgroundTask>;
  turnIsRunning: boolean;
  onStopTask: StopBackgroundTask | undefined;
  onLoadTranscript: LoadBackgroundTaskTranscript | undefined;
}) {
  const [expanded, setExpanded] = useState(false);
  const [now, setNow] = useState(() => new Date().toISOString());
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date().toISOString()), 1_000);
    return () => clearInterval(timer);
  }, []);

  const tasks = allTasks.filter(
    (task) =>
      task.kind === "agent" ||
      (!turnIsRunning && Date.parse(now) - Date.parse(task.startedAt) >= COMMAND_MIN_AGE_MS),
  );
  if (tasks.length === 0) return null;

  const hasAgents = tasks.some((task) => task.kind === "agent");
  const lastActivityAt = tasks.reduce(
    (latest, task) => (task.lastActivityAt > latest ? task.lastActivityAt : latest),
    "",
  );
  const summary = summarizeBackgroundWork(tasks);

  return (
    <div className="rounded-xl border border-border bg-card/95 px-3 py-2 text-xs shadow-sm">
      <button
        type="button"
        className="flex w-full cursor-pointer items-center gap-2 text-left"
        aria-expanded={expanded}
        onClick={() => setExpanded((open) => !open)}
      >
        <span
          aria-hidden
          className="size-2 shrink-0 animate-pulse rounded-full bg-fuchsia-500 dark:bg-fuchsia-300/90"
        />
        <span className="min-w-0 flex-1 truncate text-foreground">
          {hasAgents && !turnIsRunning
            ? `Waiting on ${summary}. The agent continues when they report back.`
            : `${summary} running in the background`}
        </span>
        <span className="shrink-0 text-muted-foreground tabular-nums">
          active {formatElapsed(lastActivityAt, now) ?? "0s"} ago
        </span>
        {expanded ? (
          <ChevronDownIcon className="size-3.5 shrink-0 text-muted-foreground" />
        ) : (
          <ChevronRightIcon className="size-3.5 shrink-0 text-muted-foreground" />
        )}
      </button>
      {expanded ? (
        <ul className="mt-1.5 max-h-72 space-y-0.5 overflow-y-auto">
          {tasks.map((task) => (
            <BackgroundTaskRow
              key={task.taskId}
              task={task}
              now={now}
              onStop={onStopTask}
              onLoadTranscript={onLoadTranscript}
            />
          ))}
        </ul>
      ) : null}
    </div>
  );
}

/**
 * Says, right above the composer, whether anything is still working once the
 * agent's own turn is over, and whether it was cut off.
 */
export const BackgroundWorkBar = memo(function BackgroundWorkBar({
  work,
  turnIsRunning,
  canResume,
  onResume,
  onStopTask,
  onLoadTranscript,
}: {
  work: BackgroundWork;
  turnIsRunning: boolean;
  canResume: boolean;
  onResume: () => void;
  /** Left out when the thread's provider cannot stop a single subagent. */
  onStopTask?: StopBackgroundTask | undefined;
  /** Left out when the thread's provider keeps no readable subagent record. */
  onLoadTranscript?: LoadBackgroundTaskTranscript | undefined;
}) {
  const showInterrupted = work.interrupted.length > 0 && !turnIsRunning;
  if (work.running.length === 0 && !showInterrupted) return null;

  return (
    <div
      data-testid="background-work-bar"
      className="mx-auto mb-2 max-w-208 space-y-2 empty:hidden"
    >
      {work.running.length > 0 ? (
        <RunningWork
          tasks={work.running}
          turnIsRunning={turnIsRunning}
          onStopTask={onStopTask}
          onLoadTranscript={onLoadTranscript}
        />
      ) : null}
      {showInterrupted ? (
        <div className="flex items-center gap-3 rounded-xl border border-warning/40 bg-card/95 px-3 py-2 text-xs shadow-sm">
          <div className="min-w-0 flex-1">
            <p className="text-foreground">
              {summarizeBackgroundWork(work.interrupted)} stopped before finishing
              {work.running.length === 0 ? ". Nothing is running." : "."}
            </p>
            <p className="truncate text-muted-foreground">
              {work.interrupted.map((task) => task.title).join(", ")}
            </p>
          </div>
          <Button size="xs" variant="outline" disabled={!canResume} onClick={onResume}>
            Pick up the work
          </Button>
        </div>
      ) : null}
    </div>
  );
});
