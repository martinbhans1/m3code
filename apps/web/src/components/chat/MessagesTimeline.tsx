import {
  type EnvironmentId,
  type MessageId,
  type ScopedThreadRef,
  type ServerProviderSkill,
  type ThreadId,
  type TurnId,
} from "@t3tools/contracts";
import { parseScopedThreadKey } from "@t3tools/client-runtime";
import { isIdleCompactionMessageId } from "@t3tools/shared/idleCompaction";
import {
  createContext,
  Fragment,
  lazy,
  memo,
  Suspense,
  use,
  useCallback,
  useDeferredValue,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { LegendList, type LegendListRef } from "@legendapp/list/react";
import { FileDiff } from "@pierre/diffs/react";
import {
  deriveTimelineEntries,
  workEntryIndicatesToolFailure,
  workEntryIndicatesToolNeutralStatus,
  workEntryIndicatesToolSuccess,
  workLogEntryIsToolLike,
} from "../../session-logic";
import { type TurnDiffSummary } from "../../types";
import { summarizeTurnDiffStats } from "../../lib/turnDiffTree";
import {
  getRenderablePatch,
  resolveDiffThemeName,
  resolveFileDiffPath,
} from "../../lib/diffRendering";
import ChatMarkdown, { LocalMarkdownImage } from "../ChatMarkdown";
import {
  ArrowRightIcon,
  BotIcon,
  BrainIcon,
  CheckIcon,
  ChevronDownIcon,
  HistoryIcon,
  ChevronRightIcon,
  ChevronUpIcon,
  CircleAlertIcon,
  EyeIcon,
  FileDiffIcon,
  FileTextIcon,
  GitBranchIcon,
  GlobeIcon,
  HammerIcon,
  MessageCircleIcon,
  MessagesSquareIcon,
  MousePointerClickIcon,
  PaintbrushIcon,
  MinusIcon,
  SquarePenIcon,
  TerminalIcon,
  Undo2Icon,
  WrenchIcon,
  XIcon,
  ZapIcon,
} from "lucide-react";
import { Button } from "../ui/button";
import { buildExpandedImagePreview, ExpandedImagePreview } from "./ExpandedImagePreview";
import { ChatImage } from "./ChatImage";
import { ProposedPlanCard } from "./ProposedPlanCard";
import { HtmlRenderCard } from "./HtmlRenderFrame";
import { useRightPanelStore } from "../../rightPanelStore";
import { DiffStatLabel, hasNonZeroStat } from "./DiffStatLabel";
import { ChangedFilesTree } from "./ChangedFilesTree";
import { MessageCopyButton } from "./MessageCopyButton";
import { SubagentModelBadge } from "./SubagentModelBadge";
import { SubagentTranscript, subagentTranscriptLoader } from "./SubagentTranscript";
import {
  computeStableMessagesTimelineRows,
  MAX_VISIBLE_WORK_LOG_ENTRIES,
  deriveDeferredTurnIds,
  deriveMessagesTimelineRows,
  normalizeCompactToolLabel,
  resolveAssistantMessageCopyState,
  type StableMessagesTimelineRowsState,
  type MessagesTimelineRow,
  type TimelineLatestTurn,
} from "./MessagesTimeline.logic";
import { TerminalContextInlineChip } from "./TerminalContextInlineChip";
import { TimelineMinimap } from "./TimelineMinimap";
import { TimelineFindBar } from "./TimelineFindBar";
import {
  collectTextMatchRanges,
  findTimelineMatches,
  normalizeTimelineFindQuery,
  stepTimelineFindIndex,
  TIMELINE_FIND_CURRENT_HIGHLIGHT,
  TIMELINE_FIND_HIGHLIGHT,
  type TimelineFindMatch,
} from "./timelineFind";
import {
  deriveTimelineMinimapItems,
  resolveTimelineMinimapCurrentIndex,
  resolveTimelineMinimapHasPersistentGutter,
  resolveTimelineMinimapHitStripWidth,
  type TimelineMinimapItem,
} from "./timelineMinimapItems";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import {
  deriveDisplayedUserMessageState,
  type ParsedTerminalContextEntry,
} from "~/lib/terminalContext";
import {
  extractTrailingElementContexts,
  type ParsedElementContextEntry,
} from "~/lib/elementContext";
import {
  extractTrailingPreviewAnnotation,
  type ParsedPreviewAnnotation,
} from "~/lib/previewAnnotation";
import { cn } from "~/lib/utils";
import { loadTurnActivities } from "~/environments/runtime/service";
import { useLiveThoughtText } from "~/liveThoughtStore";
import { formatQuoteBlocksForDisplay } from "~/quoteSelection";
import { type TimestampFormat } from "@t3tools/contracts/settings";
import {
  formatChatTimestampTooltip,
  formatRelativeTimeLabel,
  formatShortTimestamp,
} from "../../timestampFormat";
import type { MessageThreadSummary } from "../../messageThreads";

import {
  buildInlineTerminalContextText,
  formatInlineTerminalContextLabel,
  textContainsInlineTerminalContextLabels,
} from "./userMessageTerminalContexts";
import { SkillInlineText } from "./SkillInlineText";
import { formatWorkspaceRelativePath } from "../../filePathDisplay";
import {
  buildReviewCommentRenderablePatch,
  formatReviewCommentFence,
  parseReviewCommentMessageSegments,
  type ReviewCommentContext,
} from "../../reviewCommentContext";

// Loaded on first open: the preview stack (and the parsers behind it) never
// weighs on the timeline itself.
const AttachmentPreviewDialog = lazy(() => import("../files/preview/AttachmentPreviewDialog"));

// ---------------------------------------------------------------------------
// Context — shared state consumed by every row component via Context.
// Propagates through LegendList's memo boundaries for shared callbacks and
// non-row-scoped state. `nowIso` is intentionally excluded — self-ticking
// components (WorkingTimer, LiveElapsed) handle it.
// ---------------------------------------------------------------------------

interface TimelineRowSharedState {
  timestampFormat: TimestampFormat;
  routeThreadKey: string;
  threadRef: ScopedThreadRef | null;
  markdownCwd: string | undefined;
  resolvedTheme: "light" | "dark";
  workspaceRoot: string | undefined;
  skills: ReadonlyArray<Pick<ServerProviderSkill, "name" | "displayName">>;
  activeThreadEnvironmentId: EnvironmentId;
  onRevertUserMessage: (messageId: MessageId) => void;
  onImageExpand: (preview: ExpandedImagePreview) => void;
  onOpenTurnDiff: (turnId: TurnId, filePath?: string) => void;
  onToggleTurnFold: (turnId: TurnId) => void;
  /**
   * Navigate to another thread. Passed in rather than calling `useNavigate`
   * here on purpose: this module is pulled in by a `renderToStaticMarkup` test
   * through a timed dynamic import, and importing the router would both bloat
   * that graph and put a router hook in a tree that has no RouterProvider.
   */
  onOpenThread: (threadId: ThreadId) => void;
  /** Open the side thread hanging off a message (or start one on it). */
  onOpenMessageThread: (anchorMessageId: MessageId) => void;
  /** Whether side threads can be started here at all — off in the panel itself. */
  messageThreadsEnabled: boolean;
}

interface TimelineRowActivityState {
  isWorking: boolean;
  isRevertingCheckpoint: boolean;
  activeTurnInProgress: boolean;
}

const TimelineRowCtx = createContext<TimelineRowSharedState>(null!);
const TimelineRowActivityCtx = createContext<TimelineRowActivityState>(null!);
const TIMELINE_LIST_HEADER = <div className="h-3 sm:h-4" />;
const TIMELINE_LIST_FOOTER = <div className="h-3 sm:h-4" />;
const EMPTY_TIMELINE_SKILLS: ReadonlyArray<Pick<ServerProviderSkill, "name" | "displayName">> = [];
// Module-level so the default does not change identity per render and defeat
// the sharedState memo.
const NOOP_OPEN_THREAD = (): void => {};
const NOOP_OPEN_MESSAGE_THREAD = (): void => {};
const EMPTY_MESSAGE_THREADS: ReadonlyMap<MessageId, MessageThreadSummary> = new Map();
const NOOP_FIND_CLOSE = (): void => {};
const NOOP_FIND_QUERY_CHANGE = (): void => {};
const EMPTY_FIND_MATCHES: ReadonlyArray<TimelineFindMatch> = [];

// ---------------------------------------------------------------------------
// Props (public API)
// ---------------------------------------------------------------------------

interface MessagesTimelineProps {
  isWorking: boolean;
  activeTurnInProgress: boolean;
  activeTurnStartedAt: string | null;
  listRef: React.RefObject<LegendListRef | null>;
  timelineEntries: ReturnType<typeof deriveTimelineEntries>;
  latestTurn: TimelineLatestTurn | null;
  turnDiffSummaryByAssistantMessageId: Map<MessageId, TurnDiffSummary>;
  routeThreadKey: string;
  onOpenTurnDiff: (turnId: TurnId, filePath?: string) => void;
  /**
   * Navigate to another thread (the handoff link). Optional so the many
   * render-only fixtures do not have to stub navigation they never exercise;
   * ChatView, the only production caller, always passes it.
   */
  onOpenThread?: ((threadId: ThreadId) => void) | undefined;
  revertTurnCountByUserMessageId: Map<MessageId, number>;
  onRevertUserMessage: (messageId: MessageId) => void;
  isRevertingCheckpoint: boolean;
  onImageExpand: (preview: ExpandedImagePreview) => void;
  activeThreadEnvironmentId: EnvironmentId;
  markdownCwd: string | undefined;
  resolvedTheme: "light" | "dark";
  timestampFormat: TimestampFormat;
  workspaceRoot: string | undefined;
  skills?: ReadonlyArray<Pick<ServerProviderSkill, "name" | "displayName">>;
  onIsAtEndChange: (isAtEnd: boolean) => void;
  /**
   * Side threads hanging off messages in this timeline. Their entries are
   * already excluded from `timelineEntries`; each surfaces here as a "replies"
   * pill under the message it belongs to. Omitted when the timeline is itself
   * rendering a side thread — threads do not nest.
   */
  messageThreadsByAnchorId?: ReadonlyMap<MessageId, MessageThreadSummary> | undefined;
  openMessageThreadAnchorId?: MessageId | null | undefined;
  onOpenMessageThread?: ((anchorMessageId: MessageId) => void) | undefined;
  /** Find-in-conversation bar. Only the main timeline gets one. */
  findOpen?: boolean | undefined;
  findQuery?: string | undefined;
  onFindQueryChange?: ((query: string) => void) | undefined;
  /** Row to land on when the query first matches it — the message a search hit. */
  findPreferredRowId?: string | null | undefined;
  /** Bumped on every find shortcut so a repeat press refocuses the input. */
  findFocusRequest?: number | undefined;
  onFindClose?: (() => void) | undefined;
}

// ---------------------------------------------------------------------------
// MessagesTimeline — list owner
// ---------------------------------------------------------------------------

/**
 * Everything a timeline needs that is not the list itself. Lets a second
 * timeline — the side-thread panel — be handed the same context the main one
 * runs on without ChatView spelling out fifteen props twice.
 */
export type MessagesTimelineSharedProps = Pick<
  MessagesTimelineProps,
  | "latestTurn"
  | "turnDiffSummaryByAssistantMessageId"
  | "routeThreadKey"
  | "onOpenTurnDiff"
  | "onOpenThread"
  | "revertTurnCountByUserMessageId"
  | "onRevertUserMessage"
  | "isRevertingCheckpoint"
  | "onImageExpand"
  | "activeThreadEnvironmentId"
  | "markdownCwd"
  | "resolvedTheme"
  | "timestampFormat"
  | "workspaceRoot"
  | "skills"
>;

export const MessagesTimeline = memo(function MessagesTimeline({
  isWorking,
  activeTurnInProgress,
  activeTurnStartedAt,
  listRef,
  timelineEntries,
  latestTurn,
  turnDiffSummaryByAssistantMessageId,
  routeThreadKey,
  onOpenTurnDiff,
  onOpenThread = NOOP_OPEN_THREAD,
  revertTurnCountByUserMessageId,
  onRevertUserMessage,
  isRevertingCheckpoint,
  onImageExpand,
  activeThreadEnvironmentId,
  markdownCwd,
  resolvedTheme,
  timestampFormat,
  workspaceRoot,
  skills = EMPTY_TIMELINE_SKILLS,
  onIsAtEndChange,
  messageThreadsByAnchorId = EMPTY_MESSAGE_THREADS,
  openMessageThreadAnchorId = null,
  onOpenMessageThread = NOOP_OPEN_MESSAGE_THREAD,
  findOpen = false,
  findQuery = "",
  onFindQueryChange = NOOP_FIND_QUERY_CHANGE,
  findPreferredRowId = null,
  findFocusRequest = 0,
  onFindClose = NOOP_FIND_CLOSE,
}: MessagesTimelineProps) {
  const [expandedTurnIds, setExpandedTurnIds] = useState<ReadonlySet<TurnId>>(new Set());

  // Toggling a fold inserts/removes rows between the fold row and the final
  // message — everything above the trigger is unchanged, so the trigger stays
  // put as long as the list doesn't re-anchor. maintainScrollAtEnd would do
  // exactly that (pin the bottom content when row data changes while scrolled
  // to the end), yanking the trigger out of view. Suppress it for the frames
  // in which the toggle's data change and item measurements settle.
  const [foldToggleSettling, setFoldToggleSettling] = useState(false);
  const onToggleTurnFold = useCallback((turnId: TurnId) => {
    setFoldToggleSettling(true);
    setExpandedTurnIds((existing) => {
      const next = new Set(existing);
      if (next.has(turnId)) {
        next.delete(turnId);
      } else {
        next.add(turnId);
      }
      return next;
    });
  }, []);
  // An in-session interrupt leaves its turn expanded so the user keeps their
  // place; the next turn (or a reload, since this is local state) folds it.
  const previousLatestTurnRef = useRef(latestTurn);
  useEffect(() => {
    const previous = previousLatestTurnRef.current;
    previousLatestTurnRef.current = latestTurn;
    if (!latestTurn || previous?.turnId === undefined) {
      return;
    }
    if (latestTurn.turnId === previous.turnId) {
      if (previous.state === "running" && latestTurn.state === "interrupted") {
        setExpandedTurnIds((existing) => {
          const next = new Set(existing);
          next.add(latestTurn.turnId);
          return next;
        });
      }
      return;
    }
    setExpandedTurnIds((existing) => {
      if (!existing.has(previous.turnId)) {
        return existing;
      }
      const next = new Set(existing);
      next.delete(previous.turnId);
      return next;
    });
  }, [latestTurn]);

  const rawRows = useMemo(
    () =>
      deriveMessagesTimelineRows({
        timelineEntries,
        latestTurn,
        expandedTurnIds,
        isWorking,
        activeTurnStartedAt,
        turnDiffSummaryByAssistantMessageId,
        revertTurnCountByUserMessageId,
        messageThreadsByAnchorId,
        openMessageThreadAnchorId,
      }),
    [
      timelineEntries,
      latestTurn,
      expandedTurnIds,
      isWorking,
      activeTurnStartedAt,
      turnDiffSummaryByAssistantMessageId,
      revertTurnCountByUserMessageId,
      messageThreadsByAnchorId,
      openMessageThreadAnchorId,
    ],
  );
  const rows = useStableRows(rawRows);
  // An activity update can replace navigation callbacks. Keep the reference
  // passed to Markdown stable or its renderers remount every visible screenshot.
  const threadRef = useMemo(() => parseScopedThreadKey(routeThreadKey), [routeThreadKey]);
  // Older turns arrive without their steps. One only has a row here once it is
  // opened, so that is when its steps are fetched.
  const deferredTurnIds = useMemo(() => deriveDeferredTurnIds(rows), [rows]);
  const hasDeferredTurns = deferredTurnIds.size > 0;
  useEffect(() => {
    if (!threadRef) {
      return;
    }
    for (const turnId of deferredTurnIds) {
      void loadTurnActivities(threadRef, turnId);
    }
  }, [deferredTurnIds, threadRef]);
  useEffect(() => {
    // Steps still being fetched will insert more rows; settle after those.
    if (!foldToggleSettling || hasDeferredTurns) {
      return;
    }
    let secondFrameId: number | null = null;
    const firstFrameId = window.requestAnimationFrame(() => {
      secondFrameId = window.requestAnimationFrame(() => {
        setFoldToggleSettling(false);
      });
    });
    return () => {
      window.cancelAnimationFrame(firstFrameId);
      if (secondFrameId !== null) {
        window.cancelAnimationFrame(secondFrameId);
      }
    };
  }, [foldToggleSettling, hasDeferredTurns]);
  const minimapItems = useMemo(
    () => deriveTimelineMinimapItems(rows, summarizeUserPromptForContextStrip),
    [rows],
  );
  const [minimapStripMap] = useState(() => new Map<string, HTMLSpanElement>());
  const [minimapCurrentIndex, setMinimapCurrentIndex] = useState<number | null>(null);
  const [minimapHasPersistentGutter, setMinimapHasPersistentGutter] = useState(false);
  const [minimapHitStripWidth, setMinimapHitStripWidth] = useState(0);
  const [timelineViewportElement, setTimelineViewportElement] = useState<HTMLDivElement | null>(
    null,
  );

  const handleScroll = useCallback(() => {
    const state = listRef.current?.getState?.();
    if (!state) {
      return;
    }
    onIsAtEndChange(state.isAtEnd);
    if (minimapItems.length === 0) {
      return;
    }

    const scrollTop = state.scroll ?? 0;
    const scrollBottom = scrollTop + (state.scrollLength ?? 0);
    const itemBounds = minimapItems.map((item) => ({
      top: finiteOrNull(state.positionAtIndex?.(item.rowIndex)),
      height: finiteOrNull(state.sizeAtIndex?.(item.rowIndex)),
    }));
    for (const [index, item] of minimapItems.entries()) {
      const strip = minimapStripMap.get(item.id);
      const bounds = itemBounds[index];
      const rowTop = bounds?.top ?? null;
      const inView =
        rowTop !== null &&
        rowTop < scrollBottom &&
        rowTop + Math.max(1, bounds?.height ?? 1) > scrollTop;
      // Skip no-op writes: this runs for every strip on every scroll tick.
      const next = inView ? "true" : "false";
      if (strip && strip.dataset.inView !== next) {
        strip.dataset.inView = next;
      }
    }
    const nextCurrentIndex = resolveTimelineMinimapCurrentIndex({
      scrollTop,
      scrollBottom,
      itemBounds,
    });
    setMinimapCurrentIndex((current) =>
      current === nextCurrentIndex ? current : nextCurrentIndex,
    );
  }, [listRef, minimapItems, minimapStripMap, onIsAtEndChange]);

  // Rows that grow or arrive without a scroll still move which turns are on screen.
  useEffect(() => {
    const frame = requestAnimationFrame(handleScroll);
    return () => cancelAnimationFrame(frame);
  }, [handleScroll, rows.length]);

  // The rail lives in the gutter beside the centered column, so it needs the
  // gutter's width: in a narrow pane it must not cover message text.
  useEffect(() => {
    if (!timelineViewportElement) {
      return;
    }
    const measure = () => {
      const viewportWidth = timelineViewportElement.getBoundingClientRect().width;
      const contentWidth =
        timelineViewportElement
          .querySelector<HTMLElement>("[data-timeline-content]")
          ?.getBoundingClientRect().width ?? viewportWidth;
      const nextHasPersistentGutter = resolveTimelineMinimapHasPersistentGutter(
        viewportWidth,
        contentWidth,
      );
      setMinimapHasPersistentGutter((current) =>
        current === nextHasPersistentGutter ? current : nextHasPersistentGutter,
      );
      setMinimapHitStripWidth(resolveTimelineMinimapHitStripWidth(viewportWidth, contentWidth));
    };
    const frame = requestAnimationFrame(measure);
    const observer = new ResizeObserver(measure);
    observer.observe(timelineViewportElement);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [timelineViewportElement, rows.length]);

  const previousRowCountRef = useRef(rows.length);
  useEffect(() => {
    const previousRowCount = previousRowCountRef.current;
    previousRowCountRef.current = rows.length;

    if (previousRowCount > 0 || rows.length === 0) {
      return;
    }

    onIsAtEndChange(true);
    const frameId = window.requestAnimationFrame(() => {
      void listRef.current?.scrollToEnd?.({ animated: false });
    });
    return () => {
      window.cancelAnimationFrame(frameId);
    };
  }, [listRef, onIsAtEndChange, rows.length]);

  const sharedState = useMemo<TimelineRowSharedState>(
    () => ({
      timestampFormat,
      routeThreadKey,
      threadRef,
      markdownCwd,
      resolvedTheme,
      workspaceRoot,
      skills,
      activeThreadEnvironmentId,
      onRevertUserMessage,
      onImageExpand,
      onOpenTurnDiff,
      onToggleTurnFold,
      onOpenThread,
      onOpenMessageThread,
      messageThreadsEnabled: onOpenMessageThread !== NOOP_OPEN_MESSAGE_THREAD,
    }),
    [
      timestampFormat,
      routeThreadKey,
      threadRef,
      markdownCwd,
      resolvedTheme,
      workspaceRoot,
      skills,
      activeThreadEnvironmentId,
      onRevertUserMessage,
      onImageExpand,
      onOpenTurnDiff,
      onToggleTurnFold,
      onOpenThread,
      onOpenMessageThread,
    ],
  );
  const activityState = useMemo<TimelineRowActivityState>(
    () => ({
      isWorking,
      isRevertingCheckpoint,
      activeTurnInProgress,
    }),
    [activeTurnInProgress, isRevertingCheckpoint, isWorking],
  );

  // Stable renderItem — no closure deps. Row components read shared state
  // from TimelineRowCtx, which propagates through LegendList's memo.
  const latestChangedFilesSummary = useMemo(() => {
    for (let index = rows.length - 1; index >= 0; index -= 1) {
      const row = rows[index];
      if (
        row?.kind === "message" &&
        row.assistantTurnDiffSummary &&
        row.assistantTurnDiffSummary.files.length > 0
      ) {
        return row.assistantTurnDiffSummary;
      }
    }
    return null;
  }, [rows]);
  const [changedFilesHidden, setChangedFilesHidden] = useChangedFilesHidden();
  const showOverlayRow = Boolean(latestChangedFilesSummary);

  const scrollToTimelineRow = useCallback(
    (index: number, animated = true) => {
      void listRef.current?.scrollToIndex?.({
        index,
        animated,
        viewPosition: 0.12,
        viewOffset: 12,
      });
    },
    [listRef],
  );

  // Long threads re-scan every message per keystroke; let typing stay ahead.
  const deferredFindQuery = useDeferredValue(findQuery);
  const findMatches = useMemo(
    () => (findOpen ? findTimelineMatches(rows, deferredFindQuery) : EMPTY_FIND_MATCHES),
    [findOpen, rows, deferredFindQuery],
  );
  // Tracked by row id, not position, so rows streaming in below keep the place.
  const [findCurrentRowId, setFindCurrentRowId] = useState<string | null>(null);
  const findCurrentIndex = findMatches.findIndex((match) => match.rowId === findCurrentRowId);
  const findMatchesRef = useRef(findMatches);
  findMatchesRef.current = findMatches;
  // Re-land once matches appear, for a thread whose messages load after find opened.
  const hasFindMatches = findMatches.length > 0;

  const goToFindMatch = useCallback(
    (match: TimelineFindMatch | undefined) => {
      setFindCurrentRowId(match?.rowId ?? null);
      // Jump, like a browser's find: an animated scroll still in flight from
      // the previous keystroke's match swallows the next one. Two frames out,
      // so it lands after the opening scroll-to-end of a freshly mounted list.
      if (match) {
        requestAnimationFrame(() =>
          requestAnimationFrame(() => scrollToTimelineRow(match.rowIndex, false)),
        );
      }
    },
    [scrollToTimelineRow],
  );

  // A new query lands on the message a search hit, else on the first match at
  // or below the top of the viewport, falling back to the latest one, so it
  // starts from where the user is reading.
  useEffect(() => {
    if (!findOpen) {
      return;
    }
    const matches = findMatchesRef.current;
    const preferred = matches.find((match) => match.rowId === findPreferredRowId);
    if (preferred) {
      goToFindMatch(preferred);
      return;
    }
    const state = listRef.current?.getState?.();
    const scrollTop = state?.scroll ?? 0;
    const firstBelow = matches.find((match) => {
      const top = finiteOrNull(state?.positionAtIndex?.(match.rowIndex));
      const height = finiteOrNull(state?.sizeAtIndex?.(match.rowIndex)) ?? 0;
      return top !== null && top + height > scrollTop;
    });
    goToFindMatch(firstBelow ?? matches.at(-1));
  }, [deferredFindQuery, findOpen, findPreferredRowId, goToFindMatch, hasFindMatches, listRef]);

  const onFindStep = useCallback(
    (direction: 1 | -1) => {
      const matches = findMatchesRef.current;
      const current = matches.findIndex((match) => match.rowId === findCurrentRowId);
      goToFindMatch(matches[stepTimelineFindIndex(current, matches.length, direction)]);
    },
    [findCurrentRowId, goToFindMatch],
  );

  // Paint every occurrence in the rows currently mounted. The list virtualizes,
  // so this re-runs whenever rows mount, re-render or stream.
  useEffect(() => {
    if (!findOpen || !timelineViewportElement || !supportsCssHighlights()) {
      return;
    }
    const needle = normalizeTimelineFindQuery(deferredFindQuery);
    const matchedRowIds = new Set(findMatches.map((match) => match.rowId));
    let frame: number | null = null;
    const paint = () => {
      frame = null;
      const others: Range[] = [];
      const current: Range[] = [];
      for (const rowElement of timelineViewportElement.querySelectorAll<HTMLElement>(
        "[data-timeline-row-id]",
      )) {
        const rowId = rowElement.dataset.timelineRowId;
        if (!rowId || !matchedRowIds.has(rowId)) {
          continue;
        }
        (rowId === findCurrentRowId ? current : others).push(
          ...collectTextMatchRanges(rowElement, needle),
        );
      }
      CSS.highlights.set(TIMELINE_FIND_HIGHLIGHT, new Highlight(...others));
      CSS.highlights.set(TIMELINE_FIND_CURRENT_HIGHLIGHT, new Highlight(...current));
    };
    const schedulePaint = () => {
      frame ??= requestAnimationFrame(paint);
    };
    schedulePaint();
    const observer = new MutationObserver(schedulePaint);
    observer.observe(timelineViewportElement, {
      childList: true,
      subtree: true,
      characterData: true,
    });
    return () => {
      observer.disconnect();
      if (frame !== null) {
        cancelAnimationFrame(frame);
      }
      CSS.highlights.delete(TIMELINE_FIND_HIGHLIGHT);
      CSS.highlights.delete(TIMELINE_FIND_CURRENT_HIGHLIGHT);
    };
  }, [deferredFindQuery, findCurrentRowId, findMatches, findOpen, timelineViewportElement]);

  const onMinimapSelect = useCallback(
    (item: TimelineMinimapItem) => scrollToTimelineRow(item.rowIndex),
    [scrollToTimelineRow],
  );

  const renderItem = useCallback(
    ({ item }: { item: MessagesTimelineRow }) => (
      <div className="chat-timeline-row" data-timeline-root="true">
        <div className="mx-auto w-full min-w-0 max-w-3xl" data-timeline-content="true">
          <TimelineRowContent row={item} />
        </div>
      </div>
    ),
    [],
  );

  const showOverlay = showOverlayRow || findOpen;

  if (rows.length === 0 && !isWorking) {
    return (
      <div className="flex h-full items-center justify-center">
        <p className="text-sm text-muted-foreground/30">
          Send a message to start the conversation.
        </p>
      </div>
    );
  }

  return (
    <TimelineRowCtx value={sharedState}>
      <TimelineRowActivityCtx value={activityState}>
        <div ref={setTimelineViewportElement} className="relative h-full min-h-0">
          {showOverlay ? (
            <div className="pointer-events-none absolute inset-x-3 top-2 z-20 flex justify-center sm:inset-x-5">
              <div className="flex w-full max-w-3xl items-start justify-end gap-2">
                {findOpen ? (
                  <TimelineFindBar
                    query={findQuery}
                    onQueryChange={onFindQueryChange}
                    currentIndex={findCurrentIndex}
                    matchCount={findMatches.length}
                    onStep={onFindStep}
                    onClose={onFindClose}
                    focusRequest={findFocusRequest}
                  />
                ) : null}
                {latestChangedFilesSummary ? (
                  changedFilesHidden ? (
                    <ChangedFilesRestoreButton
                      fileCount={latestChangedFilesSummary.files.length}
                      onRestore={() => setChangedFilesHidden(false)}
                    />
                  ) : (
                    <ChangedFilesMiniPanel
                      summary={latestChangedFilesSummary}
                      resolvedTheme={resolvedTheme}
                      onOpenTurnDiff={onOpenTurnDiff}
                      onHide={() => setChangedFilesHidden(true)}
                    />
                  )
                ) : null}
              </div>
            </div>
          ) : null}
          <LegendList<MessagesTimelineRow>
            ref={listRef}
            data={rows}
            keyExtractor={keyExtractor}
            renderItem={renderItem}
            estimatedItemSize={90}
            initialScrollAtEnd
            maintainScrollAtEnd={!foldToggleSettling}
            maintainScrollAtEndThreshold={0.1}
            maintainVisibleContentPosition
            onScroll={handleScroll}
            className="scrollbar-gutter-both h-full overflow-x-hidden overscroll-y-contain px-3 sm:px-5"
            ListHeaderComponent={
              showOverlayRow ? <div className="h-[4.75rem] sm:h-16" /> : TIMELINE_LIST_HEADER
            }
            ListFooterComponent={TIMELINE_LIST_FOOTER}
          />
          <TimelineMinimap
            items={minimapItems}
            hasPersistentGutter={minimapHasPersistentGutter}
            hitStripWidth={minimapHitStripWidth}
            currentIndex={minimapCurrentIndex}
            stripMap={minimapStripMap}
            onSelect={onMinimapSelect}
          />
        </div>
      </TimelineRowActivityCtx>
    </TimelineRowCtx>
  );
});

function keyExtractor(item: MessagesTimelineRow) {
  return item.id;
}

function supportsCssHighlights(): boolean {
  return typeof CSS !== "undefined" && "highlights" in CSS && typeof Highlight === "function";
}

// ---------------------------------------------------------------------------
// TimelineRowContent — the actual row component
// ---------------------------------------------------------------------------

/**
 * Collapsible "Changed files" indicator, pinned to the top-right of the chat.
 * Minimized by default to a small chip; expands in place into a scrollable
 * file tree. Clicking a file (or "View diff") opens the full diff in the right
 * panel.
 */
const ChangedFilesMiniPanel = memo(function ChangedFilesMiniPanel(props: {
  summary: TurnDiffSummary;
  resolvedTheme: "light" | "dark";
  onOpenTurnDiff: (turnId: TurnId, filePath?: string) => void;
  onHide: () => void;
}) {
  const { summary, resolvedTheme, onOpenTurnDiff, onHide } = props;
  const [expanded, setExpanded] = useState(false);
  const [allDirectoriesExpanded, setAllDirectoriesExpanded] = useState(false);
  const diffStats = summarizeTurnDiffStats(summary.files);

  return (
    <div className="pointer-events-none flex max-w-full shrink-0 flex-col items-end">
      {expanded ? (
        <div className="pointer-events-auto flex max-h-[min(60vh,32rem)] w-72 flex-col overflow-hidden rounded-lg border border-border/70 bg-background/95 shadow-md backdrop-blur">
          <div className="flex items-center justify-between gap-2 border-b border-border/60 px-2.5 py-1.5">
            <p className="flex min-w-0 items-center gap-1 text-xs font-medium text-foreground">
              <span className="truncate">{summary.files.length} changed files</span>
              {hasNonZeroStat(diffStats) ? (
                <DiffStatLabel
                  additions={diffStats.additions}
                  deletions={diffStats.deletions}
                  layout="inline"
                />
              ) : null}
            </p>
            <div className="flex shrink-0 items-center gap-0.5">
              <Button
                type="button"
                size="xs"
                variant="ghost"
                onClick={() => setAllDirectoriesExpanded((value) => !value)}
              >
                {allDirectoriesExpanded ? "Collapse all" : "Expand all"}
              </Button>
              <Button
                type="button"
                size="icon-xs"
                variant="ghost"
                aria-label="View full diff"
                onClick={() => onOpenTurnDiff(summary.turnId, summary.files[0]?.path)}
              >
                <EyeIcon className="size-3.5" />
              </Button>
              <Button
                type="button"
                size="icon-xs"
                variant="ghost"
                aria-label="Minimize changed files"
                onClick={() => setExpanded(false)}
              >
                <MinusIcon className="size-3.5" />
              </Button>
              <Button
                type="button"
                size="icon-xs"
                variant="ghost"
                aria-label="Hide changed files"
                title="Hide changed files"
                onClick={onHide}
              >
                <XIcon className="size-3.5" />
              </Button>
            </div>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto px-1.5 py-1.5">
            <ChangedFilesTree
              turnId={summary.turnId}
              files={summary.files}
              allDirectoriesExpanded={allDirectoriesExpanded}
              resolvedTheme={resolvedTheme}
              onOpenTurnDiff={onOpenTurnDiff}
            />
          </div>
        </div>
      ) : (
        <div className="pointer-events-auto flex min-w-0 items-center rounded-lg border border-border/70 bg-background/92 pr-1 text-xs text-muted-foreground shadow-sm backdrop-blur">
          <button
            type="button"
            className="flex min-w-0 items-center gap-1.5 py-1.5 pl-2.5 hover:text-foreground"
            onClick={() => setExpanded(true)}
            title="Show changed files"
          >
            {/* Collapses to just the count on narrow windows so the prompt
                navigator beside it keeps a usable width. */}
            <span className="truncate">
              <span className="max-sm:hidden">Changed files </span>({summary.files.length})
            </span>
            {hasNonZeroStat(diffStats) ? (
              <DiffStatLabel additions={diffStats.additions} deletions={diffStats.deletions} />
            ) : null}
            <ChevronDownIcon className="size-3.5 shrink-0 opacity-70" />
          </button>
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            className="ml-0.5 shrink-0"
            aria-label="Hide changed files"
            title="Hide changed files"
            onClick={onHide}
          >
            <XIcon className="size-3.5" />
          </Button>
        </div>
      )}
    </div>
  );
});

/**
 * Shown in place of the changed-files panel once it has been hidden, so the
 * panel is always recoverable from the same spot it was dismissed from.
 */
const ChangedFilesRestoreButton = memo(function ChangedFilesRestoreButton(props: {
  fileCount: number;
  onRestore: () => void;
}) {
  const label = `Show changed files (${props.fileCount})`;
  return (
    <Button
      type="button"
      size="icon-xs"
      variant="ghost"
      className="pointer-events-auto shrink-0 rounded-lg border border-border/70 bg-background/92 text-muted-foreground shadow-sm backdrop-blur hover:text-foreground"
      aria-label={label}
      title={label}
      onClick={props.onRestore}
    >
      <FileDiffIcon className="size-3.5" />
    </Button>
  );
});

const CHANGED_FILES_HIDDEN_STORAGE_KEY = "t3code:changed-files-hidden";

/**
 * Whether the changed-files panel is hidden. A preference rather than a
 * per-thread dismissal — hiding it in one conversation keeps it hidden
 * everywhere until it is explicitly brought back.
 */
function useChangedFilesHidden(): [boolean, (hidden: boolean) => void] {
  const [hidden, setHidden] = useState(() => {
    if (typeof localStorage === "undefined") return false;
    return localStorage.getItem(CHANGED_FILES_HIDDEN_STORAGE_KEY) === "true";
  });
  const update = useCallback((next: boolean) => {
    setHidden(next);
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(CHANGED_FILES_HIDDEN_STORAGE_KEY, next ? "true" : "false");
    }
  }, []);
  return [hidden, update];
}

function finiteOrNull(value: number | undefined): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function summarizeUserPromptForContextStrip(prompt: string): string {
  const visibleText = deriveDisplayedUserMessageState(prompt).visibleText.trim();
  const reviewCommentSegments = parseReviewCommentMessageSegments(visibleText);
  if (!reviewCommentSegments.some((segment) => segment.kind === "review-comment")) {
    return visibleText;
  }

  return reviewCommentSegments
    .flatMap((segment) => {
      if (segment.kind === "text") {
        const text = segment.text.trim();
        return text.length > 0 ? [text] : [];
      }
      return [`Review comment: ${segment.comment.filePath} ${segment.comment.rangeLabel}`];
    })
    .join(" ");
}

type TimelineEntry = ReturnType<typeof deriveTimelineEntries>[number];
type TimelineMessage = Extract<TimelineEntry, { kind: "message" }>["message"];
type TimelineWorkEntry = Extract<MessagesTimelineRow, { kind: "work" }>["groupedEntries"][number];
type TimelineRow = MessagesTimelineRow;

function WorkRow({ row }: { row: Extract<TimelineRow, { kind: "work" }> }) {
  const { activeThreadEnvironmentId } = use(TimelineRowCtx);
  const image = row.groupedEntries[0]?.image;
  if (image?.kind === "generated")
    return (
      <LocalMarkdownImage
        key={image.path}
        environmentId={activeThreadEnvironmentId}
        path={image.path}
        alt="Generated image"
      />
    );
  return <WorkGroupSection groupedEntries={row.groupedEntries} />;
}

const TimelineRowContent = memo(function TimelineRowContent({ row }: { row: TimelineRow }) {
  return (
    <div
      className={cn(
        // Commentary (non-terminal assistant) rows carry no metadata row, so
        // they sit closer to the work that follows them.
        (row.kind === "message" && row.message.role === "assistant" && !row.showAssistantMeta) ||
          row.kind === "work"
          ? "pb-2"
          : "pb-4",
        row.kind === "message" && row.message.role === "assistant" ? "group/assistant" : null,
      )}
      data-timeline-row-id={row.id}
      data-timeline-row-kind={row.kind}
      data-message-id={row.kind === "message" ? row.message.id : undefined}
      data-message-role={row.kind === "message" ? row.message.role : undefined}
    >
      {row.kind === "work" ? <WorkRow row={row} /> : null}
      {row.kind === "turn-fold" ? <TurnFoldTimelineRow row={row} /> : null}
      {row.kind === "message" && row.message.role === "user" ? (
        isIdleCompactionMessageId(row.message.id) ? (
          <IdleCompactionTimelineRow />
        ) : (
          <UserTimelineRow row={row} />
        )
      ) : null}
      {row.kind === "message" && row.message.role === "assistant" ? (
        <AssistantTimelineRow row={row} />
      ) : null}
      {row.kind === "message-thread" ? <MessageThreadTimelineRow row={row} /> : null}
      {row.kind === "proposed-plan" ? <ProposedPlanTimelineRow row={row} /> : null}
      {row.kind === "handoff" ? <HandoffTimelineRow row={row} /> : null}
      {row.kind === "html-render" ? <HtmlRenderTimelineRow row={row} /> : null}
      {row.kind === "working" ? <WorkingTimelineRow row={row} /> : null}
    </div>
  );
});

/**
 * The `/compact` the server sent on its own before the prompt cache expired.
 * Nobody typed it, so it reads as a quiet note rather than a message bubble.
 */
function IdleCompactionTimelineRow() {
  return (
    <div className="px-1 py-0.5">
      <p className="select-none text-xs text-muted-foreground/70">Compacted while idle</p>
    </div>
  );
}

function UserTimelineRow({ row }: { row: Extract<TimelineRow, { kind: "message" }> }) {
  const ctx = use(TimelineRowCtx);
  const userImages = row.message.attachments ?? [];
  const displayedUserMessage = deriveDisplayedUserMessageState(row.message.text);
  const terminalContexts = displayedUserMessage.contexts;
  const previewAnnotations: ParsedPreviewAnnotation[] = [];
  let visibleText = displayedUserMessage.visibleText;
  while (true) {
    const extracted = extractTrailingPreviewAnnotation(visibleText);
    if (!extracted.annotation) break;
    previewAnnotations.unshift(extracted.annotation);
    visibleText = extracted.promptText;
  }
  const elementContextState = extractTrailingElementContexts(visibleText);
  const previewImages = userImages.filter((image) => image.name.startsWith("preview-annotation-"));
  const regularAttachments = userImages.filter(
    (image) => !image.name.startsWith("preview-annotation-"),
  );
  const regularImages = regularAttachments.filter((attachment) => attachment.type !== "file");
  const regularFiles = regularAttachments.filter((attachment) => attachment.type === "file");
  const canRevertAgentWork = typeof row.revertTurnCount === "number";
  const [previewedFile, setPreviewedFile] = useState<
    NonNullable<TimelineMessage["attachments"]>[number] | null
  >(null);

  return (
    <div className="group flex flex-col items-end gap-1">
      <div className="user-message-bubble relative max-w-[80%] rounded-2xl border border-border bg-secondary p-3">
        {regularImages.length > 0 && (
          <div className="mb-2 grid max-w-[420px] grid-cols-2 gap-2">
            {regularImages.map((image: NonNullable<TimelineMessage["attachments"]>[number]) => (
              <div
                key={image.id}
                className="overflow-hidden rounded-lg border border-border/80 bg-background/70"
              >
                {image.previewUrl ? (
                  <button
                    type="button"
                    className="h-full w-full cursor-zoom-in"
                    aria-label={`Preview ${image.name}`}
                    onClick={() => {
                      const preview = buildExpandedImagePreview(regularImages, image.id);
                      if (!preview) return;
                      ctx.onImageExpand(preview);
                    }}
                  >
                    <ChatImage
                      sizeKey={JSON.stringify([
                        "attachment",
                        ctx.activeThreadEnvironmentId,
                        image.id,
                      ])}
                      placeholderHeight={72}
                      src={image.previewUrl}
                      alt={image.name}
                      className="block h-auto max-h-[220px] w-full object-cover"
                    />
                  </button>
                ) : (
                  <div className="flex min-h-[72px] items-center justify-center px-2 py-3 text-center text-[11px] text-muted-foreground/70">
                    {image.name}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
        {regularFiles.length > 0 && (
          <div className="mb-2 flex max-w-[420px] flex-wrap gap-2">
            {regularFiles.map((file: NonNullable<TimelineMessage["attachments"]>[number]) => (
              <button
                type="button"
                key={file.id}
                className="flex max-w-[220px] cursor-pointer items-center gap-2 rounded-lg border border-border/80 bg-background/70 px-2.5 py-2 text-left hover:bg-accent"
                title={`Preview ${file.name}`}
                onClick={() => setPreviewedFile(file)}
              >
                <span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground">
                  <FileTextIcon className="size-4" />
                </span>
                <span className="truncate text-xs font-medium text-foreground">{file.name}</span>
              </button>
            ))}
          </div>
        )}
        {previewedFile ? (
          <Suspense fallback={null}>
            <AttachmentPreviewDialog
              environmentId={ctx.activeThreadEnvironmentId}
              attachment={previewedFile}
              cwd={ctx.markdownCwd}
              onClose={() => setPreviewedFile(null)}
            />
          </Suspense>
        ) : null}
        {previewAnnotations.map((annotation, index) => (
          <UserMessagePreviewAnnotationCard
            key={annotation.id}
            annotation={annotation}
            image={previewImages[index] ?? null}
          />
        ))}
        {elementContextState.contexts.length > 0 ? (
          <div className="mb-2 flex flex-wrap gap-1.5">
            {elementContextState.contexts.map((context) => (
              <UserMessageElementContextChip
                key={`${context.header}:${context.body}`}
                context={context}
              />
            ))}
          </div>
        ) : null}
        <CollapsibleUserMessageBody
          text={elementContextState.promptText}
          terminalContexts={terminalContexts}
          skills={ctx.skills}
          markdownCwd={ctx.markdownCwd}
        />
      </div>
      <div className="flex w-full max-w-[80%] items-center justify-end pe-1 text-xs tabular-nums opacity-0 transition-opacity duration-200 focus-within:opacity-100 group-hover:opacity-100">
        <div className="flex shrink-0 items-center gap-2">
          <Tooltip>
            <TooltipTrigger render={<p className="text-muted-foreground text-xs tabular-nums" />}>
              {formatShortTimestamp(row.message.createdAt, ctx.timestampFormat)}
            </TooltipTrigger>
            <TooltipPopup>
              {formatChatTimestampTooltip(row.message.createdAt, ctx.timestampFormat)}
            </TooltipPopup>
          </Tooltip>
          <div className="flex items-center gap-0.5">
            {canRevertAgentWork && <RevertUserMessageButton messageId={row.message.id} />}
            <ReplyInThreadButton messageId={row.message.id} />
            {displayedUserMessage.copyText && (
              <MessageCopyButton text={displayedUserMessage.copyText} variant="ghost" />
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

/**
 * Opens (or starts) the side thread on this message. Sits with copy/revert so
 * the affordance is in the same place on every message, and is hidden in the
 * side-thread panel itself — threads within threads are a different feature.
 */
function ReplyInThreadButton({ messageId }: { messageId: MessageId }) {
  const ctx = use(TimelineRowCtx);

  if (!ctx.messageThreadsEnabled) {
    return null;
  }

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            type="button"
            size="xs"
            variant="ghost"
            onClick={() => ctx.onOpenMessageThread(messageId)}
            aria-label="Reply in thread"
          />
        }
      >
        <MessagesSquareIcon className="size-3" />
      </TooltipTrigger>
      <TooltipPopup side="top">Reply in thread</TooltipPopup>
    </Tooltip>
  );
}

function MessageThreadTimelineRow({
  row,
}: {
  row: Extract<TimelineRow, { kind: "message-thread" }>;
}) {
  const ctx = use(TimelineRowCtx);
  const replyLabel = row.replyCount === 1 ? "1 reply" : `${row.replyCount} replies`;

  return (
    <div className="min-w-0 px-1">
      <button
        type="button"
        data-message-thread-anchor={row.anchorMessageId}
        onClick={() => ctx.onOpenMessageThread(row.anchorMessageId)}
        className={cn(
          "flex cursor-pointer items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70",
          row.open
            ? "border-primary/50 bg-primary/10 text-foreground"
            : "border-border/60 bg-card/60 text-muted-foreground hover:border-border hover:text-foreground",
        )}
      >
        <MessagesSquareIcon className="size-3.5" />
        <span className="font-medium">{replyLabel}</span>
        <span className="text-muted-foreground/70">
          {row.streaming ? "replying…" : formatRelativeTimeLabel(row.lastActivityAt)}
        </span>
      </button>
    </div>
  );
}

function RevertUserMessageButton({ messageId }: { messageId: MessageId }) {
  const ctx = use(TimelineRowCtx);
  const activity = use(TimelineRowActivityCtx);

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            type="button"
            size="xs"
            variant="ghost"
            disabled={activity.isRevertingCheckpoint || activity.isWorking}
            onClick={() => ctx.onRevertUserMessage(messageId)}
            aria-label="Revert to this message"
          />
        }
      >
        <Undo2Icon className="size-3" />
      </TooltipTrigger>
      <TooltipPopup side="top">Revert to this message</TooltipPopup>
    </Tooltip>
  );
}

function TurnFoldTimelineRow({ row }: { row: Extract<TimelineRow, { kind: "turn-fold" }> }) {
  const ctx = use(TimelineRowCtx);
  const Icon = row.expanded ? ChevronDownIcon : ChevronRightIcon;

  // A stopped turn that never reached a tool call has nothing behind the row —
  // show the label without a dead expander.
  if (!row.expandable) {
    return (
      <div className="border-b border-border/60 pb-2 pt-1">
        <p className="select-none px-1 text-xs text-muted-foreground tabular-nums">{row.label}</p>
      </div>
    );
  }

  return (
    <div className="border-b border-border/60 pb-2 pt-1">
      <button
        type="button"
        aria-expanded={row.expanded}
        data-scroll-anchor-ignore
        onClick={() => ctx.onToggleTurnFold(row.turnId)}
        className="flex cursor-pointer select-none items-center gap-1 rounded-md px-1 text-xs text-muted-foreground tabular-nums transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70"
      >
        <span>{row.label}</span>
        <Icon className="size-3.5" />
      </button>
    </div>
  );
}

function AssistantTimelineRow({ row }: { row: Extract<TimelineRow, { kind: "message" }> }) {
  const ctx = use(TimelineRowCtx);
  const messageText = row.message.text || (row.message.streaming ? "" : "(empty response)");

  return (
    <>
      <div className="relative min-w-0 px-1 py-0.5">
        <ChatMarkdown
          key={row.message.id}
          text={messageText}
          cwd={ctx.markdownCwd}
          threadRef={ctx.threadRef ?? undefined}
          isStreaming={Boolean(row.message.streaming)}
          skills={ctx.skills}
          className="chat-markdown-wide-tables"
        />
        {row.showAssistantMeta ? (
          <div className="mt-1.5 flex items-center gap-2 text-xs tabular-nums opacity-0 transition-opacity duration-200 focus-within:opacity-100 group-hover/assistant:opacity-100">
            <AssistantCopyButton row={row} />
            <ReplyInThreadButton messageId={row.message.id} />
            {!row.message.streaming && (
              <Tooltip>
                <TooltipTrigger
                  render={<p className="text-muted-foreground text-xs tabular-nums" />}
                >
                  {formatShortTimestamp(
                    row.message.completedAt ?? row.message.createdAt,
                    ctx.timestampFormat,
                  )}
                </TooltipTrigger>
                <TooltipPopup>
                  {formatChatTimestampTooltip(
                    row.message.completedAt ?? row.message.createdAt,
                    ctx.timestampFormat,
                  )}
                </TooltipPopup>
              </Tooltip>
            )}
          </div>
        ) : null}
      </div>
    </>
  );
}

function AssistantCopyButton({ row }: { row: Extract<TimelineRow, { kind: "message" }> }) {
  const assistantCopyState = resolveAssistantMessageCopyState({
    text: row.message.text ?? null,
    showCopyButton: row.showAssistantCopyButton,
    streaming: row.assistantCopyStreaming,
  });

  if (!assistantCopyState.visible) {
    return null;
  }

  return <MessageCopyButton text={assistantCopyState.text ?? ""} variant="ghost" />;
}

function ProposedPlanTimelineRow({
  row,
}: {
  row: Extract<TimelineRow, { kind: "proposed-plan" }>;
}) {
  const ctx = use(TimelineRowCtx);

  return (
    <div className="min-w-0 px-1 py-0.5">
      <ProposedPlanCard
        planMarkdown={row.proposedPlan.planMarkdown}
        environmentId={ctx.activeThreadEnvironmentId}
        threadRef={ctx.threadRef ?? undefined}
        cwd={ctx.markdownCwd}
        workspaceRoot={ctx.workspaceRoot}
      />
    </div>
  );
}

/** A page the agent showed with `html_render`, inline where it was shown. */
function HtmlRenderTimelineRow({ row }: { row: Extract<TimelineRow, { kind: "html-render" }> }) {
  const ctx = use(TimelineRowCtx);
  const { threadRef } = ctx;
  const { reference, pageKey, version, latest } = row.htmlRender;
  const openInPanel = useCallback(() => {
    if (!threadRef) return;
    // The newest version opens a tab that follows later revisions; an earlier
    // one opens the tab on exactly that version.
    useRightPanelStore.getState().openHtmlRender(threadRef, {
      pageKey,
      title: reference.title,
      version: latest ? null : version,
    });
  }, [threadRef, pageKey, reference.title, version, latest]);
  if (!latest) {
    // The agent has since replaced this version. The page itself is shown once,
    // where its newest version is; this keeps the place it used to be.
    return (
      <div className="min-w-0 px-1 py-0.5" data-html-render-superseded={reference.attachmentId}>
        <button
          type="button"
          disabled={!threadRef}
          onClick={openInPanel}
          className="flex max-w-full items-center gap-1.5 rounded-md px-1.5 py-1 text-xs text-muted-foreground hover:bg-accent/60 hover:text-foreground disabled:pointer-events-none"
        >
          <HistoryIcon className="size-3 shrink-0" />
          <span className="truncate">
            {reference.title} · version {version}, since updated
          </span>
        </button>
      </div>
    );
  }
  return (
    <div className="min-w-0 px-1 py-0.5">
      <HtmlRenderCard
        environmentId={ctx.activeThreadEnvironmentId}
        reference={reference}
        onOpenInPanel={threadRef ? openInPanel : undefined}
      />
    </div>
  );
}

/**
 * The "this conversation was continued elsewhere" notice, and its mirror image
 * on the thread that picked the work up.
 *
 * It is deliberately a full-width card rather than a work-log line: the point
 * of the notice is the link, and the reason it exists at all is so that opening
 * an old thread months later answers "what happened to this?" without having to
 * reconstruct it. Archiving would hide the thread; this just labels it.
 */
function HandoffTimelineRow({ row }: { row: Extract<TimelineRow, { kind: "handoff" }> }) {
  const ctx = use(TimelineRowCtx);
  const continued = row.handoff.direction === "continuedIn";

  return (
    <div className="min-w-0 px-1 py-0.5">
      <button
        type="button"
        onClick={() => ctx.onOpenThread(row.handoff.counterpartThreadId)}
        className="group flex w-full items-center gap-2.5 rounded-lg border border-border/70 bg-card/60 px-3 py-2 text-left transition-colors hover:border-border hover:bg-accent/50 hover:cursor-pointer"
      >
        <GitBranchIcon className="size-4 shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1">
          <span className="block text-[11px] font-medium text-muted-foreground">
            {continued ? "Continued in a new conversation" : "Spun off from"}
          </span>
          <span className="block truncate text-sm text-foreground">
            {row.handoff.counterpartTitle}
          </span>
        </span>
        <ArrowRightIcon className="size-3.5 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5" />
      </button>
    </div>
  );
}

function WorkingTimelineRow({ row }: { row: Extract<TimelineRow, { kind: "working" }> }) {
  return (
    <div className="py-0.5 pl-1.5">
      <LiveThoughtLine turnId={row.turnId} />
      <div className="flex items-center gap-2 pt-1 text-[11px] text-muted-foreground/70 tabular-nums">
        <span className="inline-flex items-center gap-[3px]">
          <span className="h-1 w-1 rounded-full bg-muted-foreground/30 animate-pulse" />
          <span className="h-1 w-1 rounded-full bg-muted-foreground/30 animate-pulse [animation-delay:200ms]" />
          <span className="h-1 w-1 rounded-full bg-muted-foreground/30 animate-pulse [animation-delay:400ms]" />
        </span>
        <span>
          {row.createdAt ? (
            <>
              Working for <WorkingTimer createdAt={row.createdAt} />
            </>
          ) : (
            "Working..."
          )}
        </span>
      </div>
    </div>
  );
}

/**
 * The agent's latest thought for the running turn. Subscribes to the live
 * thought store itself so a new thought re-renders only this line.
 */
function LiveThoughtLine({ turnId }: { turnId: TurnId | null }) {
  const { routeThreadKey } = use(TimelineRowCtx);
  const text = useLiveThoughtText(routeThreadKey, turnId);
  if (text === null) {
    return null;
  }
  return (
    <div className="flex min-w-0 items-start gap-1.5 pt-1 text-xs leading-snug text-muted-foreground/80">
      <BrainIcon aria-hidden className="mt-px size-3 shrink-0 text-muted-foreground/60" />
      <span className="line-clamp-2 min-w-0 break-words" title={text}>
        {text}
      </span>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Self-ticking labels — update their own text nodes so elapsed-time display
// does not create a React commit every second while a response is streaming.
// ---------------------------------------------------------------------------

/** Live "Working for Xs" label. */
function WorkingTimer({ createdAt }: { createdAt: string }) {
  const textRef = useRef<HTMLSpanElement>(null);
  const initialText = formatWorkingTimerNow(createdAt);

  useEffect(() => {
    const updateText = () => {
      if (textRef.current) {
        textRef.current.textContent = formatWorkingTimerNow(createdAt);
      }
    };
    let timer: ReturnType<typeof setInterval> | undefined;
    const syncVisibility = () => {
      clearInterval(timer);
      if (document.visibilityState === "hidden") return;
      updateText();
      timer = setInterval(updateText, 1000);
    };
    syncVisibility();
    document.addEventListener("visibilitychange", syncVisibility);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", syncVisibility);
    };
  }, [createdAt]);

  return (
    <span ref={textRef} className="tabular-nums">
      {initialText}
    </span>
  );
}

// ---------------------------------------------------------------------------
// Extracted row sections — own their state / store subscriptions so changes
// re-render only the affected row, not the entire list.
// ---------------------------------------------------------------------------

/** Collapsed state shows the earliest chunk so "Show more" only appends rows downward. */
const WorkGroupSection = memo(function WorkGroupSection({
  groupedEntries,
}: {
  groupedEntries: Extract<MessagesTimelineRow, { kind: "work" }>["groupedEntries"];
}) {
  const { workspaceRoot } = use(TimelineRowCtx);
  const [isExpanded, setIsExpanded] = useState(false);
  const sectionRef = useRef<HTMLElement>(null);
  const anchorBottomBeforeToggleRef = useRef<number | null>(null);
  const nonEmptyEntries = useMemo(
    () => groupedEntries.filter((entry) => !workEntryIndicatesToolNeutralStatus(entry)),
    [groupedEntries],
  );
  const hasOverflow = nonEmptyEntries.length > MAX_VISIBLE_WORK_LOG_ENTRIES;
  const visibleEntries =
    hasOverflow && !isExpanded
      ? nonEmptyEntries.slice(-MAX_VISIBLE_WORK_LOG_ENTRIES)
      : nonEmptyEntries;
  const hiddenCount = nonEmptyEntries.length - visibleEntries.length;
  const onlyToolEntries = nonEmptyEntries.every((entry) => workLogEntryIsToolLike(entry));
  const groupLabel = onlyToolEntries
    ? nonEmptyEntries.length === 1
      ? "1 tool call"
      : `${nonEmptyEntries.length} tool calls`
    : "work log";

  useLayoutEffect(() => {
    const anchorBottomBeforeToggle = anchorBottomBeforeToggleRef.current;
    anchorBottomBeforeToggleRef.current = null;

    if (anchorBottomBeforeToggle === null) {
      return;
    }

    const section = sectionRef.current;
    if (!section) {
      return;
    }

    const delta = section.getBoundingClientRect().bottom - anchorBottomBeforeToggle;
    if (Math.abs(delta) < 0.5) {
      return;
    }

    const scroller = findNearestVerticalScroller(section);
    if (scroller) {
      scroller.scrollTop += delta;
    } else {
      window.scrollBy(0, delta);
    }
  }, [isExpanded]);

  const toggleExpanded = () => {
    anchorBottomBeforeToggleRef.current =
      sectionRef.current?.getBoundingClientRect().bottom ?? null;
    setIsExpanded((v) => !v);
  };

  if (nonEmptyEntries.length === 0) return null;

  return (
    <section ref={sectionRef} className="-mx-1 space-y-0.5 px-1 py-0.5" aria-label={groupLabel}>
      {!onlyToolEntries && (
        <p className="px-0.5 pb-0.5 font-medium text-[11px] text-muted-foreground/65">
          {groupLabel}
        </p>
      )}
      <div className="space-y-px">
        {visibleEntries.map((workEntry) => (
          <SimpleWorkEntryRow
            key={workEntry.id}
            workEntry={workEntry}
            workspaceRoot={workspaceRoot}
          />
        ))}
      </div>
      {hasOverflow && (
        <button
          type="button"
          className="flex w-full cursor-pointer items-center gap-1.5 rounded-md px-0.5 py-0.5 text-left text-[12px] leading-5 transition-colors duration-150 hover:bg-accent/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70"
          onClick={toggleExpanded}
        >
          <span className="flex size-5 shrink-0 items-center justify-center text-muted-foreground/65">
            {isExpanded ? (
              <ChevronUpIcon className="size-3.5 shrink-0 opacity-70" />
            ) : (
              <ChevronDownIcon className="size-3.5 shrink-0 opacity-70" />
            )}
          </span>
          {isExpanded ? (
            <span className="font-medium text-foreground/82">Show fewer tool calls</span>
          ) : (
            <span className="font-medium text-foreground/82">
              +{hiddenCount} previous tool {hiddenCount === 1 ? "call" : "calls"}
            </span>
          )}
        </button>
      )}
    </section>
  );
});

function findNearestVerticalScroller(element: HTMLElement): HTMLElement | null {
  let parent = element.parentElement;
  while (parent) {
    const { overflowY } = window.getComputedStyle(parent);
    if (
      (overflowY === "auto" || overflowY === "scroll" || overflowY === "overlay") &&
      parent.scrollHeight > parent.clientHeight
    ) {
      return parent;
    }
    parent = parent.parentElement;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Leaf components
// ---------------------------------------------------------------------------

const UserMessageTerminalContextInlineLabel = memo(
  function UserMessageTerminalContextInlineLabel(props: { context: ParsedTerminalContextEntry }) {
    const tooltipText =
      props.context.body.length > 0
        ? `${props.context.header}\n${props.context.body}`
        : props.context.header;

    return <TerminalContextInlineChip label={props.context.header} tooltipText={tooltipText} />;
  },
);

const UserMessageElementContextChip = memo(function UserMessageElementContextChip(props: {
  context: ParsedElementContextEntry;
}) {
  const tooltipText = props.context.body
    ? `${props.context.header}\n${props.context.body}`
    : props.context.header;
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span className="inline-flex max-w-full items-center gap-1 rounded-md border border-border/70 bg-background/70 px-1.5 py-0.5 text-xs text-foreground/85">
            <MousePointerClickIcon className="size-3 shrink-0" />
            <span className="truncate">{props.context.header}</span>
          </span>
        }
      />
      <TooltipPopup side="top" className="max-w-96 whitespace-pre-wrap leading-tight">
        {tooltipText}
      </TooltipPopup>
    </Tooltip>
  );
});

function UserMessagePreviewAnnotationCard(props: {
  annotation: ParsedPreviewAnnotation;
  image: NonNullable<TimelineMessage["attachments"]>[number] | null;
}) {
  const ctx = use(TimelineRowCtx);
  return (
    <div className="mb-2 flex max-w-full items-center overflow-hidden rounded-lg border border-border/70 bg-background/70">
      {props.image?.previewUrl ? (
        <button
          type="button"
          className="size-14 shrink-0 cursor-zoom-in overflow-hidden border-r border-border/70 bg-muted"
          aria-label={`Preview ${props.image.name}`}
          onClick={() => {
            if (!props.image) return;
            const preview = buildExpandedImagePreview([props.image], props.image.id);
            if (preview) ctx.onImageExpand(preview);
          }}
        >
          <img
            src={props.image.previewUrl}
            alt="Annotated preview crop"
            className="size-full object-cover"
          />
        </button>
      ) : null}
      <div className="min-w-0 px-2.5 py-2">
        {props.annotation.comment ? (
          <div className="max-w-80 truncate text-xs font-medium text-foreground/90">
            {props.annotation.comment}
          </div>
        ) : null}
        <div
          className={cn(
            "flex items-center gap-2 text-[10px] text-muted-foreground",
            props.annotation.comment && "mt-1",
          )}
        >
          {props.annotation.targetSummary ? (
            <span className="truncate">{props.annotation.targetSummary}</span>
          ) : null}
          {props.annotation.styleChanges.length > 0 ? (
            <span className="inline-flex shrink-0 items-center gap-1">
              <PaintbrushIcon className="size-3" />
              {props.annotation.styleChanges.length}
            </span>
          ) : null}
        </div>
      </div>
    </div>
  );
}

const MAX_COLLAPSED_USER_MESSAGE_LINES = 8;
const MAX_COLLAPSED_USER_MESSAGE_LENGTH = 600;
const COLLAPSED_USER_MESSAGE_FADE_HEIGHT_REM = 1.75;
const COLLAPSED_USER_MESSAGE_FADE_MASK = `linear-gradient(to bottom, black calc(100% - ${COLLAPSED_USER_MESSAGE_FADE_HEIGHT_REM}rem), transparent)`;

function shouldCollapseUserMessage(text: string): boolean {
  if (text.trim().length === 0) {
    return false;
  }

  return (
    text.length > MAX_COLLAPSED_USER_MESSAGE_LENGTH ||
    text.split("\n").length > MAX_COLLAPSED_USER_MESSAGE_LINES
  );
}

// DealJourney's Dealy Dev inbox (backend/scripts/agent_inbox/prompt.py, _headline)
// opens every prompt with the founders' quoted words, then a `---` divider, then
// the agent briefing. Collapsed, show the whole quote and stop at the divider —
// the briefing is the same every time and the quote is what Martin reads.
const DEALY_DEV_HEADLINE_PREFIX = "## Message for Dealy Dev in ";
const DEALY_DEV_HEADLINE_DIVIDER = "\n\n---\n\n";

function splitDealyDevHeadline(text: string): string | null {
  if (!text.startsWith(DEALY_DEV_HEADLINE_PREFIX)) return null;
  const dividerIndex = text.indexOf(DEALY_DEV_HEADLINE_DIVIDER);
  if (dividerIndex === -1) return null;
  return text.slice(0, dividerIndex);
}

const CollapsibleUserMessageBody = memo(function CollapsibleUserMessageBody(props: {
  text: string;
  terminalContexts: ParsedTerminalContextEntry[];
  skills: ReadonlyArray<Pick<ServerProviderSkill, "name" | "displayName">>;
  markdownCwd: string | undefined;
  footer?: ReactNode;
}) {
  const [expanded, setExpanded] = useState(false);
  const hasVisibleBody = props.text.trim().length > 0 || props.terminalContexts.length > 0;
  // Collapse decision must match what UserMessageBody actually renders —
  // <quote> marker lines are transformed away for display.
  const dealyDevHeadline = splitDealyDevHeadline(props.text);
  const canCollapse =
    hasVisibleBody &&
    (dealyDevHeadline !== null ||
      shouldCollapseUserMessage(formatQuoteBlocksForDisplay(props.text)));
  const isCollapsed = canCollapse && !expanded;
  // A Dealy Dev prompt collapses to exactly its headline, so no height cap or fade.
  const isHeightClamped = isCollapsed && dealyDevHeadline === null;

  return (
    <div>
      {hasVisibleBody ? (
        <div
          className={cn("relative", isHeightClamped && "max-h-44 overflow-hidden")}
          data-user-message-body="true"
          data-user-message-collapsed={isCollapsed ? "true" : "false"}
          data-user-message-collapsible={canCollapse ? "true" : "false"}
          data-user-message-fade={isHeightClamped ? "true" : "false"}
          style={
            isHeightClamped
              ? {
                  WebkitMaskImage: COLLAPSED_USER_MESSAGE_FADE_MASK,
                  maskImage: COLLAPSED_USER_MESSAGE_FADE_MASK,
                }
              : undefined
          }
        >
          <UserMessageBody
            text={isCollapsed && dealyDevHeadline !== null ? dealyDevHeadline : props.text}
            terminalContexts={props.terminalContexts}
            skills={props.skills}
            markdownCwd={props.markdownCwd}
          />
        </div>
      ) : null}
      {canCollapse || props.footer ? (
        <div
          className={cn(
            "mt-1.5 flex items-center gap-2",
            canCollapse && props.footer ? "justify-between" : "justify-end",
          )}
          data-user-message-footer="true"
        >
          {canCollapse ? (
            <Button
              type="button"
              size="xs"
              variant="ghost"
              aria-expanded={expanded}
              data-scroll-anchor-ignore
              onClick={() => setExpanded((value) => !value)}
              className="-ml-1 h-6 rounded-md px-1.5 text-xs text-muted-foreground/72 hover:bg-muted/55 hover:text-foreground/85"
            >
              {expanded ? "Show less" : "Show full message"}
            </Button>
          ) : null}
          {props.footer ? (
            <div className="ml-auto flex items-center gap-2">{props.footer}</div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
});

const UserMessageBody = memo(function UserMessageBody(props: {
  text: string;
  terminalContexts: ParsedTerminalContextEntry[];
  skills: ReadonlyArray<Pick<ServerProviderSkill, "name" | "displayName">>;
  markdownCwd: string | undefined;
}) {
  const ctx = use(TimelineRowCtx);
  // <quote> blocks are sent to the model verbatim but render as blockquotes —
  // the sanitize pipeline would otherwise strip the tags without a trace.
  const displayText = formatQuoteBlocksForDisplay(props.text);
  const renderInlineMarkdownSegment = (text: string, key: string) => {
    const leadingWhitespace = /^\s+/.exec(text)?.[0] ?? "";
    const textWithoutLeadingWhitespace = text.slice(leadingWhitespace.length);
    const trailingWhitespace = /\s+$/.exec(textWithoutLeadingWhitespace)?.[0] ?? "";
    const content = textWithoutLeadingWhitespace.slice(
      0,
      textWithoutLeadingWhitespace.length - trailingWhitespace.length,
    );

    return (
      <Fragment key={key}>
        {leadingWhitespace ? <span aria-hidden="true">{leadingWhitespace}</span> : null}
        {content ? (
          <ChatMarkdown
            text={content}
            cwd={props.markdownCwd}
            threadRef={ctx.threadRef ?? undefined}
            skills={props.skills}
            className="text-foreground"
            lineBreaks
          />
        ) : null}
        {trailingWhitespace ? <span aria-hidden="true">{trailingWhitespace}</span> : null}
      </Fragment>
    );
  };

  const reviewCommentSegments = parseReviewCommentMessageSegments(displayText);
  if (reviewCommentSegments.some((segment) => segment.kind === "review-comment")) {
    return (
      <div className="space-y-3 text-sm leading-relaxed text-foreground">
        {reviewCommentSegments.map((segment) =>
          segment.kind === "text" ? (
            segment.text.trim().length > 0 ? (
              <div key={segment.id} className="wrap-break-word">
                <ChatMarkdown
                  text={segment.text.trim()}
                  cwd={props.markdownCwd}
                  threadRef={ctx.threadRef ?? undefined}
                  skills={props.skills}
                  className="text-foreground"
                  lineBreaks
                />
              </div>
            ) : null
          ) : (
            <UserMessageReviewCommentCard key={segment.comment.id} comment={segment.comment} />
          ),
        )}
      </div>
    );
  }

  if (props.terminalContexts.length > 0) {
    const hasEmbeddedInlineLabels = textContainsInlineTerminalContextLabels(
      displayText,
      props.terminalContexts,
    );
    const inlinePrefix = buildInlineTerminalContextText(props.terminalContexts);
    const inlineNodes: ReactNode[] = [];

    if (hasEmbeddedInlineLabels) {
      let cursor = 0;

      for (const context of props.terminalContexts) {
        const label = formatInlineTerminalContextLabel(context.header);
        const matchIndex = displayText.indexOf(label, cursor);
        if (matchIndex === -1) {
          inlineNodes.length = 0;
          break;
        }
        if (matchIndex > cursor) {
          inlineNodes.push(
            renderInlineMarkdownSegment(
              displayText.slice(cursor, matchIndex),
              `user-terminal-context-inline-before:${context.header}:${cursor}`,
            ),
          );
        }
        inlineNodes.push(
          <UserMessageTerminalContextInlineLabel
            key={`user-terminal-context-inline:${context.header}`}
            context={context}
          />,
        );
        cursor = matchIndex + label.length;
      }

      if (inlineNodes.length > 0) {
        if (cursor < displayText.length) {
          inlineNodes.push(
            renderInlineMarkdownSegment(
              displayText.slice(cursor),
              `user-message-terminal-context-inline-rest:${cursor}`,
            ),
          );
        }

        return (
          <div className="whitespace-pre-wrap wrap-break-word text-sm leading-relaxed text-foreground">
            {inlineNodes}
          </div>
        );
      }
    }

    for (const context of props.terminalContexts) {
      inlineNodes.push(
        <UserMessageTerminalContextInlineLabel
          key={`user-terminal-context-inline:${context.header}`}
          context={context}
        />,
      );
      inlineNodes.push(
        <span key={`user-terminal-context-inline-space:${context.header}`} aria-hidden="true">
          {" "}
        </span>,
      );
    }

    if (displayText.length > 0) {
      inlineNodes.push(
        <ChatMarkdown
          key="user-message-terminal-context-inline-text"
          text={displayText}
          cwd={props.markdownCwd}
          threadRef={ctx.threadRef ?? undefined}
          skills={props.skills}
          className="text-foreground"
          lineBreaks
        />,
      );
    } else if (inlinePrefix.length === 0) {
      return null;
    }

    return (
      <div className="whitespace-pre-wrap wrap-break-word text-sm leading-relaxed text-foreground">
        {inlineNodes}
      </div>
    );
  }

  if (displayText.length === 0) {
    return null;
  }

  return (
    <ChatMarkdown
      text={displayText}
      cwd={props.markdownCwd}
      threadRef={ctx.threadRef ?? undefined}
      skills={props.skills}
      className="text-foreground"
      lineBreaks
    />
  );
});

function UserMessageReviewCommentCard({ comment }: { comment: ReviewCommentContext }) {
  const ctx = use(TimelineRowCtx);
  const fenceLanguage = comment.fenceLanguage ?? "diff";
  const renderablePatch = getRenderablePatch(
    buildReviewCommentRenderablePatch(comment),
    `review-comment:${comment.id}`,
  );

  return (
    <div className="space-y-2 rounded-lg border border-border/70 bg-background/70 p-3">
      <div className="space-y-1">
        <div className="text-xs font-medium text-foreground">
          {formatWorkspaceRelativePath(comment.filePath, ctx.workspaceRoot)}
        </div>
        <div className="text-[11px] text-muted-foreground">
          {comment.sectionTitle} · {comment.rangeLabel}
        </div>
      </div>
      {comment.text.length > 0 && (
        <div className="whitespace-pre-wrap wrap-break-word text-sm">
          <SkillInlineText text={comment.text} skills={ctx.skills} />
        </div>
      )}
      {fenceLanguage !== "diff" && comment.diff.trim().length > 0 && (
        <ChatMarkdown
          text={formatReviewCommentFence(fenceLanguage, comment.diff)}
          cwd={ctx.markdownCwd}
          threadRef={ctx.threadRef ?? undefined}
          skills={ctx.skills}
          className="text-foreground"
        />
      )}
      {renderablePatch?.kind === "files" &&
        renderablePatch.files.map((fileDiff) => (
          <FileDiff
            key={resolveFileDiffPath(fileDiff)}
            fileDiff={fileDiff}
            options={{
              collapsed: false,
              diffStyle: "unified",
              theme: resolveDiffThemeName(ctx.resolvedTheme),
            }}
          />
        ))}
      {renderablePatch?.kind === "raw" && (
        <pre className="overflow-x-auto rounded-md bg-muted/40 p-2 text-xs">
          {renderablePatch.text}
        </pre>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Structural sharing — reuse old row references when data hasn't changed
// so LegendList (and React) can skip re-rendering unchanged items.
// ---------------------------------------------------------------------------

/** Returns a structurally-shared copy of `rows`: for each row whose content
 *  hasn't changed since last call, the previous object reference is reused. */
function useStableRows(rows: MessagesTimelineRow[]): MessagesTimelineRow[] {
  const prevState = useRef<StableMessagesTimelineRowsState>({
    byId: new Map<string, MessagesTimelineRow>(),
    result: [],
  });

  return useMemo(() => {
    const nextState = computeStableMessagesTimelineRows(rows, prevState.current);
    prevState.current = nextState;
    return nextState.result;
  }, [rows]);
}

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

function formatWorkingTimer(startIso: string, endIso: string): string | null {
  const startedAtMs = Date.parse(startIso);
  const endedAtMs = Date.parse(endIso);
  if (!Number.isFinite(startedAtMs) || !Number.isFinite(endedAtMs)) {
    return null;
  }

  const elapsedSeconds = Math.max(0, Math.floor((endedAtMs - startedAtMs) / 1000));
  if (elapsedSeconds < 60) {
    return `${elapsedSeconds}s`;
  }

  const hours = Math.floor(elapsedSeconds / 3600);
  const minutes = Math.floor((elapsedSeconds % 3600) / 60);
  const seconds = elapsedSeconds % 60;

  if (hours > 0) {
    return minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`;
  }

  return seconds > 0 ? `${minutes}m ${seconds}s` : `${minutes}m`;
}

function formatWorkingTimerNow(startIso: string): string {
  return formatWorkingTimer(startIso, new Date().toISOString()) ?? "0s";
}

type WorkEntryIconName =
  | "bot"
  | "check"
  | "circle-alert"
  | "eye"
  | "globe"
  | "hammer"
  | "message-circle"
  | "square-pen"
  | "terminal"
  | "wrench"
  | "x"
  | "zap";

function WorkEntryIconSvg({ name, className }: { name: WorkEntryIconName; className: string }) {
  switch (name) {
    case "bot":
      return <BotIcon className={className} aria-hidden />;
    case "check":
      return <CheckIcon className={className} aria-hidden />;
    case "circle-alert":
      return <CircleAlertIcon className={className} aria-hidden />;
    case "eye":
      return <EyeIcon className={className} aria-hidden />;
    case "globe":
      return <GlobeIcon className={className} aria-hidden />;
    case "hammer":
      return <HammerIcon className={className} aria-hidden />;
    case "message-circle":
      return <MessageCircleIcon className={className} aria-hidden />;
    case "square-pen":
      return <SquarePenIcon className={className} aria-hidden />;
    case "terminal":
      return <TerminalIcon className={className} aria-hidden />;
    case "wrench":
      return <WrenchIcon className={className} aria-hidden />;
    case "x":
      return <XIcon className={className} aria-hidden />;
    case "zap":
      return <ZapIcon className={className} aria-hidden />;
  }
}

function workToneIcon(tone: TimelineWorkEntry["tone"]): {
  iconName: WorkEntryIconName;
  className: string;
} {
  if (tone === "error") {
    return {
      iconName: "circle-alert",
      className: "text-foreground/92",
    };
  }
  if (tone === "thinking") {
    return {
      iconName: "bot",
      className: "text-foreground/92",
    };
  }
  if (tone === "info") {
    return {
      iconName: "check",
      className: "text-muted-foreground",
    };
  }
  return {
    iconName: "zap",
    className: "text-foreground/92",
  };
}

function workEntryPreview(
  workEntry: Pick<TimelineWorkEntry, "detail" | "command" | "changedFiles">,
  workspaceRoot: string | undefined,
) {
  if (workEntry.command) return workEntry.command;
  if (workEntry.detail) return workEntry.detail;
  if ((workEntry.changedFiles?.length ?? 0) === 0) return null;
  const [firstPath] = workEntry.changedFiles ?? [];
  if (!firstPath) return null;
  const displayPath = formatWorkspaceRelativePath(firstPath, workspaceRoot);
  return workEntry.changedFiles!.length === 1
    ? displayPath
    : `${displayPath} +${workEntry.changedFiles!.length - 1} more`;
}

function workEntryRawCommand(
  workEntry: Pick<TimelineWorkEntry, "command" | "rawCommand">,
): string | null {
  const rawCommand = workEntry.rawCommand?.trim();
  if (!rawCommand || !workEntry.command) {
    return null;
  }
  return rawCommand === workEntry.command.trim() ? null : rawCommand;
}

function buildToolCallExpandedBody(
  workEntry: TimelineWorkEntry,
  workspaceRoot: string | undefined,
): string | null {
  const blocks: string[] = [];
  if (workEntry.itemType === "mcp_tool_call" && workEntry.toolData !== undefined) {
    blocks.push(`MCP call\n${JSON.stringify(workEntry.toolData, null, 2)}`);
  }
  const raw = workEntryRawCommand(workEntry);
  if (raw?.trim()) {
    blocks.push(raw.trim());
  } else if (workEntry.command?.trim()) {
    blocks.push(workEntry.command.trim());
  }
  if (workEntry.detail?.trim()) {
    blocks.push(workEntry.detail.trim());
  }
  const changedFiles = workEntry.changedFiles ?? [];
  if (changedFiles.length > 0) {
    blocks.push(
      changedFiles
        .map((filePath) => formatWorkspaceRelativePath(filePath, workspaceRoot))
        .join("\n"),
    );
  }
  return blocks.length > 0 ? blocks.join("\n\n") : null;
}

function workEntryIconName(workEntry: TimelineWorkEntry): WorkEntryIconName {
  if (
    workEntry.sourceActivityKind === "user-input.requested" ||
    workEntry.sourceActivityKind === "user-input.resolved"
  ) {
    return "message-circle";
  }
  if (workEntry.requestKind === "command") return "terminal";
  if (workEntry.requestKind === "file-read") return "eye";
  if (workEntry.requestKind === "file-change") return "square-pen";

  if (workEntry.itemType === "command_execution" || workEntry.command) {
    return "terminal";
  }
  if (workEntry.itemType === "file_change" || (workEntry.changedFiles?.length ?? 0) > 0) {
    return "square-pen";
  }
  if (workEntry.itemType === "web_search") return "globe";
  if (workEntry.itemType === "image_view") return "eye";

  switch (workEntry.itemType) {
    case "mcp_tool_call":
      return "wrench";
    case "dynamic_tool_call":
    case "collab_agent_tool_call":
      return "hammer";
  }

  return workToneIcon(workEntry.tone).iconName;
}

function capitalizePhrase(value: string): string {
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return value;
  }
  return `${trimmed.charAt(0).toUpperCase()}${trimmed.slice(1)}`;
}

function toolWorkEntryHeading(workEntry: TimelineWorkEntry): string {
  if (!workEntry.toolTitle) {
    return capitalizePhrase(normalizeCompactToolLabel(workEntry.label));
  }
  return capitalizePhrase(normalizeCompactToolLabel(workEntry.toolTitle));
}

const stopRowToggle = (e: { stopPropagation: () => void }) => e.stopPropagation();

const SimpleWorkEntryRow = memo(function SimpleWorkEntryRow(props: {
  workEntry: TimelineWorkEntry;
  workspaceRoot: string | undefined;
}) {
  const { workEntry, workspaceRoot } = props;
  const activity = use(TimelineRowActivityCtx);
  const { threadRef, activeThreadEnvironmentId } = use(TimelineRowCtx);
  const [expanded, setExpanded] = useState(false);
  // A finished subagent's line opens onto its whole working, read on demand.
  const subagentTaskId = workEntry.subagentTaskId;
  const loadSubagentWorking = useMemo(
    () =>
      subagentTaskId && threadRef
        ? subagentTranscriptLoader(threadRef.environmentId, threadRef.threadId, subagentTaskId)
        : undefined,
    [subagentTaskId, threadRef],
  );
  const iconConfig = workToneIcon(workEntry.tone);
  // Runtime warnings are cautionary/informational (unknown SDK events, retries,
  // stderr noise) — not failures. Keep the red X for actual errors/tool fails.
  const showWarningIndicator = workEntry.sourceActivityKind === "runtime.warning";
  const entryIconName = showWarningIndicator ? "circle-alert" : workEntryIconName(workEntry);
  const heading = toolWorkEntryHeading(workEntry);
  const rawPreview = workEntryPreview(workEntry, workspaceRoot);
  const preview =
    rawPreview &&
    normalizeCompactToolLabel(rawPreview).toLowerCase() ===
      normalizeCompactToolLabel(heading).toLowerCase()
      ? null
      : rawPreview;
  const displayText = preview ? `${heading} - ${preview}` : heading;
  const expandedBody = buildToolCallExpandedBody(workEntry, workspaceRoot);
  const canExpand =
    expandedBody !== null || workEntry.image !== undefined || loadSubagentWorking !== undefined;
  const showFailedIndicator = workEntryIndicatesToolFailure(workEntry);
  const showDestructiveRowStyle =
    showFailedIndicator &&
    (workEntry.sourceActivityKind === "runtime.error" || !workLogEntryIsToolLike(workEntry));
  const iconWrapperClass = cn(
    "flex size-5 shrink-0 items-center justify-center",
    showWarningIndicator
      ? "text-warning"
      : showDestructiveRowStyle
        ? "text-destructive"
        : workEntry.tone === "tool" || showFailedIndicator
          ? "text-muted-foreground/65"
          : iconConfig.className,
  );
  const headingClass = showWarningIndicator
    ? "font-medium text-warning"
    : showDestructiveRowStyle
      ? "font-medium text-destructive"
      : "font-medium text-foreground/82";
  const turnSettled = !activity.activeTurnInProgress;
  const showNeutralIndicator = !turnSettled && workEntryIndicatesToolNeutralStatus(workEntry);
  const showSuccessIndicator =
    workEntryIndicatesToolSuccess(workEntry) ||
    (turnSettled && workEntryIndicatesToolNeutralStatus(workEntry));
  const rowToggleProps = canExpand
    ? {
        role: "button" as const,
        tabIndex: 0 as const,
        "aria-label": displayText,
        onClick: () => setExpanded((v) => !v),
        onKeyDown: (e: KeyboardEvent<HTMLDivElement>) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            setExpanded((v) => !v);
          }
        },
      }
    : {};

  return (
    <div
      className={cn(
        "flex flex-col rounded-md px-0.5 py-0.5 transition-colors",
        canExpand &&
          "cursor-pointer hover:bg-accent/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70",
      )}
      {...rowToggleProps}
    >
      <div className="flex select-none items-center gap-1.5 transition-[opacity,translate] duration-200">
        <span className={iconWrapperClass}>
          <WorkEntryIconSvg
            name={entryIconName}
            className="block size-3.5 shrink-0 stroke-[1.8] opacity-80"
          />
        </span>
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          <div className="min-w-0 flex-1 overflow-hidden">
            <p className="flex min-w-0 w-full items-baseline gap-1.5 text-[12px] leading-5">
              <span className={cn("min-w-0 shrink truncate", headingClass)}>{heading}</span>
              {workEntry.subagentModel ? (
                <SubagentModelBadge model={workEntry.subagentModel} />
              ) : null}
              {preview && (
                <span className="min-w-0 flex-1 truncate text-muted-foreground/55">{preview}</span>
              )}
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-px text-muted-foreground/55">
            <span
              className="flex size-4 shrink-0 items-center justify-center"
              aria-hidden={!canExpand}
            >
              {canExpand ? (
                <ChevronDownIcon
                  className={cn(
                    "size-3 shrink-0 opacity-70 transition-transform duration-200",
                    expanded && "rotate-180",
                  )}
                  aria-hidden
                />
              ) : null}
            </span>
            <span className="flex size-4 shrink-0 items-center justify-center">
              {showFailedIndicator ? (
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <span
                        className="flex size-4 items-center justify-center"
                        aria-label="Tool call failed"
                      />
                    }
                  >
                    <XIcon className="block size-3 shrink-0 text-destructive" aria-hidden />
                  </TooltipTrigger>
                  <TooltipPopup>Failed</TooltipPopup>
                </Tooltip>
              ) : showSuccessIndicator ? (
                <Tooltip>
                  <TooltipTrigger
                    render={<span className="flex size-4 items-center justify-center" />}
                  >
                    <span className="inline-flex size-4 items-center justify-center">
                      <CheckIcon
                        className="block size-3 shrink-0 stroke-current"
                        stroke="currentColor"
                        aria-hidden
                      />
                    </span>
                  </TooltipTrigger>
                  <TooltipPopup>Completed</TooltipPopup>
                </Tooltip>
              ) : showNeutralIndicator ? (
                <Tooltip>
                  <TooltipTrigger
                    render={<span className="flex size-4 items-center justify-center" />}
                  >
                    <MinusIcon className="block size-3 shrink-0 opacity-70" aria-hidden />
                  </TooltipTrigger>
                  <TooltipPopup>Empty</TooltipPopup>
                </Tooltip>
              ) : null}
            </span>
          </div>
        </div>
      </div>
      {expanded && workEntry.image ? (
        <div onClick={stopRowToggle} onPointerDown={stopRowToggle}>
          <LocalMarkdownImage
            key={workEntry.image.path}
            environmentId={activeThreadEnvironmentId}
            path={workEntry.image.path}
            alt="Viewed image"
          />
        </div>
      ) : null}
      {expanded && canExpand && expandedBody ? (
        <div
          className="mt-1 ms-7 cursor-default border-s border-border/45 ps-3 pt-0.5"
          onClick={stopRowToggle}
          onPointerDown={stopRowToggle}
        >
          <pre className="max-h-64 cursor-text overflow-auto whitespace-pre-wrap break-words font-mono text-[11px] leading-relaxed text-muted-foreground select-text">
            {expandedBody}
          </pre>
        </div>
      ) : null}
      {expanded && loadSubagentWorking ? (
        <div
          className="mt-1 ms-7 cursor-default border-s border-border/45 ps-3 pt-0.5 text-[12px]"
          onClick={stopRowToggle}
          onPointerDown={stopRowToggle}
        >
          <SubagentTranscript load={loadSubagentWorking} live={false} />
        </div>
      ) : null}
    </div>
  );
});
