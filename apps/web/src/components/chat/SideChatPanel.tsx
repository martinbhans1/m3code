/**
 * A side chat, in a tab beside its conversation: the side chat's own
 * messages, a box to ask the next thing, and "Add to chat" to bring what was
 * learned back into the main conversation.
 *
 * A side chat is its own agent session, so asking here never interrupts the
 * main agent. Its first message reaches its agent with the main conversation
 * so far (the server adds that), which is why a question here can lean on
 * everything said there.
 *
 * The composer is deliberately plain, like a message thread's: a side chat is
 * for a quick question, and it starts on the conversation's model and mode.
 */
import { buildSideChatStartCommand, type SideChatParent } from "@t3tools/client-runtime";
import { scopedThreadKey } from "@t3tools/client-runtime";
import {
  DEFAULT_PROVIDER_INTERACTION_MODE,
  type EnvironmentId,
  ThreadId,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { type LegendListRef } from "@legendapp/list/react";
import { CornerDownLeftIcon, MessageCircleQuestionIcon, PlusIcon } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { Button } from "~/components/ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { readEnvironmentApi } from "~/environmentApi";
import { retainThreadDetailSubscription } from "~/environments/runtime/service";
import { newCommandId, newMessageId } from "~/lib/utils";
import {
  derivePhase,
  deriveActiveWorkStartedAt,
  deriveTimelineEntries,
  createWorkLogSelector,
  isLatestTurnSettled,
} from "~/session-logic";
import { useStore } from "~/store";
import { createThreadSelectorByRef } from "~/storeSelectors";
import { AgentApprovals, StopAgentButton } from "./AgentControls";
import { MessagesTimeline, type MessagesTimelineSharedProps } from "./MessagesTimeline";

const MAX_COMPOSER_HEIGHT_PX = 220;
const NOOP = () => {};
const NOOP_IS_AT_END_CHANGE = (_isAtEnd: boolean) => {};
const EMPTY_TURN_DIFFS: MessagesTimelineSharedProps["turnDiffSummaryByAssistantMessageId"] =
  new Map();
const EMPTY_REVERT_COUNTS: MessagesTimelineSharedProps["revertTurnCountByUserMessageId"] =
  new Map();

export interface SideChatPanelProps {
  environmentId: EnvironmentId;
  /** The conversation this side chat sits beside. */
  parent: SideChatParent;
  /** The side chat's thread id; it may not exist yet, until its first message. */
  sideChatThreadId: string;
  /** Why nothing can be sent right now, or null. */
  disabledReason: string | null;
  /** Put a link to this side chat into the main conversation's composer. */
  onAddToChat: (sideChat: { id: ThreadId; title: string }) => void;
  /** Start another side chat beside the same conversation. */
  onNewSideChat: () => void;
  timelineProps: Pick<
    MessagesTimelineSharedProps,
    | "onImageExpand"
    | "markdownCwd"
    | "resolvedTheme"
    | "timestampFormat"
    | "workspaceRoot"
    | "skills"
    | "onOpenThread"
  >;
}

export function SideChatPanel(props: SideChatPanelProps) {
  const { environmentId, parent, sideChatThreadId } = props;
  const sideChatRef = useMemo<ScopedThreadRef>(
    () => ({ environmentId, threadId: ThreadId.make(sideChatThreadId) }),
    [environmentId, sideChatThreadId],
  );
  const threadSelector = useMemo(() => createThreadSelectorByRef(sideChatRef), [sideChatRef]);
  const sideChat = useStore(threadSelector);
  const exists = sideChat !== undefined;

  useEffect(() => {
    if (!exists) return;
    return retainThreadDetailSubscription(sideChatRef.environmentId, sideChatRef.threadId);
  }, [exists, sideChatRef]);

  const listRef = useRef<LegendListRef | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  // The first message is in flight until the side chat shows up from the server.
  const [startedAt, setStartedAt] = useState<string | null>(null);

  const deriveWorkLogEntries = useMemo(createWorkLogSelector, []);
  const workLogEntries = useMemo(
    () => deriveWorkLogEntries(sideChat?.activities ?? []),
    [deriveWorkLogEntries, sideChat?.activities],
  );
  const timelineEntries = useMemo(
    () =>
      sideChat
        ? deriveTimelineEntries(sideChat.messages, sideChat.proposedPlans, workLogEntries)
        : [],
    [sideChat, workLogEntries],
  );
  const phase = derivePhase(sideChat?.session ?? null);
  const latestTurn = sideChat?.latestTurn ?? null;
  const latestTurnSettled = isLatestTurnSettled(latestTurn, sideChat?.session ?? null);
  const isWorking = phase === "running" || (startedAt !== null && !exists);
  const activeWorkStartedAt = deriveActiveWorkStartedAt(
    latestTurn,
    sideChat?.session ?? null,
    startedAt,
  );
  const hasUserMessage = sideChat?.messages.some((message) => message.role === "user") ?? false;

  useEffect(() => {
    if (exists) setStartedAt(null);
  }, [exists]);

  // A new side chat is opened to type into straight away.
  useEffect(() => {
    if (!exists) textareaRef.current?.focus();
  }, [exists, sideChatThreadId]);

  useEffect(() => {
    const textarea = textareaRef.current;
    if (!textarea) return;
    textarea.style.height = "auto";
    textarea.style.height = `${Math.min(textarea.scrollHeight, MAX_COMPOSER_HEIGHT_PX)}px`;
  }, [draft]);

  const blockedReason =
    props.disabledReason ??
    (phase === "running" || (startedAt !== null && !exists) ? "Waiting for the reply…" : null);
  const canSend = blockedReason === null && !sending && draft.trim().length > 0;

  const send = useCallback(async () => {
    const text = draft.trim();
    if (!canSend || text.length === 0) return;
    const api = readEnvironmentApi(environmentId);
    if (!api) {
      setSendError("This environment is not connected.");
      return;
    }
    setSending(true);
    setSendError(null);
    const createdAt = new Date().toISOString();
    try {
      if (sideChat) {
        await api.orchestration.dispatchCommand({
          type: "thread.turn.start",
          commandId: newCommandId(),
          threadId: sideChat.id,
          message: { messageId: newMessageId(), role: "user", text, attachments: [] },
          modelSelection: sideChat.modelSelection,
          runtimeMode: sideChat.runtimeMode,
          interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
          createdAt,
        });
      } else {
        setStartedAt(createdAt);
        await api.orchestration.dispatchCommand(
          buildSideChatStartCommand({
            parent,
            threadId: sideChatRef.threadId,
            commandId: newCommandId(),
            messageId: newMessageId(),
            text,
            createdAt,
          }),
        );
      }
      setDraft("");
    } catch (error) {
      setStartedAt(null);
      setSendError(error instanceof Error ? error.message : "Could not send to the side chat.");
    } finally {
      setSending(false);
    }
  }, [canSend, draft, environmentId, parent, sideChat, sideChatRef.threadId]);

  const title = sideChat?.title ?? "New side chat";

  return (
    <div className="flex h-full min-h-0 flex-col" data-side-chat-panel={sideChatThreadId}>
      <div className="flex shrink-0 items-center gap-2 border-b border-border/60 px-3 py-2">
        <MessageCircleQuestionIcon className="size-4 shrink-0 text-muted-foreground" />
        <div className="min-w-0 flex-1">
          <div className="truncate font-medium text-sm">{title}</div>
          <div className="truncate text-muted-foreground text-xs">
            Side chat · its own agent, started with this conversation's context
          </div>
        </div>
        {sideChat && phase === "running" ? (
          <StopAgentButton
            threadRef={sideChatRef}
            title={title}
            turnId={sideChat.session?.activeTurnId}
          />
        ) : null}
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                variant="outline"
                size="xs"
                aria-disabled={!hasUserMessage || undefined}
                onClick={() => {
                  if (!sideChat || !hasUserMessage) return;
                  props.onAddToChat({ id: sideChat.id, title: sideChat.title });
                }}
              >
                Add to chat
              </Button>
            }
          />
          <TooltipPopup side="bottom">
            {hasUserMessage
              ? "Link this side chat in the main conversation's next message"
              : "Available after the first message"}
          </TooltipPopup>
        </Tooltip>
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label="New side chat"
                onClick={props.onNewSideChat}
              >
                <PlusIcon className="size-3.5" />
              </Button>
            }
          />
          <TooltipPopup side="bottom">New side chat</TooltipPopup>
        </Tooltip>
      </div>

      <div className="relative min-h-0 flex-1">
        {sideChat ? (
          <MessagesTimeline
            key={`side-chat:${sideChatThreadId}`}
            listRef={listRef}
            timelineEntries={timelineEntries}
            isWorking={isWorking}
            activeTurnInProgress={isWorking || !latestTurnSettled}
            activeTurnStartedAt={activeWorkStartedAt}
            latestTurn={latestTurn}
            turnDiffSummaryByAssistantMessageId={EMPTY_TURN_DIFFS}
            routeThreadKey={scopedThreadKey(sideChatRef)}
            onOpenTurnDiff={NOOP}
            revertTurnCountByUserMessageId={EMPTY_REVERT_COUNTS}
            onRevertUserMessage={NOOP}
            isRevertingCheckpoint={false}
            activeThreadEnvironmentId={environmentId}
            onIsAtEndChange={NOOP_IS_AT_END_CHANGE}
            {...props.timelineProps}
          />
        ) : (
          <div className="flex h-full flex-col items-center justify-center gap-2 px-6 text-center">
            <MessageCircleQuestionIcon className="size-6 text-muted-foreground/60" />
            <p className="text-muted-foreground text-sm">
              {startedAt !== null
                ? "Starting the side chat…"
                : "Ask a quick question without interrupting the main conversation. The side chat starts with everything said there so far."}
            </p>
          </div>
        )}
      </div>

      <div className="shrink-0 border-t border-border/60 p-2">
        {sideChat ? <AgentApprovals thread={sideChat} /> : null}
        {sendError ? <p className="px-1 pb-1 text-destructive text-xs">{sendError}</p> : null}
        <div className="flex items-end gap-2 rounded-xl border border-border/80 bg-background px-2 py-1.5 focus-within:border-ring">
          <textarea
            ref={textareaRef}
            value={draft}
            rows={1}
            placeholder={blockedReason ?? (exists ? "Ask a follow-up" : "Ask a side question")}
            aria-label="Side chat message"
            className="min-h-6 flex-1 resize-none bg-transparent py-0.5 text-sm outline-none placeholder:text-muted-foreground/70"
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault();
                void send();
              }
            }}
          />
          <Button
            size="icon-xs"
            aria-label="Send to side chat"
            disabled={!canSend}
            onClick={() => void send()}
          >
            <CornerDownLeftIcon className="size-3.5" />
          </Button>
        </div>
      </div>
    </div>
  );
}
