import type { ScopedThreadRef, ThreadId } from "@t3tools/contracts";
import {
  ArrowUpRightIcon,
  BotIcon,
  CircleAlertIcon,
  LoaderCircleIcon,
  PlusIcon,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { deriveBackgroundWork, providerControlsSubagents } from "~/backgroundWork";
import { readEnvironmentApi } from "~/environmentApi";
import { retainThreadDetailSubscription } from "~/environments/runtime/service";
import { formatElapsed } from "~/session-logic";
import { selectSidebarThreadSummaryByRef, useStore } from "~/store";
import { createThreadSelectorByRef } from "~/storeSelectors";
import type { SidebarThreadSummary, Thread } from "~/types";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "../ui/popover";
import { AgentApprovals, StopAgentButton } from "./AgentControls";
import { BackgroundTaskRow } from "./BackgroundWorkBar";
import { subagentTranscriptLoader } from "./SubagentTranscript";

interface AgentsInspectorProps {
  parentRef: ScopedThreadRef;
  sideChats: readonly SidebarThreadSummary[];
  onOpenSideChat: (id?: ThreadId) => void;
}

// Read the same live shell summaries as the header. Opening or closing a
// detail panel must never start a second subscription or decide task state.
function activeStatus(thread: SidebarThreadSummary) {
  const { session, latestTurn } = thread;
  if (
    thread.archivedAt ||
    thread.doneAt ||
    session?.status === "closed" ||
    session?.status === "error" ||
    session?.orchestrationStatus === "interrupted"
  )
    return null;
  if (
    latestTurn &&
    latestTurn.state !== "running" &&
    session?.status !== "connecting" &&
    (!session?.activeTurnId || latestTurn.turnId === session.activeTurnId)
  )
    return null;
  if (thread.hasPendingApprovals) return "Approval needed";
  if (thread.hasPendingUserInput) return "Input needed";
  if (thread.session?.status === "running") return "Running";
  if (thread.session?.status === "connecting") return "Starting";
  return null;
}

export function ActiveSideChats({
  sideChats,
  onOpenSideChat,
}: Pick<AgentsInspectorProps, "sideChats" | "onOpenSideChat">) {
  const visible = sideChats
    .flatMap((chat) => {
      const label = activeStatus(chat);
      if (!label) return [];
      const attention = Boolean(chat.hasPendingApprovals || chat.hasPendingUserInput);
      return [{ chat, label, attention }];
    })
    .sort((a, b) => Number(b.attention) - Number(a.attention));
  if (!visible.length) return null;
  return (
    <div
      role="group"
      aria-label="Active side chats"
      aria-live="polite"
      className="flex max-h-28 shrink-0 flex-wrap gap-1.5 overflow-y-auto px-1 py-1.5"
    >
      {visible.map(({ chat, label, attention }) => {
        const name =
          /^(?:Delegate|Council) \u00b7 (.+?) \u00b7 /.exec(chat.title)?.[1] ||
          chat.title ||
          "Side chat";
        const Icon = attention ? CircleAlertIcon : LoaderCircleIcon;
        return (
          <button
            type="button"
            key={chat.id}
            title={chat.title}
            aria-label={`Open ${chat.title}, ${label}`}
            onClick={() => onOpenSideChat(chat.id)}
            className={`inline-flex max-w-full min-w-0 items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs transition-colors focus-visible:ring-2 focus-visible:ring-ring ${attention ? "border-warning/40 bg-warning/10 text-warning hover:bg-warning/20" : "border-border/70 bg-muted/40 text-muted-foreground hover:bg-accent hover:text-foreground"}`}
          >
            <Icon
              aria-hidden
              className={
                attention
                  ? "size-3.5 shrink-0"
                  : "size-3.5 shrink-0 text-primary motion-safe:animate-spin"
              }
            />
            <span className="max-w-48 truncate font-medium text-foreground">{name}</span>
            <span className="shrink-0">{label}</span>
            <ArrowUpRightIcon aria-hidden className="size-3.5 shrink-0" />
          </button>
        );
      })}
    </div>
  );
}

function status(thread: SidebarThreadSummary) {
  const active = activeStatus(thread);
  if (active) return active;
  if (thread.session?.status === "error" || thread.latestTurn?.state === "error") return "Error";
  if (thread.latestTurn?.state === "interrupted") return "Stopped";
  if (thread.attention?.state === "needs_you") return "Needs you";
  return thread.latestTurn?.state === "completed" ? "Completed" : "Idle";
}

function NativeAgents({ thread, now }: { thread: Thread; now: string }) {
  const { id, environmentId, activities, session } = thread;
  const sessionStatus = session?.orchestrationStatus ?? null;
  const tasks = useMemo(
    () =>
      deriveBackgroundWork({
        activities,
        sessionStatus,
        latestUserMessageAt: null,
        now: Date.now(),
      }).running.filter((task) => task.kind === "agent"),
    [activities, sessionStatus],
  );
  const controllable = providerControlsSubagents(session?.provider);
  const stop = useCallback(
    async (taskId: string) => {
      const api = readEnvironmentApi(environmentId);
      if (!api) throw new Error("This environment is not connected.");
      await api.orchestration.stopSubagent({ threadId: id, taskId });
    },
    [environmentId, id],
  );
  const load = useCallback(
    (taskId: string) => subagentTranscriptLoader(environmentId, id, taskId)(),
    [environmentId, id],
  );
  if (!tasks.length) return null;
  return (
    <ul className="ml-2 space-y-1 border-l pl-2">
      {tasks.map((task) => (
        <BackgroundTaskRow
          key={task.taskId}
          task={task}
          now={now}
          onStop={controllable ? stop : undefined}
          onLoadTranscript={controllable ? load : undefined}
        />
      ))}
    </ul>
  );
}

function AgentRow({
  summary,
  now,
  onOpen,
}: {
  summary: SidebarThreadSummary;
  now: string;
  onOpen?: () => void;
}) {
  const { environmentId, id, session, latestTurn } = summary;
  const threadRef = useMemo(() => ({ environmentId, threadId: id }), [environmentId, id]);
  const running = session?.status === "running";
  // The parent is already subscribed. Leave idle side chats on their cheap shell summaries.
  const needsDetail = running || summary.hasPendingApprovals || summary.runningSubagentCount > 0;
  const subscribe = summary.sideChat && needsDetail;
  useEffect(() => {
    if (subscribe) return retainThreadDetailSubscription(environmentId, id);
  }, [environmentId, id, subscribe]);
  const selector = useMemo(
    () => createThreadSelectorByRef(needsDetail || !summary.sideChat ? threadRef : null),
    [needsDetail, summary.sideChat, threadRef],
  );
  const thread = useStore(selector);
  const lastMessage = thread?.messages.at(-1);
  const activity = thread?.activities.at(-1);
  const progress = running
    ? lastMessage?.streaming
      ? lastMessage.text.slice(-150)
      : activity?.turnId === latestTurn?.turnId
        ? activity?.summary
        : null
    : summary.attention?.reason;
  const started =
    latestTurn?.state === "running"
      ? (latestTurn.startedAt ?? latestTurn.requestedAt)
      : session?.updatedAt;
  const title = summary.title || "Untitled conversation";
  return (
    <section aria-label={title} className="space-y-2 py-3">
      <div className="flex items-center gap-2">
        <div className="min-w-0 flex-1">
          <div className="truncate font-medium text-sm" title={title}>
            {title}
          </div>
          <div className="flex items-center gap-1.5 text-muted-foreground">
            <span
              className={
                summary.hasPendingApprovals || summary.hasPendingUserInput
                  ? "text-warning"
                  : running
                    ? "text-foreground"
                    : undefined
              }
            >
              {status(summary)}
            </span>
            {running && started ? (
              <span className="tabular-nums">{formatElapsed(started, now)}</span>
            ) : null}
            <span className="truncate">{thread?.modelSelection.model ?? session?.provider}</span>
          </div>
        </div>
        {onOpen ? (
          <Button size="xs" variant="outline" aria-label={`Open ${title}`} onClick={onOpen}>
            Open
          </Button>
        ) : null}
        {running ? (
          <StopAgentButton threadRef={threadRef} title={title} turnId={session.activeTurnId} />
        ) : null}
      </div>
      {progress ? (
        <p className="line-clamp-2 break-words text-muted-foreground">{progress}</p>
      ) : null}
      {thread && summary.hasPendingApprovals ? <AgentApprovals thread={thread} /> : null}
      {thread ? <NativeAgents thread={thread} now={now} /> : null}
    </section>
  );
}

function AgentList({
  parent,
  sideChats,
  onOpenSideChat,
}: { parent: SidebarThreadSummary | undefined } & Pick<
  AgentsInspectorProps,
  "sideChats" | "onOpenSideChat"
>) {
  const [now, setNow] = useState(() => new Date().toISOString());
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date().toISOString()), 1000);
    return () => clearInterval(timer);
  }, []);
  return (
    <>
      {parent ? (
        <>
          <p className="text-muted-foreground">Main conversation</p>
          <AgentRow summary={parent} now={now} />
        </>
      ) : null}
      <div className="flex items-center justify-between border-t pt-2">
        <span className="text-muted-foreground">Side chats ({sideChats.length})</span>
        <Button variant="ghost" size="xs" onClick={() => onOpenSideChat()}>
          <PlusIcon />
          New side chat <kbd className="text-muted-foreground">/side</kbd>
        </Button>
      </div>
      <div className="divide-y">
        {sideChats.map((side) => (
          <AgentRow key={side.id} summary={side} now={now} onOpen={() => onOpenSideChat(side.id)} />
        ))}
      </div>
    </>
  );
}

export function AgentsInspector({ parentRef, sideChats, onOpenSideChat }: AgentsInspectorProps) {
  const [open, setOpen] = useState(false);
  const parent = useStore((state) => selectSidebarThreadSummaryByRef(state, parentRef));
  const count = sideChats.reduce(
    (n, thread) => n + 1 + thread.runningSubagentCount,
    parent?.runningSubagentCount ?? 0,
  );
  const attention = sideChats.some((side) => side.hasPendingApprovals || side.hasPendingUserInput);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        aria-label="Agents and side chats"
        title="Agents and side chats"
        className="inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-md px-1.5 text-xs tabular-nums text-muted-foreground hover:bg-accent hover:text-foreground"
      >
        <BotIcon className="size-3.5" />
        <span className="hidden @lg/header-actions:inline">Agents</span>
        {count || null}
        {attention ? (
          <span
            role="status"
            aria-label="Side chat needs attention"
            className="size-1.5 rounded-full bg-warning"
          />
        ) : null}
      </PopoverTrigger>
      <PopoverPopup
        align="end"
        className="w-100 max-w-[calc(100vw-1rem)] text-xs"
        viewportClassName="max-h-[min(75dvh,var(--available-height))]"
      >
        <PopoverTitle className="mb-3 text-sm">Agents</PopoverTitle>
        {open ? (
          <AgentList
            parent={parent}
            sideChats={sideChats}
            onOpenSideChat={(id) => {
              setOpen(false);
              onOpenSideChat(id);
            }}
          />
        ) : null}
      </PopoverPopup>
    </Popover>
  );
}
