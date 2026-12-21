import {
  type ApprovalRequestId,
  DEFAULT_MODEL,
  defaultInstanceIdForDriver,
  type EnvironmentId,
  type MessageId,
  type ModelSelection,
  type ProjectScript,
  type ProjectId,
  type ProviderApprovalDecision,
  ProviderInstanceId,
  type ServerProvider,
  type ResolvedKeybindingsConfig,
  type ScopedThreadRef,
  ThreadId,
  type TurnId,
  type KeybindingCommand,
  OrchestrationThreadActivity,
  ProviderInteractionMode,
  ProviderDriverKind,
  RuntimeMode,
  TerminalOpenInput,
} from "@t3tools/contracts";
import {
  appendSideChatLink,
  buildSideChatStartCommand,
  parseSideChatCommand,
  scopedThreadKey,
  scopeProjectRef,
  scopeThreadRef,
  type SideChatParent,
} from "@t3tools/client-runtime";
import { createModelSelection } from "@t3tools/shared/model";
import { projectScriptCwd, projectScriptRuntimeEnv } from "@t3tools/shared/projectScripts";
import { truncate } from "@t3tools/shared/String";
import { nextTerminalId, resolveTerminalSessionLabel } from "@t3tools/shared/terminalLabels";
import { Debouncer } from "@tanstack/react-pacer";
import { lazy, memo, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { useShallow } from "zustand/react/shallow";
import { useVcsStatus } from "~/lib/vcsStatusState";
import { usePrimaryEnvironmentId } from "../environments/primary/context";
import { readEnvironmentApi } from "../environmentApi";
import { resolveAssetUrl } from "../assets/assetUrls";
import { isElectron } from "../env";
import { PreviewAutomationOwner } from "./preview/PreviewAutomationOwner";
import { readLocalApi } from "../localApi";
import { parseDiffRouteSearch, stripDiffSearchParams } from "../diffRouteSearch";
import {
  collapseExpandedComposerCursor,
  parseStandaloneComposerSlashCommand,
  parseStandaloneComposerUiSurfaceCommand,
} from "../composer-logic";
import {
  derivePendingApprovals,
  derivePendingUserInputs,
  derivePhase,
  deriveTimelineEntries,
  deriveActiveWorkStartedAt,
  deriveActivePlanState,
  deriveHandoffs,
  deriveHtmlPages,
  deriveHtmlRenders,
  takeHtmlRendersToOpenInPanel,
  derivePendingFollowups,
  type FollowupState,
  findSidebarProposedPlan,
  findLatestProposedPlan,
  createWorkLogSelector,
  hasActionableProposedPlan,
  isLatestTurnSettled,
} from "../session-logic";
import { FollowupChipDeck, type FollowupProjectChoice } from "./chat/FollowupChipDeck";
import { FollowupCustomStartDialog } from "./chat/FollowupCustomStartDialog";
import { QuoteSelectionOverlay } from "./chat/QuoteSelectionOverlay";
import { buildFollowupPrompt, buildFollowupThreadTitle } from "@t3tools/shared/followups";
import { buildQuoteInsertion } from "../quoteSelection";
import { type LegendListRef } from "@legendapp/list/react";
import {
  partialAnswers,
  buildPendingUserInputAnswers,
  derivePendingUserInputProgress,
  findFirstUnansweredPendingUserInputQuestionIndex,
  setPendingUserInputCustomAnswer,
  togglePendingUserInputOptionSelection,
  type PendingUserInputDraftAnswer,
} from "../pendingUserInput";
import {
  selectPendingUserInputDraft,
  usePendingUserInputDraftStore,
} from "../pendingUserInputDraftStore";
import { selectEnvironmentState, selectProjectsAcrossEnvironments, useStore } from "../store";
import {
  createProjectSelectorByRef,
  createThreadSelectorByRef,
  selectSideChatsOfThread,
} from "../storeSelectors";
import { SideChatPanel } from "./chat/SideChatPanel";
import { useUiStateStore } from "../uiStateStore";
import {
  buildPlanImplementationThreadTitle,
  buildPlanImplementationPrompt,
  resolvePlanFollowUpSubmission,
} from "../proposedPlan";
import {
  DEFAULT_INTERACTION_MODE,
  DEFAULT_RUNTIME_MODE,
  DEFAULT_THREAD_TERMINAL_ID,
  MAX_TERMINALS_PER_GROUP,
  type ChatMessage,
  type SessionPhase,
  type Thread,
  type TurnDiffSummary,
} from "../types";
import { useTheme } from "../hooks/useTheme";
import { useTurnDiffSummaries } from "../hooks/useTurnDiffSummaries";
import { useCommandPaletteStore } from "../commandPaletteStore";
import { buildTemporaryWorktreeBranchName } from "@t3tools/shared/git";
import { useMediaQuery } from "../hooks/useMediaQuery";
import { RIGHT_PANEL_INLINE_LAYOUT_MEDIA_QUERY } from "../rightPanelLayout";
import {
  selectActiveRightPanelKindWithUrl,
  selectActiveRightPanelSurface,
  selectThreadRightPanelState,
  type RightPanelSurface,
  useRightPanelStore,
} from "../rightPanelStore";
import { usePlanSidebarAutoOpenStore } from "../planSidebarAutoOpenStore";
import {
  isPreviewSupportedInRuntime,
  selectThreadPreviewState,
  usePreviewStateStore,
} from "../previewStateStore";
import { subscribePreviewAction } from "./preview/previewActionBus";
import { getConfiguredPreviewUrls } from "./preview/previewEmptyStateLogic";
// Lazy: keeps the entire preview component graph (webview host, favicon
// helper, Chromium error icon) out of the web bundle until first open.
const PreviewPanel = lazy(() =>
  import("./preview/PreviewPanel").then((mod) => ({ default: mod.PreviewPanel })),
);
const DiffPanel = lazy(() => import("./DiffPanel"));
const FilePreviewPanel = lazy(() => import("./files/FilePreviewPanel"));
const EMPTY_PENDING_FILE_SURFACE_IDS: ReadonlySet<string> = new Set();
import { BranchToolbar } from "./BranchToolbar";
import { resolveShortcutCommand, shortcutLabelForCommand } from "../keybindings";
import PlanSidebar from "./PlanSidebar";
import { OrchestratorBoardPanel } from "./OrchestratorBoardPanel";
import { HtmlPagePanel, HtmlPagesPanel } from "./chat/HtmlPagePanel";
import { MessageThreadPanel, type MessageThreadPendingQuote } from "./chat/MessageThreadPanel";
import type { MessagesTimelineSharedProps } from "./chat/MessagesTimeline";
import {
  anchorForActiveTurn,
  partitionMessageThreads,
  summarizeAnchorText,
} from "../messageThreads";
import ThreadTerminalDrawer from "./ThreadTerminalDrawer";
import { ChevronDownIcon, TriangleAlertIcon, WifiOffIcon } from "lucide-react";
import { RightPanelTabs } from "./RightPanelTabs";
import { DiffWorkerPoolProvider } from "./DiffWorkerPoolProvider";
import { cn, randomHex } from "~/lib/utils";
import { stackedThreadToast, toastManager } from "./ui/toast";
import { decodeProjectScriptKeybindingRule } from "~/lib/projectScriptKeybindings";
import { type NewProjectScriptInput } from "./ProjectScriptsControl";
import {
  commandForProjectScript,
  nextProjectScriptId,
  projectScriptIdFromCommand,
} from "~/projectScripts";
import { newCommandId, newDraftId, newMessageId, newThreadId } from "~/lib/utils";
import { formatProviderDriverKindLabel, resolveSelectableProvider } from "../providerModels";
import { useSettings } from "../hooks/useSettings";
import { useOrchestratorProjectId } from "../hooks/useOrchestratorConversation";
import {
  type AppModelOption,
  getAppModelOptionsForInstance,
  resolveAppModelSelectionForInstance,
} from "../modelSelection";
import {
  deriveProviderInstanceEntries,
  type ProviderInstanceEntry,
  sortProviderInstanceEntries,
} from "../providerInstances";
import { getTerminalFocusOwner } from "../lib/terminalFocus";
import {
  deriveLogicalProjectKeyFromSettings,
  selectProjectGroupingSettings,
} from "../logicalProject";
import {
  useSavedEnvironmentRegistryStore,
  useSavedEnvironmentRuntimeStore,
} from "../environments/runtime/catalog";
import { reconnectSavedEnvironment } from "../environments/runtime/service";
import { buildDraftThreadRouteParams } from "../threadRoutes";
import {
  type ComposerImageAttachment,
  type DraftThreadEnvMode,
  useComposerDraftStore,
  type DraftId,
} from "../composerDraftStore";
import { type TerminalContextDraft, type TerminalContextSelection } from "../lib/terminalContext";
import { selectThreadTerminalUiState, useTerminalUiStateStore } from "../terminalUiStateStore";
import { useKnownTerminalSessions, useThreadRunningTerminalIds } from "../terminalSessionState";
import { type ElementContextDraft } from "../lib/elementContext";
import { type ReviewCommentContext } from "../reviewCommentContext";
import { ChatComposer, type ChatComposerHandle } from "./chat/ChatComposer";
import {
  formatOutgoingPrompt,
  getComposerProviderState,
  IMAGE_ONLY_BOOTSTRAP_PROMPT,
} from "./chat/composerProviderState";
import { useMultiModelSelection } from "./chat/multiModelSelectionStore";
import { multiModelSelectionKey, resolveMultiModelSendBlockReason } from "./chat/multiModelSend";
import { useMultiModelSend } from "./chat/useMultiModelSend";
import { QueuedTurns } from "./chat/QueuedTurns";
import {
  type QueuedTurn,
  queuedTurnCommandForDispatch,
  selectQueuedTurns,
  useQueuedTurnStore,
} from "../queuedTurnStore";
import { ExpandedImageDialog } from "./chat/ExpandedImageDialog";
import { PullRequestThreadDialog } from "./PullRequestThreadDialog";
import { MessagesTimeline } from "./chat/MessagesTimeline";
import { ChatHeader } from "./chat/ChatHeader";
import { ThreadGoalBar } from "./chat/ThreadGoalBar";
import { PanelLayoutControls, RightPanelMaximizeControl } from "./chat/PanelLayoutControls";
import { type ExpandedImagePreview } from "./chat/ExpandedImagePreview";
import { NoActiveThreadState } from "./NoActiveThreadState";
import { resolveEffectiveEnvMode, resolveEnvironmentOptionLabel } from "./BranchToolbar.logic";
import { ProviderStatusBanner } from "./chat/ProviderStatusBanner";
import { ThreadErrorBanner } from "./chat/ThreadErrorBanner";
import { canSignInFromApp, looksLikeSignInFailure, useProviderSignIn } from "./providerSignIn";
import { ActiveSideChats } from "./chat/AgentsInspector";
import { BackgroundWorkBar } from "./chat/BackgroundWorkBar";
import { subagentTranscriptLoader } from "./chat/SubagentTranscript";
import { SecretRequestCards } from "./chat/SecretRequestCards";
import {
  buildResumeInterruptedPrompt,
  providerControlsSubagents,
  deriveBackgroundWork,
} from "../backgroundWork";
import { isIdleCompactionMessageId } from "@t3tools/shared/idleCompaction";
import { ComposerBannerStack, type ComposerBannerStackItem } from "./chat/ComposerBannerStack";
import {
  buildComposerMessageText,
  buildExpiredTerminalContextToastCopy,
  buildLocalDraftThread,
  type ComposerSendSnapshot,
  deriveTurnTitleSeed,
  collectUserMessageBlobPreviewUrls,
  createLocalDispatchSnapshot,
  deriveComposerSendState,
  hasServerAcknowledgedLocalDispatch,
  getStartedThreadModelChangeBlockReason,
  LAST_INVOKED_SCRIPT_BY_PROJECT_KEY,
  LastInvokedScriptByProjectSchema,
  type LocalDispatchSnapshot,
  PullRequestDialogState,
  cloneComposerImageForRetry,
  deriveLockedProvider,
  readFileAsDataUrl,
  resolveSendEnvMode,
  revokeBlobPreviewUrl,
  revokeUserMessagePreviewUrls,
  shouldWriteThreadErrorToCurrentServerThread,
  waitForStartedServerThread,
} from "./ChatView.logic";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { useComposerHandleContext } from "../composerHandleContext";
import {
  useServerAvailableEditors,
  useServerConfig,
  useServerKeybindings,
} from "~/rpc/serverState";
import { isTransportConnectionError, sanitizeThreadErrorMessage } from "~/rpc/transportError";
import { retainThreadDetailSubscription } from "../environments/runtime/service";
import { RightPanelSheet } from "./RightPanelSheet";
import { useTimelineFindRequestStore } from "../timelineFindStore";
import { Button } from "./ui/button";
import {
  buildVersionMismatchDismissalKey,
  dismissVersionMismatch,
  isVersionMismatchDismissed,
  resolveServerConfigVersionMismatch,
} from "../versionSkew";

const EMPTY_ACTIVITIES: OrchestrationThreadActivity[] = [];
const EMPTY_PROPOSED_PLANS: Thread["proposedPlans"] = [];
const EMPTY_PROVIDERS: ServerProvider[] = [];
const EMPTY_PROVIDER_SKILLS: ServerProvider["skills"] = [];
// The side-thread list scrolls itself; only the main timeline drives the
// "scroll to bottom" pill, so only its at-end state is worth tracking.
const NOOP_IS_AT_END_CHANGE = (): void => {};
const EMPTY_MESSAGE_THREAD_ENTRIES: ReturnType<typeof deriveTimelineEntries> = [];
const EMPTY_PENDING_USER_INPUT_ANSWERS: Record<string, PendingUserInputDraftAnswer> = {};
const EMPTY_FOLLOWUP_PROJECT_CHOICES: FollowupProjectChoice[] = [];
const TYPE_TO_FOCUS_EDITABLE_SELECTOR = [
  "input",
  "textarea",
  "select",
  '[contenteditable="true"]',
  '[contenteditable="plaintext-only"]',
  '[role="textbox"]',
].join(",");
const TYPE_TO_FOCUS_INTERACTIVE_SELECTOR = [
  "button",
  "a[href]",
  "summary",
  '[role="button"]',
  '[role="checkbox"]',
  '[role="menuitem"]',
  '[role="option"]',
  '[role="radio"]',
  '[role="switch"]',
  '[role="tab"]',
].join(",");
const TYPE_TO_FOCUS_FLOATING_LAYER_SELECTOR = [
  '[data-slot="dialog"]',
  '[data-slot="menu-popup"]',
  '[data-slot="select-popup"]',
  '[data-slot="popover-popup"]',
  '[data-slot="combobox-popup"]',
  '[data-slot="autocomplete-popup"]',
].join(",");

type EnvironmentUnavailableState = {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly connectionState: "connecting" | "disconnected" | "error";
};

type ThreadPlanCatalogEntry = Pick<Thread, "id" | "proposedPlans">;

function eventPathContainsSelector(event: Event, selector: string): boolean {
  const path = event.composedPath();
  if (path.length === 0 && event.target) {
    path.push(event.target);
  }
  return path.some((target) => target instanceof Element && target.closest(selector));
}

function shouldTypeToFocusComposer(event: KeyboardEvent): boolean {
  if (event.defaultPrevented || event.isComposing) return false;
  if (event.metaKey || event.ctrlKey || event.altKey) return false;
  if (event.key.length !== 1) return false;

  if (eventPathContainsSelector(event, TYPE_TO_FOCUS_EDITABLE_SELECTOR)) return false;
  if (eventPathContainsSelector(event, TYPE_TO_FOCUS_INTERACTIVE_SELECTOR)) return false;
  if (document.querySelector(TYPE_TO_FOCUS_FLOATING_LAYER_SELECTOR)) return false;

  return true;
}

function useThreadPlanCatalog(threadIds: readonly ThreadId[]): ThreadPlanCatalogEntry[] {
  return useStore(
    useMemo(() => {
      let previousThreadIds: readonly ThreadId[] = [];
      let previousResult: ThreadPlanCatalogEntry[] = [];
      let previousEntries = new Map<
        ThreadId,
        {
          shell: object | null;
          proposedPlanIds: readonly string[] | undefined;
          proposedPlansById: Record<string, Thread["proposedPlans"][number]> | undefined;
          entry: ThreadPlanCatalogEntry;
        }
      >();

      return (state) => {
        const sameThreadIds =
          previousThreadIds.length === threadIds.length &&
          previousThreadIds.every((id, index) => id === threadIds[index]);
        const nextEntries = new Map<
          ThreadId,
          {
            shell: object | null;
            proposedPlanIds: readonly string[] | undefined;
            proposedPlansById: Record<string, Thread["proposedPlans"][number]> | undefined;
            entry: ThreadPlanCatalogEntry;
          }
        >();
        const nextResult: ThreadPlanCatalogEntry[] = [];
        let changed = !sameThreadIds;

        for (const threadId of threadIds) {
          let shell: object | undefined;
          let proposedPlanIds: readonly string[] | undefined;
          let proposedPlansById: Record<string, Thread["proposedPlans"][number]> | undefined;

          for (const environmentState of Object.values(state.environmentStateById)) {
            const matchedShell = environmentState.threadShellById[threadId];
            if (!matchedShell) {
              continue;
            }
            shell = matchedShell;
            proposedPlanIds = environmentState.proposedPlanIdsByThreadId[threadId];
            proposedPlansById = environmentState.proposedPlanByThreadId[threadId] as
              | Record<string, Thread["proposedPlans"][number]>
              | undefined;
            break;
          }

          if (!shell) {
            const previous = previousEntries.get(threadId);
            if (
              previous &&
              previous.shell === null &&
              previous.proposedPlanIds === undefined &&
              previous.proposedPlansById === undefined
            ) {
              nextEntries.set(threadId, previous);
              continue;
            }
            changed = true;
            nextEntries.set(threadId, {
              shell: null,
              proposedPlanIds: undefined,
              proposedPlansById: undefined,
              entry: { id: threadId, proposedPlans: EMPTY_PROPOSED_PLANS },
            });
            continue;
          }

          const previous = previousEntries.get(threadId);
          if (
            previous &&
            previous.shell === shell &&
            previous.proposedPlanIds === proposedPlanIds &&
            previous.proposedPlansById === proposedPlansById
          ) {
            nextEntries.set(threadId, previous);
            nextResult.push(previous.entry);
            continue;
          }

          changed = true;
          const proposedPlans =
            proposedPlanIds && proposedPlanIds.length > 0 && proposedPlansById
              ? proposedPlanIds.flatMap((planId) => {
                  const proposedPlan = proposedPlansById?.[planId];
                  return proposedPlan ? [proposedPlan] : [];
                })
              : EMPTY_PROPOSED_PLANS;
          const entry = { id: threadId, proposedPlans };
          nextEntries.set(threadId, {
            shell,
            proposedPlanIds,
            proposedPlansById,
            entry,
          });
          nextResult.push(entry);
        }

        if (!changed && previousResult.length === nextResult.length) {
          return previousResult;
        }

        previousThreadIds = threadIds;
        previousEntries = nextEntries;
        previousResult = nextResult;
        return nextResult;
      };
    }, [threadIds]),
  );
}

const SCRIPT_TERMINAL_COLS = 120;
const SCRIPT_TERMINAL_ROWS = 30;
/** How long Stop may spin before the composer reports that nothing stopped. */
const STOP_CONFIRM_TIMEOUT_MS = 10_000;

type ChatViewProps =
  | {
      environmentId: EnvironmentId;
      threadId: ThreadId;
      onDiffPanelOpen?: () => void;
      reserveTitleBarControlInset?: boolean;
      routeKind: "server";
      draftId?: never;
    }
  | {
      environmentId: EnvironmentId;
      threadId: ThreadId;
      onDiffPanelOpen?: () => void;
      reserveTitleBarControlInset?: boolean;
      routeKind: "draft";
      draftId: DraftId;
    };

interface TerminalLaunchContext {
  threadId: ThreadId;
  cwd: string;
  worktreePath: string | null;
}

type PersistentTerminalLaunchContext = Pick<TerminalLaunchContext, "cwd" | "worktreePath">;

function useLocalDispatchState(input: {
  activeThread: Thread | undefined;
  activeLatestTurn: Thread["latestTurn"] | null;
  phase: SessionPhase;
  activePendingApproval: ApprovalRequestId | null;
  activePendingUserInput: ApprovalRequestId | null;
  threadError: string | null | undefined;
}) {
  const [localDispatch, setLocalDispatch] = useState<LocalDispatchSnapshot | null>(null);

  const beginLocalDispatch = useCallback(
    (options?: { preparingWorktree?: boolean }) => {
      const preparingWorktree = Boolean(options?.preparingWorktree);
      setLocalDispatch((current) => {
        if (current) {
          return current.preparingWorktree === preparingWorktree
            ? current
            : { ...current, preparingWorktree };
        }
        return createLocalDispatchSnapshot(input.activeThread, options);
      });
    },
    [input.activeThread],
  );

  const resetLocalDispatch = useCallback(() => {
    setLocalDispatch(null);
  }, []);

  const serverAcknowledgedLocalDispatch = useMemo(
    () =>
      hasServerAcknowledgedLocalDispatch({
        localDispatch,
        phase: input.phase,
        latestTurn: input.activeLatestTurn,
        session: input.activeThread?.session ?? null,
        hasPendingApproval: input.activePendingApproval !== null,
        hasPendingUserInput: input.activePendingUserInput !== null,
        threadError: input.threadError,
      }),
    [
      input.activeLatestTurn,
      input.activePendingApproval,
      input.activePendingUserInput,
      input.activeThread?.session,
      input.phase,
      input.threadError,
      localDispatch,
    ],
  );

  useEffect(() => {
    if (!serverAcknowledgedLocalDispatch) {
      return;
    }
    resetLocalDispatch();
  }, [resetLocalDispatch, serverAcknowledgedLocalDispatch]);

  return {
    beginLocalDispatch,
    resetLocalDispatch,
    localDispatchStartedAt: localDispatch?.startedAt ?? null,
    isPreparingWorktree: localDispatch?.preparingWorktree ?? false,
    isSendBusy: localDispatch !== null && !serverAcknowledgedLocalDispatch,
  };
}

/** Same terminal ids (order ignored) — avoids reconcile when only server session ordering differs. */
function terminalIdListsEqual(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) {
    return false;
  }
  if (left.length === 0) {
    return true;
  }
  const sortedLeft = left.toSorted((a, b) => a.localeCompare(b));
  const sortedRight = right.toSorted((a, b) => a.localeCompare(b));
  for (let index = 0; index < sortedLeft.length; index += 1) {
    if (sortedLeft[index] !== sortedRight[index]) {
      return false;
    }
  }
  return true;
}

/**
 * Server knows about fewer sessions than the client, but every server id still exists locally.
 * Typical right after `terminal.open`: known-session list lags; reconciling would drop the new id
 * and later re-add it as a separate group (no split layout).
 */
function serverTerminalIdsStrictSubsetOfClient(
  serverIds: readonly string[],
  clientIds: readonly string[],
): boolean {
  if (serverIds.length >= clientIds.length || clientIds.length === 0) {
    return false;
  }
  const clientSet = new Set(clientIds);
  for (const id of serverIds) {
    if (!clientSet.has(id)) {
      return false;
    }
  }
  return true;
}

interface PersistentThreadTerminalDrawerProps {
  threadRef: { environmentId: EnvironmentId; threadId: ThreadId };
  threadId: ThreadId;
  visible: boolean;
  mode?: "drawer" | "panel";
  launchContext: PersistentTerminalLaunchContext | null;
  focusRequestId: number;
  splitShortcutLabel: string | undefined;
  splitVerticalShortcutLabel: string | undefined;
  newShortcutLabel: string | undefined;
  closeShortcutLabel: string | undefined;
  keybindings: ResolvedKeybindingsConfig;
  onAddTerminalContext: (selection: TerminalContextSelection) => void;
}

const PersistentThreadTerminalDrawer = memo(function PersistentThreadTerminalDrawer({
  threadRef,
  threadId,
  visible,
  mode = "drawer",
  launchContext,
  focusRequestId,
  splitShortcutLabel,
  splitVerticalShortcutLabel,
  newShortcutLabel,
  closeShortcutLabel,
  keybindings,
  onAddTerminalContext,
}: PersistentThreadTerminalDrawerProps) {
  const serverThread = useStore(useMemo(() => createThreadSelectorByRef(threadRef), [threadRef]));
  const draftThread = useComposerDraftStore((store) => store.getDraftThreadByRef(threadRef));
  const projectRef = serverThread
    ? scopeProjectRef(serverThread.environmentId, serverThread.projectId)
    : draftThread
      ? scopeProjectRef(draftThread.environmentId, draftThread.projectId)
      : null;
  const project = useStore(useMemo(() => createProjectSelectorByRef(projectRef), [projectRef]));
  const terminalUiState = useTerminalUiStateStore((state) =>
    selectThreadTerminalUiState(state.terminalUiStateByThreadKey, threadRef),
  );
  const knownTerminalSessions = useKnownTerminalSessions({
    environmentId: threadRef.environmentId,
    threadId,
  });
  const panelSurfaces = useRightPanelStore(
    (state) => selectThreadRightPanelState(state.byThreadKey, threadRef).surfaces,
  );
  const panelTerminalIds = useMemo(
    () =>
      new Set(
        panelSurfaces.flatMap((surface) =>
          surface.kind === "terminal" ? surface.terminalIds : [],
        ),
      ),
    [panelSurfaces],
  );
  const drawerTerminalSessions = useMemo(
    () =>
      knownTerminalSessions.filter((session) => !panelTerminalIds.has(session.target.terminalId)),
    [knownTerminalSessions, panelTerminalIds],
  );
  const terminalLabelsById = useMemo(() => {
    const next = new Map<string, string>();
    for (const session of drawerTerminalSessions) {
      next.set(
        session.target.terminalId,
        resolveTerminalSessionLabel(session.target.terminalId, session.state.summary),
      );
    }
    return next;
  }, [drawerTerminalSessions]);
  const terminalLaunchLocationsById = useMemo(() => {
    const next = new Map<
      string,
      {
        readonly cwd: string;
        readonly worktreePath: string | null;
        readonly runtimeEnv: Record<string, string>;
      }
    >();
    if (!project) {
      return next;
    }

    for (const session of drawerTerminalSessions) {
      const summary = session.state.summary;
      if (!summary) {
        continue;
      }
      const worktreePathForLaunch =
        launchContext !== null ? launchContext.worktreePath : summary.worktreePath;
      next.set(session.target.terminalId, {
        cwd: launchContext?.cwd ?? summary.cwd,
        worktreePath: worktreePathForLaunch,
        runtimeEnv: projectScriptRuntimeEnv({
          project: { cwd: project.cwd },
          worktreePath: worktreePathForLaunch,
        }),
      });
    }

    return next;
  }, [drawerTerminalSessions, launchContext, project]);
  const serverOrderedTerminalIds = useMemo(
    () => drawerTerminalSessions.map((session) => session.target.terminalId),
    [drawerTerminalSessions],
  );
  const storeSetTerminalHeight = useTerminalUiStateStore((state) => state.setTerminalHeight);
  const storeSplitTerminal = useTerminalUiStateStore((state) => state.splitTerminal);
  const storeSplitTerminalVertical = useTerminalUiStateStore(
    (state) => state.splitTerminalVertical,
  );
  const storeNewTerminal = useTerminalUiStateStore((state) => state.newTerminal);
  const storeSetActiveTerminal = useTerminalUiStateStore((state) => state.setActiveTerminal);
  const storeCloseTerminal = useTerminalUiStateStore((state) => state.closeTerminal);
  const reconcileTerminalIds = useTerminalUiStateStore((state) => state.reconcileTerminalIds);

  useEffect(() => {
    if (terminalIdListsEqual(serverOrderedTerminalIds, terminalUiState.terminalIds)) {
      return;
    }
    if (
      serverTerminalIdsStrictSubsetOfClient(serverOrderedTerminalIds, terminalUiState.terminalIds)
    ) {
      return;
    }
    reconcileTerminalIds(threadRef, serverOrderedTerminalIds);
  }, [reconcileTerminalIds, serverOrderedTerminalIds, terminalUiState.terminalIds, threadRef]);
  const [localFocusRequestId, setLocalFocusRequestId] = useState(0);
  const worktreePath = serverThread?.worktreePath ?? draftThread?.worktreePath ?? null;
  const effectiveWorktreePath = useMemo(() => {
    if (launchContext !== null) {
      return launchContext.worktreePath;
    }
    return worktreePath;
  }, [launchContext, worktreePath]);
  const cwd = useMemo(
    () =>
      launchContext?.cwd ??
      (project
        ? projectScriptCwd({
            project: { cwd: project.cwd },
            worktreePath: effectiveWorktreePath,
          })
        : null),
    [effectiveWorktreePath, launchContext?.cwd, project],
  );
  const runtimeEnv = useMemo(
    () =>
      project
        ? projectScriptRuntimeEnv({
            project: { cwd: project.cwd },
            worktreePath: effectiveWorktreePath,
          })
        : {},
    [effectiveWorktreePath, project],
  );

  const bumpFocusRequestId = useCallback(() => {
    if (!visible) {
      return;
    }
    setLocalFocusRequestId((value) => value + 1);
  }, [visible]);

  const setTerminalHeight = useCallback(
    (height: number) => {
      storeSetTerminalHeight(threadRef, height);
    },
    [storeSetTerminalHeight, threadRef],
  );

  const splitTerminal = useCallback(() => {
    const api = readEnvironmentApi(threadRef.environmentId);
    if (!api || !cwd) {
      return;
    }
    const terminalId = nextTerminalId(serverOrderedTerminalIds);
    storeSplitTerminal(threadRef, terminalId);
    bumpFocusRequestId();
    void (async () => {
      try {
        await api.terminal.open({
          threadId,
          terminalId,
          cwd,
          ...(effectiveWorktreePath != null ? { worktreePath: effectiveWorktreePath } : {}),
          env: runtimeEnv,
        });
      } catch {
        // Opening failed; the tab is already in the store — user can retry or close it.
      }
    })();
  }, [
    bumpFocusRequestId,
    cwd,
    effectiveWorktreePath,
    runtimeEnv,
    serverOrderedTerminalIds,
    storeSplitTerminal,
    threadId,
    threadRef,
  ]);
  const splitTerminalVertical = useCallback(() => {
    const api = readEnvironmentApi(threadRef.environmentId);
    if (!api || !cwd) {
      return;
    }
    const terminalId = nextTerminalId(serverOrderedTerminalIds);
    storeSplitTerminalVertical(threadRef, terminalId);
    bumpFocusRequestId();
    void api.terminal
      .open({
        threadId,
        terminalId,
        cwd,
        ...(effectiveWorktreePath != null ? { worktreePath: effectiveWorktreePath } : {}),
        env: runtimeEnv,
      })
      .catch(() => undefined);
  }, [
    bumpFocusRequestId,
    cwd,
    effectiveWorktreePath,
    runtimeEnv,
    serverOrderedTerminalIds,
    storeSplitTerminalVertical,
    threadId,
    threadRef,
  ]);

  const createNewTerminal = useCallback(() => {
    const api = readEnvironmentApi(threadRef.environmentId);
    if (!api || !cwd) {
      return;
    }
    const terminalId = nextTerminalId(serverOrderedTerminalIds);
    storeNewTerminal(threadRef, terminalId);
    bumpFocusRequestId();
    void (async () => {
      try {
        await api.terminal.open({
          threadId,
          terminalId,
          cwd,
          ...(effectiveWorktreePath != null ? { worktreePath: effectiveWorktreePath } : {}),
          env: runtimeEnv,
        });
      } catch {
        // Opening failed; the tab is already in the store — user can retry or close it.
      }
    })();
  }, [
    bumpFocusRequestId,
    cwd,
    effectiveWorktreePath,
    runtimeEnv,
    serverOrderedTerminalIds,
    storeNewTerminal,
    threadId,
    threadRef,
  ]);

  const activateTerminal = useCallback(
    (terminalId: string) => {
      storeSetActiveTerminal(threadRef, terminalId);
      bumpFocusRequestId();
    },
    [bumpFocusRequestId, storeSetActiveTerminal, threadRef],
  );

  const closeTerminal = useCallback(
    (terminalId: string) => {
      const api = readEnvironmentApi(threadRef.environmentId);
      if (!api) return;
      const isFinalTerminal = terminalUiState.terminalIds.length <= 1;
      const fallbackExitWrite = () =>
        api.terminal.write({ threadId, terminalId, data: "exit\n" }).catch(() => undefined);

      if ("close" in api.terminal && typeof api.terminal.close === "function") {
        void (async () => {
          if (isFinalTerminal) {
            await api.terminal.clear({ threadId, terminalId }).catch(() => undefined);
          }
          await api.terminal.close({
            threadId,
            terminalId,
            deleteHistory: true,
          });
        })().catch(() => fallbackExitWrite());
      } else {
        void fallbackExitWrite();
      }

      storeCloseTerminal(threadRef, terminalId);
      bumpFocusRequestId();
    },
    [bumpFocusRequestId, storeCloseTerminal, terminalUiState.terminalIds, threadId, threadRef],
  );

  const handleAddTerminalContext = useCallback(
    (selection: TerminalContextSelection) => {
      if (!visible) {
        return;
      }
      onAddTerminalContext(selection);
    },
    [onAddTerminalContext, visible],
  );

  if (!project || !terminalUiState.terminalOpen || !cwd) {
    return null;
  }

  return (
    <div className={cn(visible ? undefined : "hidden", mode === "panel" && "h-full min-h-0")}>
      <ThreadTerminalDrawer
        mode={mode}
        threadRef={threadRef}
        threadId={threadId}
        cwd={cwd}
        worktreePath={effectiveWorktreePath}
        runtimeEnv={runtimeEnv}
        visible={visible}
        height={terminalUiState.terminalHeight}
        // Known-session order is MRU and changes on focus; persisted store order keeps sidebar labels stable.
        terminalIds={terminalUiState.terminalIds}
        activeTerminalId={terminalUiState.activeTerminalId}
        terminalGroups={terminalUiState.terminalGroups}
        activeTerminalGroupId={terminalUiState.activeTerminalGroupId}
        focusRequestId={focusRequestId + localFocusRequestId + (visible ? 1 : 0)}
        onSplitTerminal={splitTerminal}
        onSplitTerminalVertical={splitTerminalVertical}
        onNewTerminal={createNewTerminal}
        splitShortcutLabel={visible ? splitShortcutLabel : undefined}
        splitVerticalShortcutLabel={visible ? splitVerticalShortcutLabel : undefined}
        newShortcutLabel={visible ? newShortcutLabel : undefined}
        closeShortcutLabel={visible ? closeShortcutLabel : undefined}
        keybindings={keybindings}
        onActiveTerminalChange={activateTerminal}
        onCloseTerminal={closeTerminal}
        onHeightChange={setTerminalHeight}
        onAddTerminalContext={handleAddTerminalContext}
        terminalLabelsById={terminalLabelsById}
        terminalLaunchLocationsById={terminalLaunchLocationsById}
      />
    </div>
  );
});

interface PersistentThreadTerminalPanelProps {
  threadRef: { environmentId: EnvironmentId; threadId: ThreadId };
  surface: Extract<RightPanelSurface, { kind: "terminal" }>;
  launchContext: PersistentTerminalLaunchContext | null;
  focusRequestId: number;
  keybindings: ResolvedKeybindingsConfig;
  onAddTerminalContext: (selection: TerminalContextSelection) => void;
  onSplitTerminal: () => void;
  onSplitTerminalVertical: () => void;
  onNewTerminal: () => void;
  onActiveTerminalChange: (terminalId: string) => void;
  onCloseTerminal: (terminalId: string) => void;
  splitShortcutLabel?: string | undefined;
  splitVerticalShortcutLabel?: string | undefined;
  newShortcutLabel?: string | undefined;
  closeShortcutLabel?: string | undefined;
}

const PersistentThreadTerminalPanel = memo(function PersistentThreadTerminalPanel({
  threadRef,
  surface,
  launchContext,
  focusRequestId,
  keybindings,
  onAddTerminalContext,
  onSplitTerminal,
  onSplitTerminalVertical,
  onNewTerminal,
  onActiveTerminalChange,
  onCloseTerminal,
  splitShortcutLabel,
  splitVerticalShortcutLabel,
  newShortcutLabel,
  closeShortcutLabel,
}: PersistentThreadTerminalPanelProps) {
  const serverThread = useStore(useMemo(() => createThreadSelectorByRef(threadRef), [threadRef]));
  const draftThread = useComposerDraftStore((store) => store.getDraftThreadByRef(threadRef));
  const projectRef = serverThread
    ? scopeProjectRef(serverThread.environmentId, serverThread.projectId)
    : draftThread
      ? scopeProjectRef(draftThread.environmentId, draftThread.projectId)
      : null;
  const project = useStore(useMemo(() => createProjectSelectorByRef(projectRef), [projectRef]));
  const knownTerminalSessions = useKnownTerminalSessions({
    environmentId: threadRef.environmentId,
    threadId: threadRef.threadId,
  });
  const terminalSummary =
    knownTerminalSessions.find((session) => session.target.terminalId === surface.activeTerminalId)
      ?.state.summary ?? null;
  const threadWorktreePath = serverThread?.worktreePath ?? draftThread?.worktreePath ?? null;
  const worktreePath =
    launchContext?.worktreePath ?? terminalSummary?.worktreePath ?? threadWorktreePath;
  const cwd = useMemo(
    () =>
      launchContext?.cwd ??
      terminalSummary?.cwd ??
      (project
        ? projectScriptCwd({
            project: { cwd: project.cwd },
            worktreePath,
          })
        : null),
    [launchContext?.cwd, project, terminalSummary?.cwd, worktreePath],
  );
  const runtimeEnv = useMemo(
    () =>
      project
        ? projectScriptRuntimeEnv({
            project: { cwd: project.cwd },
            worktreePath,
          })
        : {},
    [project, worktreePath],
  );
  const terminalLabelsById = useMemo(() => {
    const labels = new Map<string, string>();
    for (const terminalId of surface.terminalIds) {
      const summary =
        knownTerminalSessions.find((session) => session.target.terminalId === terminalId)?.state
          .summary ?? null;
      labels.set(terminalId, resolveTerminalSessionLabel(terminalId, summary));
    }
    return labels;
  }, [knownTerminalSessions, surface.terminalIds]);
  const terminalLaunchLocationsById = useMemo(() => {
    const locations = new Map<
      string,
      {
        readonly cwd: string;
        readonly worktreePath: string | null;
        readonly runtimeEnv: Record<string, string>;
      }
    >();
    for (const terminalId of surface.terminalIds) {
      const summary =
        knownTerminalSessions.find((session) => session.target.terminalId === terminalId)?.state
          .summary ?? null;
      const terminalWorktreePath =
        launchContext?.worktreePath ?? summary?.worktreePath ?? threadWorktreePath;
      const terminalCwd =
        launchContext?.cwd ??
        summary?.cwd ??
        (project
          ? projectScriptCwd({
              project: { cwd: project.cwd },
              worktreePath: terminalWorktreePath,
            })
          : null);
      if (!terminalCwd || !project) continue;
      locations.set(terminalId, {
        cwd: terminalCwd,
        worktreePath: terminalWorktreePath,
        runtimeEnv: projectScriptRuntimeEnv({
          project: { cwd: project.cwd },
          worktreePath: terminalWorktreePath,
        }),
      });
    }
    return locations;
  }, [
    knownTerminalSessions,
    launchContext?.cwd,
    launchContext?.worktreePath,
    project,
    surface.terminalIds,
    threadWorktreePath,
  ]);

  if (!project || !cwd) {
    return null;
  }

  return (
    <ThreadTerminalDrawer
      mode="panel"
      threadRef={threadRef}
      threadId={threadRef.threadId}
      cwd={cwd}
      worktreePath={worktreePath}
      runtimeEnv={runtimeEnv}
      height={0}
      terminalIds={surface.terminalIds}
      activeTerminalId={surface.activeTerminalId}
      terminalGroups={[
        {
          id: surface.id,
          terminalIds: surface.terminalIds,
          ...(surface.splitDirection === "vertical" ? { splitDirection: "vertical" as const } : {}),
        },
      ]}
      activeTerminalGroupId={surface.id}
      focusRequestId={focusRequestId}
      onSplitTerminal={onSplitTerminal}
      onSplitTerminalVertical={onSplitTerminalVertical}
      onNewTerminal={onNewTerminal}
      splitShortcutLabel={splitShortcutLabel}
      splitVerticalShortcutLabel={splitVerticalShortcutLabel}
      newShortcutLabel={newShortcutLabel}
      closeShortcutLabel={closeShortcutLabel}
      onActiveTerminalChange={onActiveTerminalChange}
      onCloseTerminal={onCloseTerminal}
      onHeightChange={() => undefined}
      onAddTerminalContext={onAddTerminalContext}
      terminalLabelsById={terminalLabelsById}
      terminalLaunchLocationsById={terminalLaunchLocationsById}
      keybindings={keybindings}
    />
  );
});

function ChatViewContent(props: ChatViewProps) {
  const {
    environmentId,
    threadId,
    routeKind,
    onDiffPanelOpen,
    reserveTitleBarControlInset = true,
  } = props;
  const draftId = routeKind === "draft" ? props.draftId : null;
  const routeThreadRef = useMemo(
    () => scopeThreadRef(environmentId, threadId),
    [environmentId, threadId],
  );
  const routeThreadKey = useMemo(() => scopedThreadKey(routeThreadRef), [routeThreadRef]);
  const composerDraftTarget: ScopedThreadRef | DraftId =
    routeKind === "server" ? routeThreadRef : props.draftId;
  const serverThread = useStore(
    useMemo(
      () => createThreadSelectorByRef(routeKind === "server" ? routeThreadRef : null),
      [routeKind, routeThreadRef],
    ),
  );
  const setStoreThreadError = useStore((store) => store.setError);
  const markThreadVisited = useUiStateStore((store) => store.markThreadVisited);
  const activeThreadLastVisitedAt = useUiStateStore((store) =>
    routeKind === "server" ? store.threadLastVisitedAtById[routeThreadKey] : undefined,
  );
  const settings = useSettings();
  const setStickyComposerModelSelection = useComposerDraftStore(
    (store) => store.setStickyModelSelection,
  );
  const timestampFormat = settings.timestampFormat;
  const autoOpenPlanSidebar = settings.autoOpenPlanSidebar;
  const navigate = useNavigate();
  const rawSearch = useSearch({
    strict: false,
    select: (params) => parseDiffRouteSearch(params),
  });
  const { resolvedTheme } = useTheme();
  // Granular store selectors — avoid subscribing to prompt changes.
  const composerRuntimeMode = useComposerDraftStore(
    (store) => store.getComposerDraft(composerDraftTarget)?.runtimeMode ?? null,
  );
  const composerInteractionMode = useComposerDraftStore(
    (store) => store.getComposerDraft(composerDraftTarget)?.interactionMode ?? null,
  );
  const composerActiveProvider = useComposerDraftStore(
    (store) => store.getComposerDraft(composerDraftTarget)?.activeProvider ?? null,
  );
  const setComposerDraftPrompt = useComposerDraftStore((store) => store.setPrompt);
  const addComposerDraftImages = useComposerDraftStore((store) => store.addImages);
  const setComposerDraftTerminalContexts = useComposerDraftStore(
    (store) => store.setTerminalContexts,
  );
  const setComposerDraftElementContexts = useComposerDraftStore(
    (store) => store.setElementContexts,
  );
  const setComposerDraftPreviewAnnotations = useComposerDraftStore(
    (store) => store.setPreviewAnnotations,
  );
  const setComposerDraftReviewComments = useComposerDraftStore((store) => store.setReviewComments);
  const setComposerDraftModelSelection = useComposerDraftStore((store) => store.setModelSelection);
  const setComposerDraftRuntimeMode = useComposerDraftStore((store) => store.setRuntimeMode);
  const setComposerDraftInteractionMode = useComposerDraftStore(
    (store) => store.setInteractionMode,
  );
  const clearComposerDraftContent = useComposerDraftStore((store) => store.clearComposerContent);
  const setDraftThreadContext = useComposerDraftStore((store) => store.setDraftThreadContext);
  const getDraftSessionByLogicalProjectKey = useComposerDraftStore(
    (store) => store.getDraftSessionByLogicalProjectKey,
  );
  const getDraftSession = useComposerDraftStore((store) => store.getDraftSession);
  const setLogicalProjectDraftThreadId = useComposerDraftStore(
    (store) => store.setLogicalProjectDraftThreadId,
  );
  const draftThread = useComposerDraftStore((store) =>
    routeKind === "server"
      ? store.getDraftSessionByRef(routeThreadRef)
      : draftId
        ? store.getDraftSession(draftId)
        : null,
  );
  const promptRef = useRef("");
  const composerImagesRef = useRef<ComposerImageAttachment[]>([]);
  const composerTerminalContextsRef = useRef<TerminalContextDraft[]>([]);
  const composerElementContextsRef = useRef<ElementContextDraft[]>([]);
  const localComposerRef = useRef<ChatComposerHandle | null>(null);
  const composerRef = useComposerHandleContext() ?? localComposerRef;
  const messagesWrapperRef = useRef<HTMLDivElement | null>(null);
  const [showScrollToBottom, setShowScrollToBottom] = useState(false);
  const [timelineFindOpen, setTimelineFindOpen] = useState(false);
  const [timelineFindQuery, setTimelineFindQuery] = useState("");
  const [timelineFindPreferredRowId, setTimelineFindPreferredRowId] = useState<string | null>(null);
  const [timelineFindFocusRequest, setTimelineFindFocusRequest] = useState(0);
  const closeTimelineFind = useCallback(() => {
    setTimelineFindOpen(false);
    setTimelineFindPreferredRowId(null);
    composerRef.current?.focusAtEnd();
  }, [composerRef]);
  const timelineFindRequest = useTimelineFindRequestStore((state) => state.request);
  useEffect(() => {
    if (!timelineFindRequest || timelineFindRequest.threadKey !== routeThreadKey) {
      return;
    }
    useTimelineFindRequestStore.getState().clearRequest();
    setTimelineFindQuery(timelineFindRequest.query);
    setTimelineFindPreferredRowId(timelineFindRequest.messageId);
    setTimelineFindOpen(true);
    setTimelineFindFocusRequest((request) => request + 1);
  }, [routeThreadKey, timelineFindRequest]);
  const [expandedImage, setExpandedImage] = useState<ExpandedImagePreview | null>(null);
  const [optimisticUserMessages, setOptimisticUserMessages] = useState<ChatMessage[]>([]);
  /** Quote from a text selection, waiting for its side thread to open. */
  const [messageThreadQuote, setMessageThreadQuote] = useState<MessageThreadPendingQuote | null>(
    null,
  );
  const optimisticUserMessagesRef = useRef(optimisticUserMessages);
  optimisticUserMessagesRef.current = optimisticUserMessages;
  const [localDraftErrorsByDraftId, setLocalDraftErrorsByDraftId] = useState<
    Record<string, string | null>
  >({});
  const [isConnecting, _setIsConnecting] = useState(false);
  const [isRevertingCheckpoint, setIsRevertingCheckpoint] = useState(false);
  const [maximizedRightPanelThreadKey, setMaximizedRightPanelThreadKey] = useState<string | null>(
    null,
  );
  const [respondingRequestIds, setRespondingRequestIds] = useState<ApprovalRequestId[]>([]);
  const [respondingUserInputRequestIds, setRespondingUserInputRequestIds] = useState<
    ApprovalRequestId[]
  >([]);
  // Answers-in-progress live in a persisted store rather than component state:
  // stepping out to another conversation used to wipe both the answers and your
  // place in the question list.
  const pendingUserInputDraftsByRequestId = usePendingUserInputDraftStore(
    (state) => state.byRequestId,
  );
  const setPendingUserInputDraftQuestionIndex = usePendingUserInputDraftStore(
    (state) => state.setQuestionIndex,
  );
  const updatePendingUserInputDraftAnswer = usePendingUserInputDraftStore(
    (state) => state.updateAnswer,
  );
  const clearPendingUserInputDraft = usePendingUserInputDraftStore((state) => state.clear);
  const shouldUsePlanSidebarSheet = useMediaQuery(RIGHT_PANEL_INLINE_LAYOUT_MEDIA_QUERY);
  // When set, the thread-change reset effect will open the sidebar instead of closing it.
  // Used by "Implement in a new thread" to carry the sidebar-open intent across navigation.
  const planSidebarOpenOnNextThreadRef = useRef(false);
  const [terminalFocusRequestId, setTerminalFocusRequestId] = useState(0);
  const [pullRequestDialogState, setPullRequestDialogState] =
    useState<PullRequestDialogState | null>(null);
  const [terminalUiLaunchContext, setTerminalUiLaunchContext] =
    useState<TerminalLaunchContext | null>(null);
  const [attachmentPreviewHandoffByMessageId, setAttachmentPreviewHandoffByMessageId] = useState<
    Record<string, string[]>
  >({});
  const [pendingServerThreadEnvMode, setPendingServerThreadEnvMode] =
    useState<DraftThreadEnvMode | null>(null);
  const [pendingServerThreadBranch, setPendingServerThreadBranch] = useState<string | null>();
  const [lastInvokedScriptByProjectId, setLastInvokedScriptByProjectId] = useLocalStorage(
    LAST_INVOKED_SCRIPT_BY_PROJECT_KEY,
    {},
    LastInvokedScriptByProjectSchema,
  );
  const legendListRef = useRef<LegendListRef | null>(null);
  const messageThreadListRef = useRef<LegendListRef | null>(null);
  const isAtEndRef = useRef(true);
  const attachmentPreviewHandoffByMessageIdRef = useRef<Record<string, string[]>>({});
  const attachmentPreviewPromotionInFlightByMessageIdRef = useRef<Record<string, true>>({});
  const sendInFlightRef = useRef(false);
  const [multiModelSelections] = useMultiModelSelection(draftId);
  const sendToMultipleModels = useMultiModelSend();
  const terminalUiOpenByThreadRef = useRef<Record<string, boolean>>({});

  const terminalUiState = useTerminalUiStateStore((state) =>
    selectThreadTerminalUiState(state.terminalUiStateByThreadKey, routeThreadRef),
  );
  const storeSetTerminalOpen = useTerminalUiStateStore((s) => s.setTerminalOpen);
  const storeSplitTerminal = useTerminalUiStateStore((s) => s.splitTerminal);
  const storeSplitTerminalVertical = useTerminalUiStateStore((s) => s.splitTerminalVertical);
  const storeNewTerminal = useTerminalUiStateStore((s) => s.newTerminal);
  const storeSetActiveTerminal = useTerminalUiStateStore((s) => s.setActiveTerminal);
  const storeCloseTerminal = useTerminalUiStateStore((s) => s.closeTerminal);

  const fallbackDraftProjectRef = draftThread
    ? scopeProjectRef(draftThread.environmentId, draftThread.projectId)
    : null;
  const fallbackDraftProject = useStore(
    useMemo(() => createProjectSelectorByRef(fallbackDraftProjectRef), [fallbackDraftProjectRef]),
  );
  const localDraftError =
    routeKind === "server" && serverThread
      ? null
      : ((draftId ? localDraftErrorsByDraftId[draftId] : null) ?? null);
  const localDraftThread = useMemo(
    () =>
      draftThread
        ? buildLocalDraftThread(
            threadId,
            draftThread,
            fallbackDraftProject?.defaultModelSelection ?? {
              instanceId: ProviderInstanceId.make("codex"),
              model: DEFAULT_MODEL,
            },
            localDraftError,
          )
        : undefined,
    [draftThread, fallbackDraftProject?.defaultModelSelection, localDraftError, threadId],
  );
  const isServerThread = routeKind === "server" && serverThread !== undefined;
  const activeThread = isServerThread ? serverThread : localDraftThread;
  const runtimeMode = composerRuntimeMode ?? activeThread?.runtimeMode ?? DEFAULT_RUNTIME_MODE;
  const interactionMode =
    composerInteractionMode ?? activeThread?.interactionMode ?? DEFAULT_INTERACTION_MODE;
  const isLocalDraftThread = !isServerThread && localDraftThread !== undefined;
  const canCheckoutPullRequestIntoThread = isLocalDraftThread;
  const diffOpen = rawSearch.diff === "1";
  const activeThreadId = activeThread?.id ?? null;
  const runningTerminalIds = useThreadRunningTerminalIds({
    environmentId: activeThread?.environmentId ?? null,
    threadId: activeThreadId,
  });
  const activeThreadKnownSessionsRaw = useKnownTerminalSessions({
    environmentId: activeThread?.environmentId ?? null,
    threadId: activeThreadId,
  });
  const activeThreadKnownSessions = useMemo(() => {
    if (activeThreadId === null) {
      return [];
    }
    return activeThreadKnownSessionsRaw.filter(
      (session) => session.target.threadId === activeThreadId,
    );
  }, [activeThreadId, activeThreadKnownSessionsRaw]);
  const activeServerOrderedTerminalIds = useMemo(
    () => activeThreadKnownSessions.map((session) => session.target.terminalId),
    [activeThreadKnownSessions],
  );
  const activeKnownTerminalIds = useMemo(
    () => [...new Set([...activeServerOrderedTerminalIds, ...terminalUiState.terminalIds])],
    [activeServerOrderedTerminalIds, terminalUiState.terminalIds],
  );
  const activeTerminalLabelsById = useMemo(() => {
    const next = new Map<string, string>();
    for (const session of activeThreadKnownSessions) {
      next.set(
        session.target.terminalId,
        resolveTerminalSessionLabel(session.target.terminalId, session.state.summary),
      );
    }
    return next;
  }, [activeThreadKnownSessions]);
  const reconcileTerminalIds = useTerminalUiStateStore((state) => state.reconcileTerminalIds);
  const activeThreadRef = useMemo(
    () => (activeThread ? scopeThreadRef(activeThread.environmentId, activeThread.id) : null),
    [activeThread],
  );
  const activeThreadKey = activeThreadRef ? scopedThreadKey(activeThreadRef) : null;
  const sideChats = useStore(
    useShallow((state) => selectSideChatsOfThread(state, activeThreadRef)),
  );
  const activeQueuedTurns = useQueuedTurnStore((state) =>
    selectQueuedTurns(state.byThreadKey, activeThreadKey),
  );
  const activeRightPanelKind = useRightPanelStore((store) =>
    selectActiveRightPanelKindWithUrl(store.byThreadKey, activeThreadRef, diffOpen),
  );
  const rightPanelState = useRightPanelStore((store) =>
    selectThreadRightPanelState(store.byThreadKey, activeThreadRef),
  );
  const activeRightPanelSurface = useRightPanelStore((store) =>
    selectActiveRightPanelSurface(store.byThreadKey, activeThreadRef),
  );
  const activeFileSurface =
    activeRightPanelSurface?.kind === "file" ? activeRightPanelSurface : null;
  const openMessageThreadAnchorId =
    activeRightPanelSurface?.kind === "messageThread"
      ? (activeRightPanelSurface.anchorMessageId as MessageId)
      : null;
  const activePreviewState = usePreviewStateStore((state) =>
    selectThreadPreviewState(state.byThreadKey, activeThreadRef),
  );
  const panelTerminalIds = useMemo(
    () =>
      new Set(
        rightPanelState.surfaces.flatMap((surface) =>
          surface.kind === "terminal" ? surface.terminalIds : [],
        ),
      ),
    [rightPanelState.surfaces],
  );
  const drawerServerOrderedTerminalIds = useMemo(
    () => activeServerOrderedTerminalIds.filter((terminalId) => !panelTerminalIds.has(terminalId)),
    [activeServerOrderedTerminalIds, panelTerminalIds],
  );
  useEffect(() => {
    if (!activeThreadRef) {
      return;
    }
    if (terminalIdListsEqual(drawerServerOrderedTerminalIds, terminalUiState.terminalIds)) {
      return;
    }
    if (
      serverTerminalIdsStrictSubsetOfClient(
        drawerServerOrderedTerminalIds,
        terminalUiState.terminalIds,
      )
    ) {
      return;
    }
    reconcileTerminalIds(activeThreadRef, drawerServerOrderedTerminalIds);
  }, [
    activeThreadRef,
    drawerServerOrderedTerminalIds,
    reconcileTerminalIds,
    terminalUiState.terminalIds,
  ]);
  const planSidebarOpen = activeRightPanelKind === "plan";
  const previewPanelOpen = activeRightPanelKind === "preview" && isPreviewSupportedInRuntime();
  const rightPanelOpen = rightPanelState.isOpen;
  const rightPanelMaximized =
    rightPanelOpen && !shouldUsePlanSidebarSheet && maximizedRightPanelThreadKey === routeThreadKey;
  const inlineRightPanelOwnsTitleBar = rightPanelOpen && !shouldUsePlanSidebarSheet;

  useEffect(() => {
    if (!activeThreadRef) return;
    useRightPanelStore
      .getState()
      .reconcileBrowserSurfaces(activeThreadRef, Object.keys(activePreviewState.sessions));
  }, [activePreviewState.sessions, activeThreadRef]);

  useEffect(() => {
    if (!activeThreadRef || !diffOpen) return;
    useRightPanelStore.getState().open(activeThreadRef, "diff");
  }, [activeThreadRef, diffOpen]);
  const activeLatestTurn = activeThread?.latestTurn ?? null;
  const threadPlanCatalog = useThreadPlanCatalog(
    useMemo(() => {
      const threadIds: ThreadId[] = [];
      if (activeThread?.id) {
        threadIds.push(activeThread.id);
      }
      const sourceThreadId = activeLatestTurn?.sourceProposedPlan?.threadId;
      if (sourceThreadId && sourceThreadId !== activeThread?.id) {
        threadIds.push(sourceThreadId);
      }
      return threadIds;
    }, [activeLatestTurn?.sourceProposedPlan?.threadId, activeThread?.id]),
  );
  const latestTurnSettled = isLatestTurnSettled(activeLatestTurn, activeThread?.session ?? null);
  const activeProjectRef = activeThread
    ? scopeProjectRef(activeThread.environmentId, activeThread.projectId)
    : null;
  const activeProject = useStore(
    useMemo(() => createProjectSelectorByRef(activeProjectRef), [activeProjectRef]),
  );
  const activeProjectKey = activeProject
    ? `${activeProject.environmentId}:${activeProject.cwd}`
    : null;
  const [pendingFileSurfaceIdsByProject, setPendingFileSurfaceIdsByProject] = useState<
    ReadonlyMap<string, ReadonlySet<string>>
  >(() => new Map());
  const pendingFileSurfaceIds = activeProjectKey
    ? (pendingFileSurfaceIdsByProject.get(activeProjectKey) ?? EMPTY_PENDING_FILE_SURFACE_IDS)
    : EMPTY_PENDING_FILE_SURFACE_IDS;
  const handleFilePendingChange = useCallback(
    (relativePath: string, pending: boolean) => {
      if (!activeProjectKey) return;
      setPendingFileSurfaceIdsByProject((currentByProject) => {
        const current = currentByProject.get(activeProjectKey) ?? EMPTY_PENDING_FILE_SURFACE_IDS;
        const surfaceId = `file:${relativePath}`;
        if (current.has(surfaceId) === pending) return currentByProject;

        const next = new Set(current);
        if (pending) {
          next.add(surfaceId);
        } else {
          next.delete(surfaceId);
        }

        const nextByProject = new Map(currentByProject);
        if (next.size === 0) {
          nextByProject.delete(activeProjectKey);
        } else {
          nextByProject.set(activeProjectKey, next);
        }
        return nextByProject;
      });
    },
    [activeProjectKey],
  );
  const activeEnvironmentBootstrapComplete = useStore((state) =>
    activeThread
      ? selectEnvironmentState(state, activeThread.environmentId).bootstrapComplete
      : false,
  );
  const configuredPreviewUrls = useMemo(
    () => getConfiguredPreviewUrls(activeProject?.scripts),
    [activeProject?.scripts],
  );

  useEffect(() => {
    if (!activeThreadRef || !activeEnvironmentBootstrapComplete) return;
    useRightPanelStore
      .getState()
      .reconcileFileSurfaces(activeThreadRef, activeProject !== undefined);
  }, [activeEnvironmentBootstrapComplete, activeProject, activeThreadRef]);

  useEffect(() => {
    if (routeKind !== "server") {
      return;
    }
    return retainThreadDetailSubscription(environmentId, threadId);
  }, [environmentId, routeKind, threadId]);

  // Compute the list of environments this logical project spans, used to
  // drive the environment picker in BranchToolbar.
  const allProjects = useStore(useShallow(selectProjectsAcrossEnvironments));
  const orchestratorProjectId = useOrchestratorProjectId();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const savedEnvironmentRegistry = useSavedEnvironmentRegistryStore((s) => s.byId);
  const savedEnvironmentRuntimeById = useSavedEnvironmentRuntimeStore((s) => s.byId);
  const activeSavedEnvironmentRecord =
    activeThread && activeThread.environmentId !== primaryEnvironmentId
      ? (savedEnvironmentRegistry[activeThread.environmentId] ?? null)
      : null;
  const activeSavedEnvironmentRuntime = activeSavedEnvironmentRecord
    ? (savedEnvironmentRuntimeById[activeSavedEnvironmentRecord.environmentId] ?? null)
    : null;
  const activeSavedEnvironmentConnectionState = activeSavedEnvironmentRecord
    ? (activeSavedEnvironmentRuntime?.connectionState ?? "disconnected")
    : "connected";
  const activeEnvironmentUnavailable =
    activeSavedEnvironmentRecord !== null && activeSavedEnvironmentConnectionState !== "connected";
  const activeSavedEnvironmentId = activeSavedEnvironmentRecord?.environmentId ?? null;
  const activeEnvironmentUnavailableLabel = activeSavedEnvironmentRecord
    ? resolveEnvironmentOptionLabel({
        isPrimary: false,
        environmentId: activeSavedEnvironmentRecord.environmentId,
        runtimeLabel: activeSavedEnvironmentRuntime?.descriptor?.label ?? null,
        savedLabel: activeSavedEnvironmentRecord.label,
      })
    : null;
  const activeEnvironmentUnavailableState = useMemo<EnvironmentUnavailableState | null>(() => {
    if (
      !activeEnvironmentUnavailable ||
      !activeEnvironmentUnavailableLabel ||
      !activeSavedEnvironmentId
    ) {
      return null;
    }

    return {
      environmentId: activeSavedEnvironmentId,
      label: activeEnvironmentUnavailableLabel,
      connectionState:
        activeSavedEnvironmentConnectionState === "connecting" ||
        activeSavedEnvironmentConnectionState === "error"
          ? activeSavedEnvironmentConnectionState
          : "disconnected",
    };
  }, [
    activeEnvironmentUnavailable,
    activeEnvironmentUnavailableLabel,
    activeSavedEnvironmentConnectionState,
    activeSavedEnvironmentId,
  ]);
  const [reconnectingEnvironmentId, setReconnectingEnvironmentId] = useState<EnvironmentId | null>(
    null,
  );
  const handleReconnectActiveEnvironment = useCallback(
    async (environmentId: EnvironmentId, label: string) => {
      setReconnectingEnvironmentId(environmentId);
      try {
        await reconnectSavedEnvironment(environmentId);
        toastManager.add({
          type: "success",
          title: "Environment reconnected",
          description: `${label} is ready.`,
        });
      } catch (error) {
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: "Could not reconnect environment",
            description: error instanceof Error ? error.message : "Failed to reconnect.",
          }),
        );
      } finally {
        setReconnectingEnvironmentId(null);
      }
    },
    [],
  );
  const projectGroupingSettings = useSettings(selectProjectGroupingSettings);
  const logicalProjectEnvironments = useMemo(() => {
    if (!activeProject) return [];
    const logicalKey = deriveLogicalProjectKeyFromSettings(activeProject, projectGroupingSettings);
    const memberProjects = allProjects.filter(
      (p) => deriveLogicalProjectKeyFromSettings(p, projectGroupingSettings) === logicalKey,
    );
    const seen = new Set<string>();
    const envs: Array<{
      environmentId: EnvironmentId;
      projectId: ProjectId;
      label: string;
      isPrimary: boolean;
    }> = [];
    for (const p of memberProjects) {
      if (seen.has(p.environmentId)) continue;
      seen.add(p.environmentId);
      const isPrimary = p.environmentId === primaryEnvironmentId;
      const savedRecord = savedEnvironmentRegistry[p.environmentId];
      const runtimeState = savedEnvironmentRuntimeById[p.environmentId];
      const label = resolveEnvironmentOptionLabel({
        isPrimary,
        environmentId: p.environmentId,
        runtimeLabel: runtimeState?.descriptor?.label ?? null,
        savedLabel: savedRecord?.label ?? null,
      });
      envs.push({
        environmentId: p.environmentId,
        projectId: p.id,
        label,
        isPrimary,
      });
    }
    // Sort: primary first, then alphabetical
    envs.sort((a, b) => {
      if (a.isPrimary !== b.isPrimary) return a.isPrimary ? -1 : 1;
      return a.label.localeCompare(b.label);
    });
    return envs;
  }, [
    activeProject,
    allProjects,
    projectGroupingSettings,
    primaryEnvironmentId,
    savedEnvironmentRegistry,
    savedEnvironmentRuntimeById,
  ]);
  const hasMultipleEnvironments = logicalProjectEnvironments.length > 1;

  const openPullRequestDialog = useCallback(
    (reference?: string) => {
      if (!canCheckoutPullRequestIntoThread) {
        return;
      }
      setPullRequestDialogState({
        initialReference: reference ?? null,
        key: Date.now(),
      });
    },
    [canCheckoutPullRequestIntoThread],
  );

  const closePullRequestDialog = useCallback(() => {
    setPullRequestDialogState(null);
  }, []);

  const openOrReuseProjectDraftThread = useCallback(
    async (input: { branch: string; worktreePath: string | null; envMode: DraftThreadEnvMode }) => {
      if (!activeProject) {
        throw new Error("No active project is available for this pull request.");
      }
      const activeProjectRef = scopeProjectRef(activeProject.environmentId, activeProject.id);
      const logicalProjectKey = deriveLogicalProjectKeyFromSettings(
        activeProject,
        projectGroupingSettings,
      );
      const storedDraftSession = getDraftSessionByLogicalProjectKey(logicalProjectKey);
      if (storedDraftSession) {
        setDraftThreadContext(storedDraftSession.draftId, input);
        setLogicalProjectDraftThreadId(
          logicalProjectKey,
          activeProjectRef,
          storedDraftSession.draftId,
          {
            threadId: storedDraftSession.threadId,
            ...input,
          },
        );
        if (routeKind !== "draft" || draftId !== storedDraftSession.draftId) {
          await navigate({
            to: "/draft/$draftId",
            params: buildDraftThreadRouteParams(storedDraftSession.draftId),
          });
        }
        return storedDraftSession.threadId;
      }

      const activeDraftSession = routeKind === "draft" && draftId ? getDraftSession(draftId) : null;
      if (
        !isServerThread &&
        activeDraftSession?.logicalProjectKey === logicalProjectKey &&
        draftId
      ) {
        setDraftThreadContext(draftId, input);
        setLogicalProjectDraftThreadId(logicalProjectKey, activeProjectRef, draftId, {
          threadId: activeDraftSession.threadId,
          createdAt: activeDraftSession.createdAt,
          runtimeMode: activeDraftSession.runtimeMode,
          interactionMode: activeDraftSession.interactionMode,
          ...input,
        });
        return activeDraftSession.threadId;
      }

      const nextDraftId = newDraftId();
      const nextThreadId = newThreadId();
      setLogicalProjectDraftThreadId(logicalProjectKey, activeProjectRef, nextDraftId, {
        threadId: nextThreadId,
        createdAt: new Date().toISOString(),
        runtimeMode: DEFAULT_RUNTIME_MODE,
        interactionMode: DEFAULT_INTERACTION_MODE,
        ...input,
      });
      await navigate({
        to: "/draft/$draftId",
        params: buildDraftThreadRouteParams(nextDraftId),
      });
      return nextThreadId;
    },
    [
      activeProject,
      draftId,
      getDraftSession,
      getDraftSessionByLogicalProjectKey,
      isServerThread,
      navigate,
      projectGroupingSettings,
      routeKind,
      setDraftThreadContext,
      setLogicalProjectDraftThreadId,
    ],
  );

  const handlePreparedPullRequestThread = useCallback(
    async (input: { branch: string; worktreePath: string | null }) => {
      await openOrReuseProjectDraftThread({
        branch: input.branch,
        worktreePath: input.worktreePath,
        envMode: input.worktreePath ? "worktree" : "local",
      });
    },
    [openOrReuseProjectDraftThread],
  );

  useEffect(() => {
    if (!serverThread?.id) return;
    if (!latestTurnSettled) return;
    if (!activeLatestTurn?.completedAt) return;
    const turnCompletedAt = Date.parse(activeLatestTurn.completedAt);
    if (Number.isNaN(turnCompletedAt)) return;
    const lastVisitedAt = activeThreadLastVisitedAt ? Date.parse(activeThreadLastVisitedAt) : NaN;
    if (!Number.isNaN(lastVisitedAt) && lastVisitedAt >= turnCompletedAt) return;

    markThreadVisited(
      scopedThreadKey(scopeThreadRef(serverThread.environmentId, serverThread.id)),
      activeLatestTurn.completedAt,
    );
  }, [
    activeLatestTurn?.completedAt,
    activeThreadLastVisitedAt,
    latestTurnSettled,
    markThreadVisited,
    serverThread?.environmentId,
    serverThread?.id,
  ]);

  const selectedProviderByThreadId = composerActiveProvider ?? null;
  const threadProvider =
    activeThread?.modelSelection.instanceId ??
    activeProject?.defaultModelSelection?.instanceId ??
    null;
  const phase = derivePhase(activeThread?.session ?? null);
  const lockedProvider =
    phase === "running" || phase === "connecting"
      ? deriveLockedProvider({
          thread: activeThread,
          selectedProvider: selectedProviderByThreadId,
          threadProvider,
        })
      : null;
  const primaryServerConfig = useServerConfig();
  const activeEnvRuntimeState = useSavedEnvironmentRuntimeStore((s) =>
    activeThread?.environmentId ? s.byId[activeThread.environmentId] : null,
  );
  // Use the server config for the thread's environment.  For the primary
  // environment fall back to the global atom; for remote environments use
  // the runtime state stored by the environment manager.
  const serverConfig =
    primaryEnvironmentId && activeThread?.environmentId === primaryEnvironmentId
      ? primaryServerConfig
      : (activeEnvRuntimeState?.serverConfig ?? primaryServerConfig);
  const versionMismatch = resolveServerConfigVersionMismatch(serverConfig);
  const versionMismatchDismissKey =
    versionMismatch && activeThread
      ? buildVersionMismatchDismissalKey(activeThread.environmentId, versionMismatch)
      : null;
  const [dismissedVersionMismatchKey, setDismissedVersionMismatchKey] = useState<string | null>(
    null,
  );
  const versionMismatchDismissed =
    versionMismatchDismissKey === dismissedVersionMismatchKey ||
    isVersionMismatchDismissed(versionMismatchDismissKey);
  const showVersionMismatchBanner =
    versionMismatch !== null && versionMismatchDismissKey !== null && !versionMismatchDismissed;
  const hasMultipleRegisteredEnvironments = Object.keys(savedEnvironmentRegistry).length > 0;
  const versionMismatchServerLabel = useMemo(() => {
    if (!hasMultipleRegisteredEnvironments || !activeThread) {
      return "server";
    }

    const isPrimary = activeThread.environmentId === primaryEnvironmentId;
    const savedRecord = savedEnvironmentRegistry[activeThread.environmentId];
    const runtimeState = savedEnvironmentRuntimeById[activeThread.environmentId];
    return `${resolveEnvironmentOptionLabel({
      isPrimary,
      environmentId: activeThread.environmentId,
      runtimeLabel: runtimeState?.descriptor?.label ?? serverConfig?.environment.label ?? null,
      savedLabel: savedRecord?.label ?? null,
    })} server`;
  }, [
    activeThread,
    hasMultipleRegisteredEnvironments,
    primaryEnvironmentId,
    savedEnvironmentRegistry,
    savedEnvironmentRuntimeById,
    serverConfig?.environment.label,
  ]);
  const composerBannerItems = useMemo<ComposerBannerStackItem[]>(() => {
    const items: ComposerBannerStackItem[] = [];
    if (activeEnvironmentUnavailableState) {
      items.push({
        id: `environment-unavailable:${activeEnvironmentUnavailableState.environmentId}`,
        variant:
          activeEnvironmentUnavailableState.connectionState === "error" ? "error" : "warning",
        icon: <WifiOffIcon />,
        title: (
          <>
            {activeEnvironmentUnavailableState.label} is{" "}
            {activeEnvironmentUnavailableState.connectionState === "connecting"
              ? "connecting"
              : "disconnected"}
          </>
        ),
        description: "Reconnect this environment before sending messages or running actions.",
        actions: (
          <>
            <Button
              size="xs"
              disabled={
                activeEnvironmentUnavailableState.connectionState === "connecting" ||
                reconnectingEnvironmentId === activeEnvironmentUnavailableState.environmentId
              }
              onClick={() =>
                void handleReconnectActiveEnvironment(
                  activeEnvironmentUnavailableState.environmentId,
                  activeEnvironmentUnavailableState.label,
                )
              }
            >
              {activeEnvironmentUnavailableState.connectionState === "connecting" ||
              reconnectingEnvironmentId === activeEnvironmentUnavailableState.environmentId
                ? "Reconnecting..."
                : "Reconnect"}
            </Button>
            <Button
              size="xs"
              variant="outline"
              onClick={() => void navigate({ to: "/settings/connections" })}
            >
              Connections
            </Button>
          </>
        ),
      });
    }
    if (showVersionMismatchBanner && versionMismatch && versionMismatchDismissKey) {
      items.push({
        id: `version-mismatch:${versionMismatchDismissKey}`,
        variant: "warning",
        icon: <TriangleAlertIcon />,
        title: "Client and server versions differ",
        description: (
          <>
            Client {versionMismatch.clientVersion} is connected to {versionMismatchServerLabel}{" "}
            {versionMismatch.serverVersion}. Sync them if RPC calls or reconnects fail.
          </>
        ),
        dismissLabel: "Dismiss version mismatch warning",
        onDismiss: () => {
          dismissVersionMismatch(versionMismatchDismissKey);
          setDismissedVersionMismatchKey(versionMismatchDismissKey);
        },
      });
    }
    return items;
  }, [
    activeEnvironmentUnavailableState,
    handleReconnectActiveEnvironment,
    navigate,
    reconnectingEnvironmentId,
    showVersionMismatchBanner,
    versionMismatch,
    versionMismatchDismissKey,
    versionMismatchServerLabel,
  ]);
  const providerStatuses = serverConfig?.providers ?? EMPTY_PROVIDERS;
  // Same instance-aware projection the composer's model picker runs on. Derived
  // here too because the "Start custom…" dialog carries its own picker, and the
  // composer's copy lives behind a ref that cannot be read during render.
  const providerInstanceEntries = useMemo<ReadonlyArray<ProviderInstanceEntry>>(
    () => sortProviderInstanceEntries(deriveProviderInstanceEntries(providerStatuses)),
    [providerStatuses],
  );
  const modelOptionsByInstance = useMemo<
    ReadonlyMap<ProviderInstanceId, ReadonlyArray<AppModelOption>>
  >(() => {
    const out = new Map<ProviderInstanceId, ReadonlyArray<AppModelOption>>();
    for (const entry of providerInstanceEntries) {
      out.set(entry.instanceId, getAppModelOptionsForInstance(settings, entry));
    }
    return out;
  }, [providerInstanceEntries, settings]);
  const unlockedSelectedProvider = resolveSelectableProvider(
    providerStatuses,
    selectedProviderByThreadId ?? threadProvider ?? ProviderDriverKind.make("codex"),
  );
  const selectedProvider: ProviderDriverKind = lockedProvider ?? unlockedSelectedProvider;
  // Queued turns are drained by `QueuedTurnDrainer`, mounted once for the whole
  // app. It has to run for every conversation, not just the one on screen — a
  // message queued here must still go out after the user switches away.
  /**
   * Promote a queued message to a steer: dispatch it right now instead of
   * waiting for the current turn to end. Enter queues by default while the
   * agent runs, so this is the escape hatch when the intent was to steer.
   * The command is already built, so this is the same dispatch the drain
   * effect would eventually do — just not gated on the run finishing.
   */
  const sendQueuedTurnNow = useCallback(
    (id: string) => {
      if (!activeThreadRef) return;
      const threadRef = activeThreadRef;
      const turn = useQueuedTurnStore
        .getState()
        .byThreadKey[scopedThreadKey(threadRef)]?.find((entry) => entry.id === id);
      if (!turn || turn.status === "sending") return;
      const api = readEnvironmentApi(threadRef.environmentId);
      if (!api) return;
      useQueuedTurnStore.getState().markSending(threadRef, id);
      void api.orchestration.dispatchCommand(queuedTurnCommandForDispatch(turn, new Date())).then(
        () => useQueuedTurnStore.getState().remove(threadRef, id),
        (error: unknown) =>
          useQueuedTurnStore
            .getState()
            .markFailed(
              threadRef,
              id,
              error instanceof Error ? error.message : "Failed to send queued message.",
            ),
      );
    },
    [activeThreadRef],
  );
  const threadActivities = activeThread?.activities ?? EMPTY_ACTIVITIES;
  const deriveWorkLogEntries = useMemo(createWorkLogSelector, []);
  const workLogEntries = useMemo(
    () => deriveWorkLogEntries(threadActivities),
    [deriveWorkLogEntries, threadActivities],
  );
  const backgroundSessionStatus = activeThread?.session?.orchestrationStatus ?? null;
  const latestUserMessageAt =
    activeThread?.messages.findLast(
      // The server's own `/compact` is not the user dealing with anything.
      (message) => message.role === "user" && !isIdleCompactionMessageId(message.id),
    )?.createdAt ?? null;
  const backgroundWork = useMemo(
    () =>
      deriveBackgroundWork({
        activities: threadActivities,
        sessionStatus: backgroundSessionStatus,
        latestUserMessageAt,
        now: Date.now(),
      }),
    [backgroundSessionStatus, latestUserMessageAt, threadActivities],
  );
  const activeThreadIdForSubagents = activeThread?.id ?? null;
  const subagentsAreControllable = providerControlsSubagents(activeThread?.session?.provider);
  const onStopSubagent = useCallback(
    async (taskId: string) => {
      const api = readEnvironmentApi(environmentId);
      if (!api || !activeThreadIdForSubagents) {
        throw new Error("Not connected");
      }
      await api.orchestration.stopSubagent({ threadId: activeThreadIdForSubagents, taskId });
    },
    [activeThreadIdForSubagents, environmentId],
  );
  const onLoadSubagentTranscript = useCallback(
    async (taskId: string) => {
      if (!activeThreadIdForSubagents) throw new Error("Not connected");
      return subagentTranscriptLoader(environmentId, activeThreadIdForSubagents, taskId)();
    },
    [activeThreadIdForSubagents, environmentId],
  );
  const pendingFollowups = useMemo(
    () => derivePendingFollowups(threadActivities),
    [threadActivities],
  );
  // Follow-ups raised in the orchestrator must land somewhere they can actually
  // be worked. Spinning one off into the active project would put it back in
  // the orchestrator project — a second meta conversation that is told not to
  // touch code — so the deck asks which real project to start it in instead.
  const isOrchestratorThread =
    orchestratorProjectId !== null && activeProject?.id === orchestratorProjectId;
  const followupProjectChoices = useMemo(
    () =>
      !isOrchestratorThread || !activeThread
        ? EMPTY_FOLLOWUP_PROJECT_CHOICES
        : allProjects
            .filter(
              (project) =>
                project.environmentId === activeThread.environmentId &&
                project.id !== orchestratorProjectId,
            )
            .map((project) => ({ id: project.id, name: project.name }))
            .toSorted((left, right) => left.name.localeCompare(right.name)),
    [activeThread, allProjects, isOrchestratorThread, orchestratorProjectId],
  );
  const [followupBusyId, setFollowupBusyId] = useState<string | null>(null);
  // The follow-up the "Start custom…" dialog is open for, held separately from
  // the deck's own paging so the dialog keeps showing the task you opened it on.
  const [customStartFollowup, setCustomStartFollowup] = useState<FollowupState | null>(null);
  // The composer's provider/model at the moment the dialog was opened. Captured
  // into state rather than read live, so the picker inside the dialog does not
  // snap back every time a websocket update re-renders the composer.
  const [customStartDefaultSelection, setCustomStartDefaultSelection] = useState<{
    instanceId: ProviderInstanceId;
    model: string;
  } | null>(null);
  const pendingApprovals = useMemo(
    () => derivePendingApprovals(threadActivities),
    [threadActivities],
  );
  const queuedInputs = useMemo(() => derivePendingUserInputs(threadActivities), [threadActivities]);
  const [pickedRequest, setPickedRequest] = useState<ApprovalRequestId | null>(null);
  const pendingUserInputs = useMemo(() => {
    const picked = queuedInputs.find((item) => item.requestId === pickedRequest);
    return picked ? [picked, ...queuedInputs.filter((item) => item !== picked)] : queuedInputs;
  }, [queuedInputs, pickedRequest]);
  const activePendingUserInput = pendingUserInputs[0] ?? null;
  const activePendingDraft = selectPendingUserInputDraft(
    pendingUserInputDraftsByRequestId,
    activePendingUserInput?.requestId ?? null,
  );
  const activePendingDraftAnswers = activePendingUserInput
    ? activePendingDraft.answers
    : EMPTY_PENDING_USER_INPUT_ANSWERS;
  // With no place recorded yet, open on the first question still missing an
  // answer — so a restored draft picks up where it was left rather than
  // replaying questions that are already done.
  const activePendingQuestionIndex = !activePendingUserInput
    ? 0
    : (activePendingDraft.questionIndex ??
      findFirstUnansweredPendingUserInputQuestionIndex(
        activePendingUserInput.questions,
        activePendingDraftAnswers,
      ));
  const activePendingProgress = useMemo(
    () =>
      activePendingUserInput
        ? derivePendingUserInputProgress(
            activePendingUserInput.questions,
            activePendingDraftAnswers,
            activePendingQuestionIndex,
          )
        : null,
    [activePendingDraftAnswers, activePendingQuestionIndex, activePendingUserInput],
  );
  const activePendingResolvedAnswers = useMemo(
    () =>
      activePendingUserInput
        ? buildPendingUserInputAnswers(activePendingUserInput.questions, activePendingDraftAnswers)
        : null,
    [activePendingDraftAnswers, activePendingUserInput],
  );
  const activePendingIsResponding = activePendingUserInput
    ? respondingUserInputRequestIds.includes(activePendingUserInput.requestId)
    : false;
  const activeProposedPlan = useMemo(() => {
    if (!latestTurnSettled) {
      return null;
    }
    return findLatestProposedPlan(
      activeThread?.proposedPlans ?? [],
      activeLatestTurn?.turnId ?? null,
    );
  }, [activeLatestTurn?.turnId, activeThread?.proposedPlans, latestTurnSettled]);
  const sidebarProposedPlan = useMemo(
    () =>
      findSidebarProposedPlan({
        threads: threadPlanCatalog,
        latestTurn: activeLatestTurn,
        latestTurnSettled,
        threadId: activeThread?.id ?? null,
      }),
    [activeLatestTurn, activeThread?.id, latestTurnSettled, threadPlanCatalog],
  );
  const activePlan = useMemo(
    () => deriveActivePlanState(threadActivities, activeLatestTurn?.turnId ?? undefined),
    [activeLatestTurn?.turnId, threadActivities],
  );
  const planSidebarLabel = sidebarProposedPlan || interactionMode === "plan" ? "Plan" : "Tasks";
  const showPlanFollowUpPrompt =
    pendingUserInputs.length === 0 &&
    interactionMode === "plan" &&
    latestTurnSettled &&
    hasActionableProposedPlan(activeProposedPlan);
  const activePendingApproval = pendingApprovals[0] ?? null;
  const {
    beginLocalDispatch,
    resetLocalDispatch,
    localDispatchStartedAt,
    isPreparingWorktree,
    isSendBusy,
  } = useLocalDispatchState({
    activeThread,
    activeLatestTurn,
    phase,
    activePendingApproval: activePendingApproval?.requestId ?? null,
    activePendingUserInput: activePendingUserInput?.requestId ?? null,
    threadError: activeThread?.error,
  });
  const isWorking = phase === "running" || isSendBusy || isConnecting || isRevertingCheckpoint;
  const activeWorkStartedAt = deriveActiveWorkStartedAt(
    activeLatestTurn,
    activeThread?.session ?? null,
    localDispatchStartedAt,
  );
  useEffect(() => {
    attachmentPreviewHandoffByMessageIdRef.current = attachmentPreviewHandoffByMessageId;
  }, [attachmentPreviewHandoffByMessageId]);
  const clearAttachmentPreviewHandoff = useCallback(
    (messageId: MessageId, previewUrls?: ReadonlyArray<string>) => {
      delete attachmentPreviewPromotionInFlightByMessageIdRef.current[messageId];
      const currentPreviewUrls =
        previewUrls ?? attachmentPreviewHandoffByMessageIdRef.current[messageId] ?? [];
      setAttachmentPreviewHandoffByMessageId((existing) => {
        if (!(messageId in existing)) {
          return existing;
        }
        const next = { ...existing };
        delete next[messageId];
        attachmentPreviewHandoffByMessageIdRef.current = next;
        return next;
      });
      for (const previewUrl of currentPreviewUrls) {
        revokeBlobPreviewUrl(previewUrl);
      }
    },
    [],
  );
  const clearAttachmentPreviewHandoffs = useCallback(() => {
    attachmentPreviewPromotionInFlightByMessageIdRef.current = {};
    for (const previewUrls of Object.values(attachmentPreviewHandoffByMessageIdRef.current)) {
      for (const previewUrl of previewUrls) {
        revokeBlobPreviewUrl(previewUrl);
      }
    }
    attachmentPreviewHandoffByMessageIdRef.current = {};
    setAttachmentPreviewHandoffByMessageId({});
  }, []);
  useEffect(() => {
    return () => {
      clearAttachmentPreviewHandoffs();
      for (const message of optimisticUserMessagesRef.current) {
        revokeUserMessagePreviewUrls(message);
      }
    };
  }, [clearAttachmentPreviewHandoffs]);
  const handoffAttachmentPreviews = useCallback((messageId: MessageId, previewUrls: string[]) => {
    if (previewUrls.length === 0) return;

    const previousPreviewUrls = attachmentPreviewHandoffByMessageIdRef.current[messageId] ?? [];
    const nextPreviewUrlSet = new Set(previewUrls);
    for (const previewUrl of previousPreviewUrls) {
      if (!nextPreviewUrlSet.has(previewUrl)) {
        revokeBlobPreviewUrl(previewUrl);
      }
    }
    setAttachmentPreviewHandoffByMessageId((existing) => {
      const next = {
        ...existing,
        [messageId]: previewUrls,
      };
      attachmentPreviewHandoffByMessageIdRef.current = next;
      return next;
    });
  }, []);
  const serverMessages = activeThread?.messages;
  const [attachmentAssetUrlById, setAttachmentAssetUrlById] = useState<Record<string, string>>({});
  useEffect(() => {
    if (!serverMessages) return;
    const attachmentIds = [
      ...new Set(
        serverMessages.flatMap(
          (message) =>
            message.attachments?.flatMap((attachment) =>
              attachment.type === "image" && !attachment.previewUrl ? [attachment.id] : [],
            ) ?? [],
        ),
      ),
    ].filter((attachmentId) => !attachmentAssetUrlById[attachmentId]);
    if (attachmentIds.length === 0) return;

    let cancelled = false;
    void Promise.all(
      attachmentIds.map(async (attachmentId) => {
        const asset = await resolveAssetUrl(environmentId, {
          _tag: "attachment",
          attachmentId,
        });
        return [attachmentId, asset.url] as const;
      }),
    )
      .then((entries) => {
        if (!cancelled) {
          setAttachmentAssetUrlById((current) => ({ ...current, ...Object.fromEntries(entries) }));
        }
      })
      .catch(() => undefined);

    return () => {
      cancelled = true;
    };
  }, [attachmentAssetUrlById, environmentId, serverMessages]);
  const serverMessagesWithAssetUrls = useMemo(() => {
    if (!serverMessages || Object.keys(attachmentAssetUrlById).length === 0) {
      return serverMessages;
    }
    return serverMessages.map((message) => {
      if (!message.attachments) return message;
      let changed = false;
      const attachments = message.attachments.map((attachment) => {
        const previewUrl = attachmentAssetUrlById[attachment.id];
        if (!previewUrl || attachment.previewUrl === previewUrl) return attachment;
        changed = true;
        return { ...attachment, previewUrl };
      });
      return changed ? { ...message, attachments } : message;
    });
  }, [attachmentAssetUrlById, serverMessages]);
  useEffect(() => {
    if (
      typeof Image === "undefined" ||
      !serverMessagesWithAssetUrls ||
      serverMessagesWithAssetUrls.length === 0
    ) {
      return;
    }

    const cleanups: Array<() => void> = [];

    for (const [messageId, handoffPreviewUrls] of Object.entries(
      attachmentPreviewHandoffByMessageId,
    )) {
      if (attachmentPreviewPromotionInFlightByMessageIdRef.current[messageId]) {
        continue;
      }

      const serverMessage = serverMessagesWithAssetUrls.find(
        (message) => message.id === messageId && message.role === "user",
      );
      if (!serverMessage?.attachments || serverMessage.attachments.length === 0) {
        continue;
      }

      const serverPreviewUrls = serverMessage.attachments.flatMap((attachment) =>
        attachment.type === "image" && attachment.previewUrl ? [attachment.previewUrl] : [],
      );
      if (
        serverPreviewUrls.length === 0 ||
        serverPreviewUrls.length !== handoffPreviewUrls.length ||
        serverPreviewUrls.some((previewUrl) => previewUrl.startsWith("blob:"))
      ) {
        continue;
      }

      attachmentPreviewPromotionInFlightByMessageIdRef.current[messageId] = true;

      let cancelled = false;
      const imageInstances: HTMLImageElement[] = [];

      const preloadServerPreviews = Promise.all(
        serverPreviewUrls.map(
          (previewUrl) =>
            new Promise<void>((resolve, reject) => {
              const image = new Image();
              imageInstances.push(image);
              const handleLoad = () => resolve();
              const handleError = () =>
                reject(new Error(`Failed to load server preview for ${messageId}.`));
              image.addEventListener("load", handleLoad, { once: true });
              image.addEventListener("error", handleError, { once: true });
              image.src = previewUrl;
            }),
        ),
      );

      void preloadServerPreviews
        .then(() => {
          if (cancelled) {
            return;
          }
          clearAttachmentPreviewHandoff(messageId as MessageId, handoffPreviewUrls);
        })
        .catch(() => {
          if (!cancelled) {
            delete attachmentPreviewPromotionInFlightByMessageIdRef.current[messageId];
          }
        });

      cleanups.push(() => {
        cancelled = true;
        delete attachmentPreviewPromotionInFlightByMessageIdRef.current[messageId];
        for (const image of imageInstances) {
          image.src = "";
        }
      });
    }

    return () => {
      for (const cleanup of cleanups) {
        cleanup();
      }
    };
  }, [
    attachmentPreviewHandoffByMessageId,
    clearAttachmentPreviewHandoff,
    serverMessagesWithAssetUrls,
  ]);
  const timelineMessages = useMemo(() => {
    const messages = serverMessagesWithAssetUrls ?? [];
    const serverMessagesWithPreviewHandoff =
      Object.keys(attachmentPreviewHandoffByMessageId).length === 0
        ? messages
        : // Spread only fires for the few messages that actually changed;
          // unchanged ones early-return their original reference.
          // In-place mutation would break React's immutable state contract.
          // oxlint-disable-next-line no-map-spread
          messages.map((message) => {
            if (
              message.role !== "user" ||
              !message.attachments ||
              message.attachments.length === 0
            ) {
              return message;
            }
            const handoffPreviewUrls = attachmentPreviewHandoffByMessageId[message.id];
            if (!handoffPreviewUrls || handoffPreviewUrls.length === 0) {
              return message;
            }

            let changed = false;
            let imageIndex = 0;
            const attachments = message.attachments.map((attachment) => {
              if (attachment.type !== "image") {
                return attachment;
              }
              const handoffPreviewUrl = handoffPreviewUrls[imageIndex];
              imageIndex += 1;
              if (!handoffPreviewUrl || attachment.previewUrl === handoffPreviewUrl) {
                return attachment;
              }
              changed = true;
              return {
                ...attachment,
                previewUrl: handoffPreviewUrl,
              };
            });

            return changed ? { ...message, attachments } : message;
          });

    if (optimisticUserMessages.length === 0) {
      return serverMessagesWithPreviewHandoff;
    }
    const serverIds = new Set(serverMessagesWithPreviewHandoff.map((message) => message.id));
    const pendingMessages = optimisticUserMessages.filter((message) => !serverIds.has(message.id));
    if (pendingMessages.length === 0) {
      return serverMessagesWithPreviewHandoff;
    }
    return [...serverMessagesWithPreviewHandoff, ...pendingMessages];
  }, [serverMessagesWithAssetUrls, attachmentPreviewHandoffByMessageId, optimisticUserMessages]);
  // Navigation for the handoff links. Owned here so ChatHeader and
  // MessagesTimeline stay router-free — MessagesTimeline in particular is
  // imported by a static-render test that must not drag the router in.
  const onOpenThread = useCallback(
    (threadId: ThreadId) => {
      if (!activeThread) {
        return;
      }
      void navigate({
        to: "/$environmentId/$threadId",
        params: { environmentId: activeThread.environmentId, threadId },
      });
    },
    [activeThread, navigate],
  );

  const threadHandoffs = useMemo(() => deriveHandoffs(threadActivities), [threadActivities]);
  // The two directions render in different places. "Continued in" is an event in
  // this conversation's history, so it belongs at the point in the transcript
  // where the handoff happened. "Spun off from" is context for the whole thread
  // rather than something that happened during it, so it sits in the header —
  // otherwise it would land below the opening message it is meant to explain.
  const continuedInHandoffs = useMemo(
    () => threadHandoffs.filter((handoff) => handoff.direction === "continuedIn"),
    [threadHandoffs],
  );
  const sourceHandoff = useMemo(
    () => threadHandoffs.find((handoff) => handoff.direction === "spunOffFrom") ?? null,
    [threadHandoffs],
  );
  const htmlRenders = useMemo(() => deriveHtmlRenders(threadActivities), [threadActivities]);
  const htmlPages = useMemo(() => deriveHtmlPages(htmlRenders), [htmlRenders]);
  const htmlPageTitlesByKey = useMemo(
    () => new Map(htmlPages.map((page) => [page.pageKey, page.title])),
    [htmlPages],
  );
  // Pages the agent asked to have opened beside the conversation. Handled ids
  // are per conversation, so switching threads starts from that thread's own.
  const handledPanelRendersRef = useRef<{ threadKey: string; ids: Set<string> } | null>(null);
  const runningTurnId = activeLatestTurn?.state === "running" ? activeLatestTurn.turnId : null;
  useEffect(() => {
    if (!activeThreadRef || activeThreadKey === null) return;
    if (handledPanelRendersRef.current?.threadKey !== activeThreadKey) {
      handledPanelRendersRef.current = { threadKey: activeThreadKey, ids: new Set() };
    }
    const toOpen = takeHtmlRendersToOpenInPanel(
      htmlRenders,
      handledPanelRendersRef.current.ids,
      runningTurnId,
    );
    for (const render of toOpen) {
      useRightPanelStore
        .getState()
        .openHtmlRender(
          activeThreadRef,
          { pageKey: render.pageKey, title: render.reference.title },
          { background: true },
        );
    }
  }, [activeThreadKey, activeThreadRef, htmlRenders, runningTurnId]);
  const timelineEntries = useMemo(
    () =>
      deriveTimelineEntries(
        timelineMessages,
        activeThread?.proposedPlans ?? [],
        workLogEntries,
        continuedInHandoffs,
        htmlRenders,
      ),
    [
      activeThread?.proposedPlans,
      timelineMessages,
      workLogEntries,
      continuedInHandoffs,
      htmlRenders,
    ],
  );
  // Side threads are pulled out of the main timeline here: what is left renders
  // as the conversation, and each thread renders in its own right-panel tab.
  const messageThreadPartition = useMemo(
    () => partitionMessageThreads(timelineEntries),
    [timelineEntries],
  );
  const messageThreadLabelsByAnchorId = useMemo(() => {
    const labels = new Map<string, string>();
    for (const entry of timelineEntries) {
      if (entry.kind !== "message") continue;
      if (!messageThreadPartition.threadsByAnchorId.has(entry.message.id)) continue;
      labels.set(entry.message.id, summarizeAnchorText(entry.message.text, 24) || "Thread");
    }
    return labels;
  }, [messageThreadPartition, timelineEntries]);

  const openMessageThreadSummary =
    openMessageThreadAnchorId !== null
      ? (messageThreadPartition.threadsByAnchorId.get(openMessageThreadAnchorId) ?? null)
      : null;
  const openMessageThreadAnchorEntry =
    openMessageThreadAnchorId !== null
      ? (timelineEntries.find(
          (entry) => entry.kind === "message" && entry.message.id === openMessageThreadAnchorId,
        ) ?? null)
      : null;
  const openMessageThreadAnchor =
    openMessageThreadAnchorEntry?.kind === "message" ? openMessageThreadAnchorEntry.message : null;
  // Replies only — the panel renders the message they are about in its own
  // header block, so repeating it in the timeline would show it twice.
  const openMessageThreadEntries =
    openMessageThreadSummary?.entries ?? EMPTY_MESSAGE_THREAD_ENTRIES;

  /**
   * Bring the anchor back into view in the main conversation. The list is
   * virtualized, so this only lands when the row is mounted — which it is in
   * the case that matters: coming back from a thread you just opened from it.
   */
  const scrollToMessageThreadAnchor = useCallback(() => {
    if (openMessageThreadAnchorId === null) return;
    messagesWrapperRef.current
      ?.querySelector(`[data-message-id="${CSS.escape(openMessageThreadAnchorId)}"]`)
      ?.scrollIntoView({ block: "center", behavior: "smooth" });
  }, [openMessageThreadAnchorId]);
  const activeMessageThreadTurnAnchorId = anchorForActiveTurn(
    messageThreadPartition,
    activeThread?.session?.activeTurnId ?? activeLatestTurn?.turnId ?? null,
  );

  const { turnDiffSummaries, inferredCheckpointTurnCountByTurnId } =
    useTurnDiffSummaries(activeThread);
  const turnDiffSummaryByAssistantMessageId = useMemo(() => {
    const byMessageId = new Map<MessageId, TurnDiffSummary>();
    for (const summary of turnDiffSummaries) {
      if (!summary.assistantMessageId) continue;
      byMessageId.set(summary.assistantMessageId, summary);
    }
    return byMessageId;
  }, [turnDiffSummaries]);
  const revertTurnCountByUserMessageId = useMemo(() => {
    const byUserMessageId = new Map<MessageId, number>();
    for (let index = 0; index < timelineEntries.length; index += 1) {
      const entry = timelineEntries[index];
      if (!entry || entry.kind !== "message" || entry.message.role !== "user") {
        continue;
      }

      for (let nextIndex = index + 1; nextIndex < timelineEntries.length; nextIndex += 1) {
        const nextEntry = timelineEntries[nextIndex];
        if (!nextEntry || nextEntry.kind !== "message") {
          continue;
        }
        if (nextEntry.message.role === "user") {
          break;
        }
        const summary = turnDiffSummaryByAssistantMessageId.get(nextEntry.message.id);
        if (!summary) {
          continue;
        }
        const turnCount =
          summary.checkpointTurnCount ?? inferredCheckpointTurnCountByTurnId[summary.turnId];
        if (typeof turnCount !== "number") {
          break;
        }
        byUserMessageId.set(entry.message.id, Math.max(0, turnCount - 1));
        break;
      }
    }

    return byUserMessageId;
  }, [inferredCheckpointTurnCountByTurnId, timelineEntries, turnDiffSummaryByAssistantMessageId]);

  const gitCwd = activeProject
    ? projectScriptCwd({
        project: { cwd: activeProject.cwd },
        worktreePath: activeThread?.worktreePath ?? null,
      })
    : null;
  const gitStatusQuery = useVcsStatus({ environmentId, cwd: gitCwd });
  const keybindings = useServerKeybindings();
  const availableEditors = useServerAvailableEditors();
  // Prefer an instance-id match so a custom Codex instance (e.g.
  // `codex_personal`) surfaces its own status/message in the banner rather
  // than the default Codex's. Falls back to first-match-by-kind when no
  // saved instance id is available or the instance no longer exists.
  const selectedProviderInstanceId =
    providerStatuses.find((status) => status.instanceId === selectedProviderByThreadId)
      ?.instanceId ?? null;
  const activeProviderInstanceId =
    selectedProviderInstanceId ??
    activeThread?.session?.providerInstanceId ??
    activeThread?.modelSelection.instanceId ??
    activeProject?.defaultModelSelection?.instanceId ??
    null;
  const activeProviderStatus = useMemo(() => {
    if (activeProviderInstanceId) {
      return (
        providerStatuses.find((status) => status.instanceId === activeProviderInstanceId) ?? null
      );
    }
    const defaultInstanceId = defaultInstanceIdForDriver(selectedProvider);
    return providerStatuses.find((status) => status.instanceId === defaultInstanceId) ?? null;
  }, [activeProviderInstanceId, providerStatuses, selectedProvider]);
  // The account that actually ran the failed turn, not whichever one the
  // picker shows now — signing the wrong one in is how two accounts end up
  // on one login.
  const threadErrorProviderStatus = useMemo(() => {
    const instanceId = activeThread?.session?.providerInstanceId ?? activeProviderInstanceId;
    if (!instanceId) return activeProviderStatus;
    return providerStatuses.find((status) => status.instanceId === instanceId) ?? null;
  }, [
    activeProviderInstanceId,
    activeProviderStatus,
    activeThread?.session?.providerInstanceId,
    providerStatuses,
  ]);
  const { isSigningIn: isProviderSigningIn, signIn: signInToThreadProvider } = useProviderSignIn();
  const threadErrorSignIn = useMemo(() => {
    const status = threadErrorProviderStatus;
    if (!status || !canSignInFromApp(status) || !looksLikeSignInFailure(activeThread?.error)) {
      return null;
    }
    const displayName = status.displayName?.trim() || formatProviderDriverKindLabel(status.driver);
    return {
      label: `Sign in to ${displayName}`,
      busy: isProviderSigningIn(status.instanceId),
      onClick: () => void signInToThreadProvider({ instanceId: status.instanceId, displayName }),
    };
  }, [activeThread?.error, isProviderSigningIn, signInToThreadProvider, threadErrorProviderStatus]);
  const activeProjectCwd = activeProject?.cwd ?? null;
  const activeThreadWorktreePath = activeThread?.worktreePath ?? null;
  const activeWorkspaceRoot = activeThreadWorktreePath ?? activeProjectCwd ?? undefined;
  // A file surface can carry its own root when the link pointed at another
  // project's code — the orchestrator's conversations are full of those, and its
  // own workspace is an empty state directory, so re-deriving the root from the
  // active thread reads from the wrong place and fails. Surfaces opened the
  // ordinary way, and any persisted from before this existed, have no root and
  // fall back to the thread's own.
  const filePreviewCwd = activeFileSurface?.workspaceRoot ?? activeWorkspaceRoot;

  const activeTerminalLaunchContext =
    terminalUiLaunchContext?.threadId === activeThreadId ? terminalUiLaunchContext : null;
  // Default true while loading to avoid toolbar flicker.
  const isGitRepo = gitStatusQuery.data?.isRepo ?? true;
  const terminalShortcutLabelOptions = useMemo(
    () => ({
      context: {
        terminalFocus: true,
        terminalOpen: Boolean(terminalUiState.terminalOpen),
      },
    }),
    [terminalUiState.terminalOpen],
  );
  const terminalToggleShortcutLabel = shortcutLabelForCommand(keybindings, "terminal.toggle");
  const rightPanelToggleShortcutLabel = shortcutLabelForCommand(keybindings, "rightPanel.toggle");
  const splitTerminalShortcutLabel = useMemo(
    () => shortcutLabelForCommand(keybindings, "terminal.split", terminalShortcutLabelOptions),
    [keybindings, terminalShortcutLabelOptions],
  );
  const splitTerminalVerticalShortcutLabel = useMemo(
    () =>
      shortcutLabelForCommand(keybindings, "terminal.splitVertical", terminalShortcutLabelOptions),
    [keybindings, terminalShortcutLabelOptions],
  );
  const newTerminalShortcutLabel = useMemo(
    () => shortcutLabelForCommand(keybindings, "terminal.new", terminalShortcutLabelOptions),
    [keybindings, terminalShortcutLabelOptions],
  );
  const closeTerminalShortcutLabel = useMemo(
    () => shortcutLabelForCommand(keybindings, "terminal.close", terminalShortcutLabelOptions),
    [keybindings, terminalShortcutLabelOptions],
  );
  const createBrowserSurface = useCallback(() => {
    if (!activeThreadRef) return;
    const api = readEnvironmentApi(activeThreadRef.environmentId);
    if (!api) return;
    void api.preview
      .open({ threadId: activeThreadRef.threadId })
      .then((snapshot) => {
        usePreviewStateStore.getState().applyServerSnapshot(activeThreadRef, snapshot);
        useRightPanelStore.getState().openBrowser(activeThreadRef, snapshot.tabId);
      })
      .catch(() => undefined);
  }, [activeThreadRef]);
  const addDiffSurface = useCallback(() => {
    if (!activeThreadRef || !isServerThread || !isGitRepo) return;
    useRightPanelStore.getState().open(activeThreadRef, "diff");
    onDiffPanelOpen?.();
    void navigate({
      to: "/$environmentId/$threadId",
      params: { environmentId, threadId },
      replace: true,
      search: (previous) => ({ ...stripDiffSearchParams(previous), diff: "1" }),
    });
  }, [
    activeThreadRef,
    environmentId,
    isGitRepo,
    isServerThread,
    navigate,
    onDiffPanelOpen,
    threadId,
  ]);
  const addFilesSurface = () => {
    if (!activeThreadRef || !activeProject) return;
    useRightPanelStore.getState().open(activeThreadRef, "files");
  };
  const openFileSurface = (relativePath: string) => {
    if (!activeThreadRef || !activeProject) return;
    useRightPanelStore.getState().openFile(activeThreadRef, relativePath);
  };
  const openPagesSurface = useCallback(() => {
    if (!activeThreadRef) return;
    useRightPanelStore.getState().open(activeThreadRef, "pages");
  }, [activeThreadRef]);
  const openHtmlPage = useCallback(
    (page: { pageKey: string; title: string }, version: number | null = null) => {
      if (!activeThreadRef) return;
      useRightPanelStore
        .getState()
        .openHtmlRender(activeThreadRef, { pageKey: page.pageKey, title: page.title, version });
    },
    [activeThreadRef],
  );
  const openMessageThread = useCallback(
    (anchorMessageId: MessageId) => {
      if (!activeThreadRef) return;
      useRightPanelStore.getState().openMessageThread(activeThreadRef, anchorMessageId);
    },
    [activeThreadRef],
  );
  // Right-panel arbitration:
  //   - The diff panel's openness is mirrored by the `?diff=1` URL search
  //     param so it deep-links cleanly. The store still records preview/plan
  //     openness; when both fight, `selectActiveRightPanelKindWithUrl` lets
  //     diff win (URL is truth).
  //   - The two toggles below treat the panels as mutually exclusive: opening
  //     one updates BOTH the URL and the store. Without this, e.g. clicking the
  //     browser button while diff is URL-pinned would just toggle the
  //     (overridden) store value and look like a no-op.
  const onTogglePreview = useCallback(() => {
    if (!activeThreadRef) return;
    if (previewPanelOpen) {
      useRightPanelStore.getState().close(activeThreadRef);
      return;
    }
    if (diffOpen) {
      void navigate({
        to: "/$environmentId/$threadId",
        params: { environmentId, threadId },
        replace: true,
        search: (previous) => ({ ...stripDiffSearchParams(previous), diff: undefined }),
      });
    }
    const activeTabId = activePreviewState.activeTabId;
    if (!activeTabId) {
      createBrowserSurface();
      return;
    }
    useRightPanelStore.getState().openBrowser(activeThreadRef, activeTabId);
  }, [
    activePreviewState.activeTabId,
    activeThreadRef,
    createBrowserSurface,
    diffOpen,
    environmentId,
    navigate,
    previewPanelOpen,
    threadId,
  ]);
  const onToggleDiff = useCallback(() => {
    if (!isServerThread) {
      return;
    }
    const diffPanelOpen = activeRightPanelKind === "diff";
    if (!diffPanelOpen) {
      onDiffPanelOpen?.();
    }
    if (activeThreadRef) {
      useRightPanelStore.getState().toggle(activeThreadRef, "diff");
    }
    void navigate({
      to: "/$environmentId/$threadId",
      params: {
        environmentId,
        threadId,
      },
      replace: true,
      search: (previous) => {
        const rest = stripDiffSearchParams(previous);
        return diffPanelOpen ? { ...rest, diff: undefined } : { ...rest, diff: "1" };
      },
    });
  }, [
    activeRightPanelKind,
    activeThreadRef,
    environmentId,
    isServerThread,
    navigate,
    onDiffPanelOpen,
    threadId,
  ]);

  // Route the global mod+shift+J shortcut (dispatched from `routes/_chat.tsx`
  // via `previewActionBus`) through the URL-aware toggle defined above.
  useEffect(() => {
    return subscribePreviewAction((action) => {
      if (action !== "toggle-panel") return;
      if (!isPreviewSupportedInRuntime()) return;
      onTogglePreview();
    });
  }, [onTogglePreview]);

  const envLocked = Boolean(
    activeThread &&
    (activeThread.messages.length > 0 ||
      (activeThread.session !== null && activeThread.session.status !== "closed")),
  );

  // Handle environment change for draft threads.  When the user picks a
  // different environment we update the draft context to point at the physical
  // project in that environment while keeping the same logical project.
  const onEnvironmentChange = useCallback(
    (nextEnvironmentId: EnvironmentId) => {
      if (envLocked || !draftId) return;
      const target = logicalProjectEnvironments.find(
        (env) => env.environmentId === nextEnvironmentId,
      );
      if (!target) return;
      setDraftThreadContext(draftId, {
        projectRef: scopeProjectRef(target.environmentId, target.projectId),
      });
    },
    [draftId, envLocked, logicalProjectEnvironments, setDraftThreadContext],
  );

  const activeTerminalGroup =
    terminalUiState.terminalGroups.find(
      (group) => group.id === terminalUiState.activeTerminalGroupId,
    ) ??
    terminalUiState.terminalGroups.find((group) =>
      group.terminalIds.includes(terminalUiState.activeTerminalId),
    ) ??
    null;
  const hasReachedSplitLimit =
    (activeTerminalGroup?.terminalIds.length ?? 0) >= MAX_TERMINALS_PER_GROUP;
  const setThreadError = useCallback(
    (targetThreadId: ThreadId | null, error: string | null) => {
      if (!targetThreadId) return;
      const nextError = sanitizeThreadErrorMessage(error);
      const isCurrentServerThread = shouldWriteThreadErrorToCurrentServerThread({
        serverThread,
        routeThreadRef,
        targetThreadId,
      });
      if (isCurrentServerThread) {
        setStoreThreadError(targetThreadId, nextError);
        return;
      }
      const localDraftErrorKey = draftId ?? targetThreadId;
      setLocalDraftErrorsByDraftId((existing) => {
        if ((existing[localDraftErrorKey] ?? null) === nextError) {
          return existing;
        }
        return {
          ...existing,
          [localDraftErrorKey]: nextError,
        };
      });
    },
    [draftId, routeThreadRef, serverThread, setStoreThreadError],
  );

  // Stop shows as in-flight from the click until the turn actually ends, so a
  // slow agent reads as "stopping", not as an ignored click. If the turn is
  // still running after STOP_CONFIRM_TIMEOUT_MS, say so instead of spinning.
  const [stoppingThreadId, setStoppingThreadId] = useState<ThreadId | null>(null);
  const isStopping =
    stoppingThreadId !== null && stoppingThreadId === activeThread?.id && phase === "running";
  useEffect(() => {
    if (stoppingThreadId === null) return;
    if (stoppingThreadId !== activeThread?.id || phase !== "running") {
      setStoppingThreadId(null);
      return;
    }
    const threadId = stoppingThreadId;
    const timer = window.setTimeout(() => {
      setStoppingThreadId((current) => (current === threadId ? null : current));
      setThreadError(
        threadId,
        `Stop was sent ${STOP_CONFIRM_TIMEOUT_MS / 1000} seconds ago, but the agent still has not confirmed the turn ended. The server may have lost track of it. Check the timeline for an error, or try Stop again.`,
      );
    }, STOP_CONFIRM_TIMEOUT_MS);
    return () => window.clearTimeout(timer);
  }, [stoppingThreadId, activeThread?.id, phase, setThreadError]);

  const focusComposer = useCallback(() => {
    composerRef.current?.focusAtEnd();
  }, [composerRef]);
  const scheduleComposerFocus = useCallback(() => {
    window.requestAnimationFrame(() => {
      focusComposer();
    });
  }, [focusComposer]);
  const addTerminalContextToDraft = useCallback(
    (selection: TerminalContextSelection) => {
      composerRef.current?.addTerminalContext(selection);
    },
    [composerRef],
  );
  const setTerminalOpen = useCallback(
    (open: boolean) => {
      if (!activeThreadRef) return;
      if (open && terminalUiState.terminalIds.length === 0) {
        storeNewTerminal(
          activeThreadRef,
          nextTerminalId([...activeKnownTerminalIds, ...panelTerminalIds]),
        );
        return;
      }
      storeSetTerminalOpen(activeThreadRef, open);
    },
    [
      activeKnownTerminalIds,
      activeThreadRef,
      panelTerminalIds,
      storeNewTerminal,
      storeSetTerminalOpen,
      terminalUiState.terminalIds.length,
    ],
  );
  const addTerminalSurface = useCallback(() => {
    if (!activeThreadRef || !activeThreadId || !activeProject) return;
    const api = readEnvironmentApi(activeThreadRef.environmentId);
    const cwd = gitCwd ?? activeProject.cwd;
    if (!api || !cwd) return;
    const panelIds = selectThreadRightPanelState(
      useRightPanelStore.getState().byThreadKey,
      activeThreadRef,
    ).surfaces.flatMap((surface) => (surface.kind === "terminal" ? surface.terminalIds : []));
    const terminalId = nextTerminalId([...activeKnownTerminalIds, ...panelIds]);
    useRightPanelStore.getState().openTerminal(activeThreadRef, terminalId);
    setTerminalFocusRequestId((value) => value + 1);
    void api.terminal
      .open({
        threadId: activeThreadId,
        terminalId,
        cwd,
        ...(activeThreadWorktreePath != null ? { worktreePath: activeThreadWorktreePath } : {}),
        env: projectScriptRuntimeEnv({
          project: { cwd: activeProject.cwd },
          worktreePath: activeThreadWorktreePath,
        }),
      })
      .catch(() => undefined);
  }, [
    activeKnownTerminalIds,
    activeProject,
    activeThreadId,
    activeThreadRef,
    activeThreadWorktreePath,
    gitCwd,
  ]);
  const splitPanelTerminal = useCallback(
    (direction: "horizontal" | "vertical" = "horizontal") => {
      if (
        !activeThreadRef ||
        !activeThreadId ||
        !activeProject ||
        activeRightPanelSurface?.kind !== "terminal" ||
        activeRightPanelSurface.terminalIds.length >= MAX_TERMINALS_PER_GROUP
      ) {
        return;
      }
      const api = readEnvironmentApi(activeThreadRef.environmentId);
      const cwd = gitCwd ?? activeProject.cwd;
      if (!api || !cwd) return;
      const terminalId = nextTerminalId([...activeKnownTerminalIds, ...panelTerminalIds]);
      useRightPanelStore
        .getState()
        .splitTerminal(activeThreadRef, activeRightPanelSurface.id, terminalId, direction);
      setTerminalFocusRequestId((value) => value + 1);
      void api.terminal
        .open({
          threadId: activeThreadId,
          terminalId,
          cwd,
          ...(activeThreadWorktreePath != null ? { worktreePath: activeThreadWorktreePath } : {}),
          env: projectScriptRuntimeEnv({
            project: { cwd: activeProject.cwd },
            worktreePath: activeThreadWorktreePath,
          }),
        })
        .catch(() => undefined);
    },
    [
      activeKnownTerminalIds,
      activeProject,
      activeRightPanelSurface,
      activeThreadId,
      activeThreadRef,
      activeThreadWorktreePath,
      gitCwd,
      panelTerminalIds,
    ],
  );
  const splitPanelTerminalVertical = useCallback(() => {
    splitPanelTerminal("vertical");
  }, [splitPanelTerminal]);
  const activatePanelTerminal = useCallback(
    (terminalId: string) => {
      if (!activeThreadRef || activeRightPanelSurface?.kind !== "terminal") return;
      useRightPanelStore
        .getState()
        .activateTerminal(activeThreadRef, activeRightPanelSurface.id, terminalId);
      setTerminalFocusRequestId((value) => value + 1);
    },
    [activeRightPanelSurface, activeThreadRef],
  );
  const closePanelTerminal = useCallback(
    (terminalId: string) => {
      if (!activeThreadRef || activeRightPanelSurface?.kind !== "terminal") return;
      const api = readEnvironmentApi(activeThreadRef.environmentId);
      void api?.terminal
        .close({
          threadId: activeThreadRef.threadId,
          terminalId,
          deleteHistory: true,
        })
        .catch(() => undefined);
      useRightPanelStore
        .getState()
        .closeTerminal(activeThreadRef, activeRightPanelSurface.id, terminalId);
      setTerminalFocusRequestId((value) => value + 1);
    },
    [activeRightPanelSurface, activeThreadRef],
  );
  const toggleTerminalVisibility = useCallback(() => {
    if (!activeThreadRef) return;
    setTerminalOpen(!terminalUiState.terminalOpen);
  }, [activeThreadRef, setTerminalOpen, terminalUiState.terminalOpen]);
  const splitTerminal = useCallback(
    (direction: "horizontal" | "vertical" = "horizontal") => {
      if (!activeThreadRef || hasReachedSplitLimit || !activeThreadId || !activeProject) {
        return;
      }
      const cwdForOpen = gitCwd ?? activeProject.cwd;
      if (!cwdForOpen) {
        return;
      }
      const api = readEnvironmentApi(environmentId);
      if (!api) {
        return;
      }
      const terminalId = nextTerminalId(activeKnownTerminalIds);
      if (direction === "vertical") {
        storeSplitTerminalVertical(activeThreadRef, terminalId);
      } else {
        storeSplitTerminal(activeThreadRef, terminalId);
      }
      setTerminalFocusRequestId((value) => value + 1);
      void (async () => {
        try {
          await api.terminal.open({
            threadId: activeThreadId,
            terminalId,
            cwd: cwdForOpen,
            ...(activeThreadWorktreePath != null ? { worktreePath: activeThreadWorktreePath } : {}),
            env: projectScriptRuntimeEnv({
              project: { cwd: activeProject.cwd },
              worktreePath: activeThreadWorktreePath,
            }),
          });
        } catch {
          // Opening failed; the tab is already in the store — user can retry or close it.
        }
      })();
    },
    [
      activeProject,
      activeKnownTerminalIds,
      activeThreadId,
      activeThreadRef,
      activeThreadWorktreePath,
      environmentId,
      gitCwd,
      hasReachedSplitLimit,
      storeSplitTerminal,
      storeSplitTerminalVertical,
    ],
  );
  const createNewTerminal = useCallback(() => {
    if (!activeThreadRef || !activeThreadId || !activeProject) {
      return;
    }
    const cwdForOpen = gitCwd ?? activeProject.cwd;
    if (!cwdForOpen) {
      return;
    }
    const api = readEnvironmentApi(environmentId);
    if (!api) {
      return;
    }
    const terminalId = nextTerminalId(activeKnownTerminalIds);
    storeNewTerminal(activeThreadRef, terminalId);
    setTerminalFocusRequestId((value) => value + 1);
    void (async () => {
      try {
        await api.terminal.open({
          threadId: activeThreadId,
          terminalId,
          cwd: cwdForOpen,
          ...(activeThreadWorktreePath != null ? { worktreePath: activeThreadWorktreePath } : {}),
          env: projectScriptRuntimeEnv({
            project: { cwd: activeProject.cwd },
            worktreePath: activeThreadWorktreePath,
          }),
        });
      } catch {
        // Opening failed; the tab is already in the store — user can retry or close it.
      }
    })();
  }, [
    activeProject,
    activeKnownTerminalIds,
    activeThreadId,
    activeThreadRef,
    activeThreadWorktreePath,
    environmentId,
    gitCwd,
    storeNewTerminal,
  ]);
  const closeTerminal = useCallback(
    (terminalId: string) => {
      const api = readEnvironmentApi(environmentId);
      if (!activeThreadId || !api || !activeThreadRef) return;
      const isFinalTerminal = activeKnownTerminalIds.length <= 1;
      const fallbackExitWrite = () =>
        api.terminal
          .write({ threadId: activeThreadId, terminalId, data: "exit\n" })
          .catch(() => undefined);
      if ("close" in api.terminal && typeof api.terminal.close === "function") {
        void (async () => {
          if (isFinalTerminal) {
            await api.terminal
              .clear({ threadId: activeThreadId, terminalId })
              .catch(() => undefined);
          }
          await api.terminal.close({
            threadId: activeThreadId,
            terminalId,
            deleteHistory: true,
          });
        })().catch(() => fallbackExitWrite());
      } else {
        void fallbackExitWrite();
      }
      storeCloseTerminal(activeThreadRef, terminalId);
      setTerminalFocusRequestId((value) => value + 1);
    },
    [activeThreadId, activeThreadRef, activeKnownTerminalIds, environmentId, storeCloseTerminal],
  );
  const runProjectScript = useCallback(
    async (
      script: ProjectScript,
      options?: {
        cwd?: string;
        env?: Record<string, string>;
        worktreePath?: string | null;
        preferNewTerminal?: boolean;
        rememberAsLastInvoked?: boolean;
      },
    ) => {
      const api = readEnvironmentApi(environmentId);
      if (!api || !activeThreadId || !activeProject || !activeThread) return;
      if (options?.rememberAsLastInvoked !== false) {
        setLastInvokedScriptByProjectId((current) => {
          if (current[activeProject.id] === script.id) return current;
          return { ...current, [activeProject.id]: script.id };
        });
      }
      const targetCwd = options?.cwd ?? gitCwd ?? activeProject.cwd;
      const baseTerminalId =
        terminalUiState.activeTerminalId || activeKnownTerminalIds[0] || DEFAULT_THREAD_TERMINAL_ID;
      const isBaseTerminalBusy = runningTerminalIds.includes(baseTerminalId);
      const wantsNewTerminal = Boolean(options?.preferNewTerminal) || isBaseTerminalBusy;
      const shouldCreateNewTerminal = wantsNewTerminal;
      const targetWorktreePath = options?.worktreePath ?? activeThread.worktreePath ?? null;

      setTerminalUiLaunchContext({
        threadId: activeThreadId,
        cwd: targetCwd,
        worktreePath: targetWorktreePath,
      });
      setTerminalOpen(true);
      if (!activeThreadRef) {
        return;
      }
      setTerminalFocusRequestId((value) => value + 1);

      const runtimeEnv = projectScriptRuntimeEnv({
        project: {
          cwd: activeProject.cwd,
        },
        worktreePath: targetWorktreePath,
        ...(options?.env ? { extraEnv: options.env } : {}),
      });
      const targetTerminalId = shouldCreateNewTerminal
        ? nextTerminalId(activeKnownTerminalIds)
        : baseTerminalId;
      const openTerminalInput: TerminalOpenInput = shouldCreateNewTerminal
        ? {
            threadId: activeThreadId,
            terminalId: targetTerminalId,
            cwd: targetCwd,
            ...(targetWorktreePath !== null ? { worktreePath: targetWorktreePath } : {}),
            env: runtimeEnv,
            cols: SCRIPT_TERMINAL_COLS,
            rows: SCRIPT_TERMINAL_ROWS,
          }
        : {
            threadId: activeThreadId,
            terminalId: targetTerminalId,
            cwd: targetCwd,
            ...(targetWorktreePath !== null ? { worktreePath: targetWorktreePath } : {}),
            env: runtimeEnv,
          };

      if (shouldCreateNewTerminal) {
        storeNewTerminal(activeThreadRef, targetTerminalId);
      } else {
        storeSetActiveTerminal(activeThreadRef, targetTerminalId);
      }

      try {
        await api.terminal.open(openTerminalInput);
        await api.terminal.write({
          threadId: activeThreadId,
          terminalId: targetTerminalId,
          data: `${script.command}\r`,
        });
        if (
          script.autoOpenPreview &&
          script.previewUrl &&
          isPreviewSupportedInRuntime() &&
          activeThreadRef
        ) {
          try {
            const snapshot = await api.preview.open({
              threadId: activeThreadId,
              url: script.previewUrl,
            });
            usePreviewStateStore.getState().applyServerSnapshot(activeThreadRef, snapshot);
            useRightPanelStore.getState().openBrowser(activeThreadRef, snapshot.tabId);
          } catch {
            // Preview open failures are surfaced via the panel itself.
          }
        }
      } catch (error) {
        setThreadError(
          activeThreadId,
          error instanceof Error ? error.message : `Failed to run script "${script.name}".`,
        );
      }
    },
    [
      activeProject,
      activeThread,
      activeThreadId,
      activeThreadRef,
      gitCwd,
      setTerminalOpen,
      setThreadError,
      storeNewTerminal,
      storeSetActiveTerminal,
      setLastInvokedScriptByProjectId,
      environmentId,
      activeKnownTerminalIds,
      runningTerminalIds,
      terminalUiState.activeTerminalId,
    ],
  );

  const persistProjectScripts = useCallback(
    async (input: {
      projectId: ProjectId;
      projectCwd: string;
      previousScripts: ProjectScript[];
      nextScripts: ProjectScript[];
      keybinding?: string | null;
      keybindingCommand: KeybindingCommand;
    }) => {
      const api = readEnvironmentApi(environmentId);
      if (!api) return;

      await api.orchestration.dispatchCommand({
        type: "project.meta.update",
        commandId: newCommandId(),
        projectId: input.projectId,
        scripts: input.nextScripts,
      });

      const keybindingRule = decodeProjectScriptKeybindingRule({
        keybinding: input.keybinding,
        command: input.keybindingCommand,
      });

      if (isElectron && keybindingRule) {
        const localApi = readLocalApi();
        if (!localApi) {
          throw new Error("Local API unavailable.");
        }
        await localApi.server.upsertKeybinding(keybindingRule);
      }
    },
    [environmentId],
  );
  const saveProjectScript = useCallback(
    async (input: NewProjectScriptInput) => {
      if (!activeProject) return;
      const nextId = nextProjectScriptId(
        input.name,
        activeProject.scripts.map((script) => script.id),
      );
      const nextScript: ProjectScript = {
        id: nextId,
        name: input.name,
        command: input.command,
        icon: input.icon,
        runOnWorktreeCreate: input.runOnWorktreeCreate,
        ...(input.previewUrl ? { previewUrl: input.previewUrl } : {}),
        ...(input.autoOpenPreview ? { autoOpenPreview: input.autoOpenPreview } : {}),
      };
      const nextScripts = input.runOnWorktreeCreate
        ? [
            ...activeProject.scripts.map((script) =>
              script.runOnWorktreeCreate ? { ...script, runOnWorktreeCreate: false } : script,
            ),
            nextScript,
          ]
        : [...activeProject.scripts, nextScript];

      await persistProjectScripts({
        projectId: activeProject.id,
        projectCwd: activeProject.cwd,
        previousScripts: activeProject.scripts,
        nextScripts,
        keybinding: input.keybinding,
        keybindingCommand: commandForProjectScript(nextId),
      });
    },
    [activeProject, persistProjectScripts],
  );
  const updateProjectScript = useCallback(
    async (scriptId: string, input: NewProjectScriptInput) => {
      if (!activeProject) return;
      const existingScript = activeProject.scripts.find((script) => script.id === scriptId);
      if (!existingScript) {
        throw new Error("Script not found.");
      }

      const updatedScript: ProjectScript = {
        ...existingScript,
        name: input.name,
        command: input.command,
        icon: input.icon,
        runOnWorktreeCreate: input.runOnWorktreeCreate,
        ...(input.previewUrl ? { previewUrl: input.previewUrl } : { previewUrl: undefined }),
        ...(input.autoOpenPreview
          ? { autoOpenPreview: input.autoOpenPreview }
          : { autoOpenPreview: undefined }),
      };
      const nextScripts = activeProject.scripts.map((script) =>
        script.id === scriptId
          ? updatedScript
          : input.runOnWorktreeCreate
            ? { ...script, runOnWorktreeCreate: false }
            : script,
      );

      await persistProjectScripts({
        projectId: activeProject.id,
        projectCwd: activeProject.cwd,
        previousScripts: activeProject.scripts,
        nextScripts,
        keybinding: input.keybinding,
        keybindingCommand: commandForProjectScript(scriptId),
      });
    },
    [activeProject, persistProjectScripts],
  );
  const deleteProjectScript = useCallback(
    async (scriptId: string) => {
      if (!activeProject) return;
      const nextScripts = activeProject.scripts.filter((script) => script.id !== scriptId);

      const deletedName = activeProject.scripts.find((s) => s.id === scriptId)?.name;

      try {
        await persistProjectScripts({
          projectId: activeProject.id,
          projectCwd: activeProject.cwd,
          previousScripts: activeProject.scripts,
          nextScripts,
          keybinding: null,
          keybindingCommand: commandForProjectScript(scriptId),
        });
        toastManager.add({
          type: "success",
          title: `Deleted action "${deletedName ?? "Unknown"}"`,
        });
      } catch (error) {
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: "Could not delete action",
            description: error instanceof Error ? error.message : "An unexpected error occurred.",
          }),
        );
      }
    },
    [activeProject, persistProjectScripts],
  );

  const handleRuntimeModeChange = useCallback(
    (mode: RuntimeMode) => {
      if (mode === runtimeMode) return;
      setComposerDraftRuntimeMode(composerDraftTarget, mode);
      if (isLocalDraftThread) {
        setDraftThreadContext(composerDraftTarget, { runtimeMode: mode });
      }
      scheduleComposerFocus();
    },
    [
      isLocalDraftThread,
      runtimeMode,
      scheduleComposerFocus,
      composerDraftTarget,
      setComposerDraftRuntimeMode,
      setDraftThreadContext,
    ],
  );

  const handleInteractionModeChange = useCallback(
    (mode: ProviderInteractionMode) => {
      if (mode === interactionMode) return;
      setComposerDraftInteractionMode(composerDraftTarget, mode);
      if (isLocalDraftThread) {
        setDraftThreadContext(composerDraftTarget, { interactionMode: mode });
      }
      scheduleComposerFocus();
    },
    [
      interactionMode,
      isLocalDraftThread,
      scheduleComposerFocus,
      composerDraftTarget,
      setComposerDraftInteractionMode,
      setDraftThreadContext,
    ],
  );
  const toggleInteractionMode = useCallback(() => {
    handleInteractionModeChange(interactionMode === "plan" ? "default" : "plan");
  }, [handleInteractionModeChange, interactionMode]);
  const togglePlanSidebar = useCallback(() => {
    if (!activeThreadRef) return;
    useRightPanelStore.getState().toggle(activeThreadRef, "plan");
  }, [activeThreadRef]);
  const toggleOrchestratorBoard = useCallback(() => {
    if (!activeThreadRef) return;
    useRightPanelStore.getState().toggle(activeThreadRef, "board");
  }, [activeThreadRef]);
  const closePlanSidebar = useCallback(() => {
    if (!activeThreadRef) return;
    setMaximizedRightPanelThreadKey(null);
    useRightPanelStore.getState().close(activeThreadRef);
  }, [activeThreadRef]);
  const closePreviewPanel = useCallback(() => {
    if (!activeThreadRef) return;
    setMaximizedRightPanelThreadKey(null);
    useRightPanelStore.getState().close(activeThreadRef);
    // Closing the diff surface must also clear the `diff=1` URL flag. Otherwise
    // the effect that mirrors the URL into the store re-opens the diff panel on
    // the next remount/thread-switch/reload — the "pops open by itself" bug.
    if (diffOpen) {
      void navigate({
        to: "/$environmentId/$threadId",
        params: { environmentId, threadId },
        replace: true,
        search: (previous) => ({ ...stripDiffSearchParams(previous), diff: undefined }),
      });
    }
  }, [activeThreadRef, diffOpen, environmentId, navigate, threadId]);
  const activateRightPanelSurface = useCallback(
    (surface: RightPanelSurface) => {
      if (!activeThreadRef) return;
      useRightPanelStore.getState().activateSurface(activeThreadRef, surface.id);
      if (surface.kind === "preview" && surface.resourceId) {
        usePreviewStateStore.getState().setActiveTab(activeThreadRef, surface.resourceId);
      }
      if (surface.kind === "terminal") {
        setTerminalFocusRequestId((value) => value + 1);
      }
      if (surface.kind === "diff" && !diffOpen) {
        onDiffPanelOpen?.();
        void navigate({
          to: "/$environmentId/$threadId",
          params: { environmentId, threadId },
          replace: true,
          search: (previous) => ({ ...stripDiffSearchParams(previous), diff: "1" }),
        });
      } else if (surface.kind !== "diff" && diffOpen) {
        void navigate({
          to: "/$environmentId/$threadId",
          params: { environmentId, threadId },
          replace: true,
          search: (previous) => ({ ...stripDiffSearchParams(previous), diff: undefined }),
        });
      }
    },
    [activeThreadRef, diffOpen, environmentId, navigate, onDiffPanelOpen, threadId],
  );
  const toggleRightPanel = useCallback(() => {
    if (!activeThreadRef) return;
    if (rightPanelOpen) {
      if (planSidebarOpen) {
        closePlanSidebar();
      } else {
        closePreviewPanel();
      }
      return;
    }
    useRightPanelStore.getState().toggleVisibility(activeThreadRef);
  }, [activeThreadRef, closePlanSidebar, closePreviewPanel, planSidebarOpen, rightPanelOpen]);
  const toggleRightPanelMaximized = () => {
    if (!rightPanelOpen || shouldUsePlanSidebarSheet) return;
    setMaximizedRightPanelThreadKey((threadKey) =>
      threadKey === routeThreadKey ? null : routeThreadKey,
    );
  };
  const cleanupRightPanelSurfaces = useCallback(
    (surfaces: readonly RightPanelSurface[]) => {
      if (!activeThreadRef) return;

      const api = readEnvironmentApi(activeThreadRef.environmentId);
      for (const surface of surfaces) {
        if (surface.kind === "preview" && surface.resourceId) {
          usePreviewStateStore.getState().removeSession(activeThreadRef, surface.resourceId);
          void api?.preview
            .close({ threadId: activeThreadRef.threadId, tabId: surface.resourceId })
            .catch(() => undefined);
        }
        if (surface.kind !== "terminal") continue;
        for (const terminalId of surface.terminalIds) {
          void api?.terminal
            .close({
              threadId: activeThreadRef.threadId,
              terminalId,
              deleteHistory: true,
            })
            .catch(() => undefined);
        }
      }

      if (diffOpen && surfaces.some((surface) => surface.kind === "diff")) {
        void navigate({
          to: "/$environmentId/$threadId",
          params: { environmentId, threadId },
          replace: true,
          search: (previous) => ({ ...stripDiffSearchParams(previous), diff: undefined }),
        });
      }
    },
    [activeThreadRef, diffOpen, environmentId, navigate, threadId],
  );
  const syncActivePreviewSurface = useCallback(() => {
    if (!activeThreadRef) return;
    const nextActiveSurface = selectActiveRightPanelSurface(
      useRightPanelStore.getState().byThreadKey,
      activeThreadRef,
    );
    if (nextActiveSurface?.kind === "preview" && nextActiveSurface.resourceId) {
      usePreviewStateStore.getState().setActiveTab(activeThreadRef, nextActiveSurface.resourceId);
    }
  }, [activeThreadRef]);
  const closeRightPanelSurface = useCallback(
    (surface: RightPanelSurface) => {
      if (!activeThreadRef) return;
      cleanupRightPanelSurfaces([surface]);
      useRightPanelStore.getState().closeSurface(activeThreadRef, surface.id);
      syncActivePreviewSurface();
    },
    [activeThreadRef, cleanupRightPanelSurfaces, syncActivePreviewSurface],
  );
  const closeOtherRightPanelSurfaces = useCallback(
    (surface: RightPanelSurface) => {
      if (!activeThreadRef) return;
      const surfaces = rightPanelState.surfaces.filter((entry) => entry.id !== surface.id);
      cleanupRightPanelSurfaces(surfaces);
      useRightPanelStore.getState().closeOtherSurfaces(activeThreadRef, surface.id);
      syncActivePreviewSurface();
    },
    [
      activeThreadRef,
      cleanupRightPanelSurfaces,
      rightPanelState.surfaces,
      syncActivePreviewSurface,
    ],
  );
  const closeRightPanelSurfacesToRight = useCallback(
    (surface: RightPanelSurface) => {
      if (!activeThreadRef) return;
      const surfaceIndex = rightPanelState.surfaces.findIndex((entry) => entry.id === surface.id);
      if (surfaceIndex < 0) return;
      const surfaces = rightPanelState.surfaces.slice(surfaceIndex + 1);
      cleanupRightPanelSurfaces(surfaces);
      useRightPanelStore.getState().closeSurfacesToRight(activeThreadRef, surface.id);
      syncActivePreviewSurface();
    },
    [
      activeThreadRef,
      cleanupRightPanelSurfaces,
      rightPanelState.surfaces,
      syncActivePreviewSurface,
    ],
  );
  const closeAllRightPanelSurfaces = useCallback(() => {
    if (!activeThreadRef) return;
    cleanupRightPanelSurfaces(rightPanelState.surfaces);
    useRightPanelStore.getState().closeAllSurfaces(activeThreadRef);
  }, [activeThreadRef, cleanupRightPanelSurfaces, rightPanelState.surfaces]);
  const copyRightPanelFilePath = useCallback((relativePath: string) => {
    if (typeof window === "undefined" || !navigator.clipboard?.writeText) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: "Failed to copy path",
          description: "Clipboard API unavailable.",
        }),
      );
      return;
    }

    void navigator.clipboard.writeText(relativePath).then(
      () => {
        toastManager.add({
          type: "success",
          title: "Path copied",
          description: relativePath,
        });
      },
      (error) => {
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: "Failed to copy path",
            description: error instanceof Error ? error.message : "An error occurred.",
          }),
        );
      },
    );
  }, []);
  const persistThreadSettingsForNextTurn = useCallback(
    async (input: {
      threadId: ThreadId;
      createdAt: string;
      modelSelection?: ModelSelection;
      runtimeMode: RuntimeMode;
      interactionMode: ProviderInteractionMode;
    }) => {
      if (!serverThread) {
        return;
      }
      const api = readEnvironmentApi(environmentId);
      if (!api) {
        return;
      }

      if (
        input.modelSelection !== undefined &&
        (input.modelSelection.model !== serverThread.modelSelection.model ||
          input.modelSelection.instanceId !== serverThread.modelSelection.instanceId ||
          JSON.stringify(input.modelSelection.options ?? null) !==
            JSON.stringify(serverThread.modelSelection.options ?? null))
      ) {
        await api.orchestration.dispatchCommand({
          type: "thread.meta.update",
          commandId: newCommandId(),
          threadId: input.threadId,
          modelSelection: input.modelSelection,
        });
      }

      if (input.runtimeMode !== serverThread.runtimeMode) {
        await api.orchestration.dispatchCommand({
          type: "thread.runtime-mode.set",
          commandId: newCommandId(),
          threadId: input.threadId,
          runtimeMode: input.runtimeMode,
          createdAt: input.createdAt,
        });
      }

      if (input.interactionMode !== serverThread.interactionMode) {
        await api.orchestration.dispatchCommand({
          type: "thread.interaction-mode.set",
          commandId: newCommandId(),
          threadId: input.threadId,
          interactionMode: input.interactionMode,
          createdAt: input.createdAt,
        });
      }
    },
    [environmentId, serverThread],
  );

  // Scroll helpers — LegendList handles auto-scroll via maintainScrollAtEnd.
  const scrollToEnd = useCallback((animated = false) => {
    legendListRef.current?.scrollToEnd?.({ animated });
  }, []);

  // Debounce *showing* the scroll-to-bottom pill so it doesn't flash during
  // thread switches.  LegendList fires scroll events with isAtEnd=false while
  // initialScrollAtEnd is settling; hiding is always immediate.
  const showScrollDebouncer = useRef(
    new Debouncer(() => setShowScrollToBottom(true), { wait: 150 }),
  );
  const onIsAtEndChange = useCallback((isAtEnd: boolean) => {
    if (isAtEndRef.current === isAtEnd) return;
    isAtEndRef.current = isAtEnd;
    if (isAtEnd) {
      showScrollDebouncer.current.cancel();
      setShowScrollToBottom(false);
    } else {
      showScrollDebouncer.current.maybeExecute();
    }
  }, []);

  useEffect(() => {
    setPullRequestDialogState(null);
    isAtEndRef.current = true;
    showScrollDebouncer.current.cancel();
    setShowScrollToBottom(false);
    if (planSidebarOpenOnNextThreadRef.current) {
      planSidebarOpenOnNextThreadRef.current = false;
      if (activeThreadRef) {
        useRightPanelStore.getState().open(activeThreadRef, "plan");
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- activeThreadRef is reset transitively
  }, [activeThread?.id]);

  // Auto-open the plan sidebar when plan/todo steps arrive for the current turn.
  // Don't auto-open for plans carried over from a previous turn (the user can open manually).
  useEffect(() => {
    if (!autoOpenPlanSidebar) return;
    if (!activePlan) return;
    if (planSidebarOpen) return;
    if (!activeThreadRef || !activeThreadKey) return;
    const latestTurnId = activeLatestTurn?.turnId ?? null;
    if (latestTurnId && activePlan.turnId !== latestTurnId) return;
    const turnKey = activePlan.turnId ?? sidebarProposedPlan?.turnId ?? "__dismissed__";
    // Auto-open each plan/turn at most once per thread, persisted across
    // navigation and reload. After that the panel's open state is the user's
    // call — closing it (via any control) sticks, because we never re-open the
    // same turn. A genuinely new turn re-triggers this one-time auto-open.
    const autoOpenStore = usePlanSidebarAutoOpenStore.getState();
    if (autoOpenStore.openedTurnByThread[activeThreadKey] === turnKey) return;
    autoOpenStore.markAutoOpened(activeThreadKey, turnKey);
    useRightPanelStore.getState().open(activeThreadRef, "plan");
  }, [
    activePlan,
    activeLatestTurn?.turnId,
    activeThreadRef,
    activeThreadKey,
    autoOpenPlanSidebar,
    planSidebarOpen,
    sidebarProposedPlan?.turnId,
  ]);

  useEffect(() => {
    setIsRevertingCheckpoint(false);
  }, [activeThread?.id]);

  useEffect(() => {
    if (!activeThread?.id || terminalUiState.terminalOpen) return;
    const frame = window.requestAnimationFrame(() => {
      focusComposer();
    });
    return () => {
      window.cancelAnimationFrame(frame);
    };
  }, [activeThread?.id, focusComposer, terminalUiState.terminalOpen]);

  useEffect(() => {
    if (!activeThread?.id) return;
    if (activeThread.messages.length === 0) {
      return;
    }
    const serverIds = new Set(activeThread.messages.map((message) => message.id));
    const removedMessages = optimisticUserMessages.filter((message) => serverIds.has(message.id));
    if (removedMessages.length === 0) {
      return;
    }
    const timer = window.setTimeout(() => {
      setOptimisticUserMessages((existing) =>
        existing.filter((message) => !serverIds.has(message.id)),
      );
    }, 0);
    for (const removedMessage of removedMessages) {
      const previewUrls = collectUserMessageBlobPreviewUrls(removedMessage);
      if (previewUrls.length > 0) {
        handoffAttachmentPreviews(removedMessage.id, previewUrls);
        continue;
      }
      revokeUserMessagePreviewUrls(removedMessage);
    }
    return () => {
      window.clearTimeout(timer);
    };
  }, [activeThread?.id, activeThread?.messages, handoffAttachmentPreviews, optimisticUserMessages]);

  useEffect(() => {
    setOptimisticUserMessages((existing) => {
      for (const message of existing) {
        revokeUserMessagePreviewUrls(message);
      }
      return [];
    });
    resetLocalDispatch();
    setExpandedImage(null);
  }, [draftId, resetLocalDispatch, threadId]);

  const closeExpandedImage = useCallback(() => {
    setExpandedImage(null);
  }, []);

  const activeWorktreePath = activeThread?.worktreePath ?? null;
  const derivedEnvMode: DraftThreadEnvMode = resolveEffectiveEnvMode({
    activeWorktreePath,
    hasServerThread: isServerThread,
    draftThreadEnvMode: isLocalDraftThread ? draftThread?.envMode : undefined,
  });
  const canOverrideServerThreadEnvMode = Boolean(
    isServerThread &&
    activeThread &&
    activeThread.messages.length === 0 &&
    activeThread.worktreePath === null &&
    !envLocked,
  );
  const envMode: DraftThreadEnvMode = canOverrideServerThreadEnvMode
    ? (pendingServerThreadEnvMode ?? draftThread?.envMode ?? derivedEnvMode)
    : derivedEnvMode;
  const activeThreadBranch =
    canOverrideServerThreadEnvMode && pendingServerThreadBranch !== undefined
      ? pendingServerThreadBranch
      : (activeThread?.branch ?? null);
  const sendEnvMode = resolveSendEnvMode({
    requestedEnvMode: envMode,
    isGitRepo,
  });
  const multiModelSendBlockReason =
    multiModelSelections !== null && isLocalDraftThread
      ? resolveMultiModelSendBlockReason({
          isGitRepo,
          baseBranch: activeThreadBranch,
          projectCwd: activeProject?.cwd,
        })
      : null;

  useEffect(() => {
    setPendingServerThreadEnvMode(null);
    setPendingServerThreadBranch(undefined);
  }, [activeThread?.id]);

  useEffect(() => {
    if (canOverrideServerThreadEnvMode) {
      return;
    }
    setPendingServerThreadEnvMode(null);
    setPendingServerThreadBranch(undefined);
  }, [canOverrideServerThreadEnvMode]);

  useEffect(() => {
    if (!activeThreadId) {
      setTerminalUiLaunchContext(null);
      return;
    }
    setTerminalUiLaunchContext((current) => {
      if (!current) return current;
      if (current.threadId === activeThreadId) return current;
      return null;
    });
  }, [activeThreadId]);

  useEffect(() => {
    if (!activeThreadId || !activeProjectCwd) {
      return;
    }
    setTerminalUiLaunchContext((current) => {
      if (!current || current.threadId !== activeThreadId) {
        return current;
      }
      const settledCwd = projectScriptCwd({
        project: { cwd: activeProjectCwd },
        worktreePath: activeThreadWorktreePath,
      });
      if (
        settledCwd === current.cwd &&
        (activeThreadWorktreePath ?? null) === current.worktreePath
      ) {
        return null;
      }
      return current;
    });
  }, [activeProjectCwd, activeThreadId, activeThreadWorktreePath]);

  useEffect(() => {
    if (terminalUiState.terminalOpen) {
      return;
    }
    setTerminalUiLaunchContext((current) =>
      current?.threadId === activeThreadId ? null : current,
    );
  }, [activeThreadId, terminalUiState.terminalOpen]);

  useEffect(() => {
    if (!activeThreadKey) return;
    const previous = terminalUiOpenByThreadRef.current[activeThreadKey] ?? false;
    const current = Boolean(terminalUiState.terminalOpen);

    if (!previous && current) {
      terminalUiOpenByThreadRef.current[activeThreadKey] = current;
      setTerminalFocusRequestId((value) => value + 1);
      return;
    } else if (previous && !current) {
      terminalUiOpenByThreadRef.current[activeThreadKey] = current;
      const frame = window.requestAnimationFrame(() => {
        focusComposer();
      });
      return () => {
        window.cancelAnimationFrame(frame);
      };
    }

    terminalUiOpenByThreadRef.current[activeThreadKey] = current;
  }, [activeThreadKey, focusComposer, terminalUiState.terminalOpen]);

  useEffect(() => {
    const handler = (event: globalThis.KeyboardEvent) => {
      if (!activeThreadId || useCommandPaletteStore.getState().open || event.defaultPrevented) {
        return;
      }
      const terminalFocusOwner = getTerminalFocusOwner();
      const shortcutContext = {
        terminalFocus: terminalFocusOwner !== null,
        terminalOpen: Boolean(terminalUiState.terminalOpen),
        modelPickerOpen: composerRef.current?.isModelPickerOpen() ?? false,
      };

      if (
        !shortcutContext.terminalFocus &&
        !shortcutContext.modelPickerOpen &&
        shouldTypeToFocusComposer(event)
      ) {
        if (composerRef.current?.insertTextAtEnd(event.key)) {
          event.preventDefault();
          event.stopPropagation();
          return;
        }
      }

      const command = resolveShortcutCommand(event, keybindings, {
        context: shortcutContext,
      });
      if (!command) return;

      if (command === "terminal.toggle") {
        event.preventDefault();
        event.stopPropagation();
        toggleTerminalVisibility();
        return;
      }

      if (command === "rightPanel.toggle") {
        event.preventDefault();
        event.stopPropagation();
        toggleRightPanel();
        return;
      }

      if (command === "terminal.split") {
        event.preventDefault();
        event.stopPropagation();
        if (terminalFocusOwner === "right-panel") {
          splitPanelTerminal();
          return;
        }
        if (!terminalUiState.terminalOpen) {
          setTerminalOpen(true);
        }
        splitTerminal();
        return;
      }

      if (command === "terminal.splitVertical") {
        event.preventDefault();
        event.stopPropagation();
        if (terminalFocusOwner === "right-panel") {
          splitPanelTerminal("vertical");
          return;
        }
        if (!terminalUiState.terminalOpen) {
          setTerminalOpen(true);
        }
        splitTerminal("vertical");
        return;
      }

      if (command === "terminal.close") {
        event.preventDefault();
        event.stopPropagation();
        if (terminalFocusOwner === "right-panel" && activeRightPanelSurface?.kind === "terminal") {
          closePanelTerminal(activeRightPanelSurface.activeTerminalId);
          return;
        }
        if (!terminalUiState.terminalOpen) return;
        closeTerminal(terminalUiState.activeTerminalId);
        return;
      }

      if (command === "terminal.new") {
        event.preventDefault();
        event.stopPropagation();
        if (terminalFocusOwner === "right-panel") {
          addTerminalSurface();
          return;
        }
        if (!terminalUiState.terminalOpen) {
          setTerminalOpen(true);
        }
        createNewTerminal();
        return;
      }

      if (command === "diff.toggle") {
        event.preventDefault();
        event.stopPropagation();
        onToggleDiff();
        return;
      }

      if (command === "chat.find") {
        event.preventDefault();
        event.stopPropagation();
        setTimelineFindOpen(true);
        setTimelineFindFocusRequest((request) => request + 1);
        return;
      }

      if (command === "modelPicker.toggle") {
        event.preventDefault();
        event.stopPropagation();
        composerRef.current?.toggleModelPicker();
        return;
      }

      const scriptId = projectScriptIdFromCommand(command);
      if (!scriptId || !activeProject) return;
      const script = activeProject.scripts.find((entry) => entry.id === scriptId);
      if (!script) return;
      event.preventDefault();
      event.stopPropagation();
      void runProjectScript(script);
    };
    window.addEventListener("keydown", handler, true);
    return () => window.removeEventListener("keydown", handler, true);
  }, [
    activeRightPanelSurface,
    activeProject,
    addTerminalSurface,
    terminalUiState.terminalOpen,
    terminalUiState.activeTerminalId,
    activeThreadId,
    closePanelTerminal,
    closeTerminal,
    createNewTerminal,
    setTerminalOpen,
    runProjectScript,
    splitTerminal,
    splitPanelTerminal,
    keybindings,
    onToggleDiff,
    toggleRightPanel,
    toggleTerminalVisibility,
    composerRef,
  ]);

  const onRevertToTurnCount = useCallback(
    async (turnCount: number) => {
      const api = readEnvironmentApi(environmentId);
      const localApi = readLocalApi();
      if (!api || !localApi || !activeThread || isRevertingCheckpoint) return;

      if (activeEnvironmentUnavailable && activeEnvironmentUnavailableLabel) {
        setThreadError(
          activeThread.id,
          `Reconnect ${activeEnvironmentUnavailableLabel} before reverting checkpoints.`,
        );
        return;
      }
      if (phase === "running" || isSendBusy || isConnecting) {
        setThreadError(activeThread.id, "Interrupt the current turn before reverting checkpoints.");
        return;
      }
      const confirmed = await localApi.dialogs.confirm(
        [
          `Revert this thread to checkpoint ${turnCount}?`,
          "This will discard newer messages and turn diffs in this thread.",
          "This action cannot be undone.",
        ].join("\n"),
      );
      if (!confirmed) {
        return;
      }

      setIsRevertingCheckpoint(true);
      setThreadError(activeThread.id, null);
      try {
        await api.orchestration.dispatchCommand({
          type: "thread.checkpoint.revert",
          commandId: newCommandId(),
          threadId: activeThread.id,
          turnCount,
          createdAt: new Date().toISOString(),
        });
      } catch (err) {
        setThreadError(
          activeThread.id,
          err instanceof Error ? err.message : "Failed to revert thread state.",
        );
      }
      setIsRevertingCheckpoint(false);
    },
    [
      activeThread,
      activeEnvironmentUnavailable,
      activeEnvironmentUnavailableLabel,
      environmentId,
      isConnecting,
      isRevertingCheckpoint,
      isSendBusy,
      phase,
      setThreadError,
    ],
  );

  const isComposerEmpty = () => {
    const draft = useComposerDraftStore.getState().getComposerDraft(composerDraftTarget);
    return (
      promptRef.current.length === 0 &&
      composerImagesRef.current.length === 0 &&
      composerTerminalContextsRef.current.length === 0 &&
      composerElementContextsRef.current.length === 0 &&
      (draft?.previewAnnotations.length ?? 0) === 0 &&
      (draft?.reviewComments.length ?? 0) === 0
    );
  };

  /** Puts a failed send's contents back into the composer. */
  const writeComposerSnapshot = (snapshot: ComposerSendSnapshot) => {
    promptRef.current = snapshot.prompt;
    const retryComposerImages = snapshot.images.map(cloneComposerImageForRetry);
    composerImagesRef.current = retryComposerImages;
    composerTerminalContextsRef.current = snapshot.terminalContexts;
    composerElementContextsRef.current = snapshot.elementContexts;
    setComposerDraftPrompt(composerDraftTarget, snapshot.prompt);
    addComposerDraftImages(composerDraftTarget, retryComposerImages);
    setComposerDraftTerminalContexts(composerDraftTarget, snapshot.terminalContexts);
    setComposerDraftElementContexts(composerDraftTarget, snapshot.elementContexts);
    setComposerDraftPreviewAnnotations(composerDraftTarget, snapshot.previewAnnotations);
    setComposerDraftReviewComments(composerDraftTarget, snapshot.reviewComments);
    composerRef.current?.resetCursorState({
      cursor: collapseExpandedComposerCursor(snapshot.prompt, snapshot.prompt.length),
      prompt: snapshot.prompt,
      detectTrigger: true,
    });
  };

  /**
   * A new-thread draft with several models picked: one thread per model, each
   * in its own new worktree, while the user stays on the cleared draft.
   */
  const sendMultiModelDraft = async (input: {
    readonly draftId: DraftId;
    readonly threadId: ThreadId;
    readonly project: NonNullable<typeof activeProject>;
    readonly snapshot: ComposerSendSnapshot;
    readonly trimmedPrompt: string;
    readonly selectedModelSelection: ModelSelection;
    readonly selections: ReadonlyArray<ModelSelection>;
  }) => {
    const blockReason = resolveMultiModelSendBlockReason({
      isGitRepo,
      baseBranch: activeThreadBranch,
      projectCwd: input.project.cwd,
    });
    if (blockReason !== null || !activeThreadBranch || !input.project.cwd) {
      setThreadError(input.threadId, blockReason);
      return;
    }
    const { snapshot } = input;
    const selectedKey = multiModelSelectionKey(input.selectedModelSelection);
    sendInFlightRef.current = true;
    beginLocalDispatch({ preparingWorktree: true });
    try {
      await sendToMultipleModels({
        environmentId,
        draftId: input.draftId,
        projectId: input.project.id,
        projectCwd: input.project.cwd,
        baseBranch: activeThreadBranch,
        // The composer's own pick carries its live traits (effort and the like).
        selections: input.selections.map((selection) =>
          multiModelSelectionKey(selection) === selectedKey
            ? input.selectedModelSelection
            : selection,
        ),
        entries: providerInstanceEntries,
        messageText: buildComposerMessageText(snapshot),
        titleSeed: deriveTurnTitleSeed({ trimmedPrompt: input.trimmedPrompt, ...snapshot }),
        images: snapshot.images,
        runtimeMode,
        interactionMode,
        setError: (error) => setThreadError(input.threadId, error),
        clearComposer: () => {
          promptRef.current = "";
          clearComposerDraftContent(composerDraftTarget);
          composerRef.current?.resetCursorState();
        },
        restoreComposer: () => {
          if (isComposerEmpty()) writeComposerSnapshot(snapshot);
        },
        selectSingleModel: (instanceId, model) =>
          onProviderModelSelect(instanceId, model, { focusComposer: false }),
      });
    } finally {
      sendInFlightRef.current = false;
      resetLocalDispatch();
    }
  };

  const onSend = async (
    e?: { preventDefault: () => void },
    behavior: "queue" | "steer" = "queue",
  ) => {
    e?.preventDefault();
    const api = readEnvironmentApi(environmentId);
    if (
      !api ||
      !activeThread ||
      isSendBusy ||
      isConnecting ||
      activeEnvironmentUnavailable ||
      sendInFlightRef.current
    )
      return;

    const sendCtx = composerRef.current?.getSendContext();
    if (!sendCtx) return;
    const {
      images: composerImages,
      terminalContexts: composerTerminalContexts,
      elementContexts: composerElementContexts,
      previewAnnotations: composerPreviewAnnotations,
      reviewComments: composerReviewComments,
      selectedProvider: ctxSelectedProvider,
      selectedModel: ctxSelectedModel,
      selectedProviderModels: ctxSelectedProviderModels,
      selectedPromptEffort: ctxSelectedPromptEffort,
      selectedModelSelection: ctxSelectedModelSelection,
    } = sendCtx;
    const promptForSend = promptRef.current;
    const {
      trimmedPrompt: trimmed,
      sendableTerminalContexts: sendableComposerTerminalContexts,
      expiredTerminalContextCount,
      hasSendableContent,
    } = deriveComposerSendState({
      prompt: promptForSend,
      imageCount: composerImages.length,
      terminalContexts: composerTerminalContexts,
      elementContextCount:
        composerElementContexts.length +
        composerPreviewAnnotations.length +
        composerReviewComments.length,
    });
    if (showPlanFollowUpPrompt && activeProposedPlan) {
      const followUp = resolvePlanFollowUpSubmission({
        draftText: trimmed,
        planMarkdown: activeProposedPlan.planMarkdown,
      });
      promptRef.current = "";
      clearComposerDraftContent(composerDraftTarget);
      composerRef.current?.resetCursorState();
      await onSubmitPlanFollowUp({
        text: followUp.text,
        interactionMode: followUp.interactionMode,
      });
      return;
    }
    const isStandaloneCommandCandidate =
      composerImages.length === 0 &&
      sendableComposerTerminalContexts.length === 0 &&
      composerElementContexts.length === 0 &&
      composerPreviewAnnotations.length === 0 &&
      composerReviewComments.length === 0;
    const standaloneSlashCommand = isStandaloneCommandCandidate
      ? parseStandaloneComposerSlashCommand(trimmed)
      : null;
    if (standaloneSlashCommand) {
      handleInteractionModeChange(standaloneSlashCommand);
      promptRef.current = "";
      clearComposerDraftContent(composerDraftTarget);
      composerRef.current?.resetCursorState();
      return;
    }
    // `/model` and `/usage` are local UI, never prompts. The composer menu
    // dispatches them while its trigger is live, but the trigger dies as soon
    // as the token is no longer a bare `/word` — typing `/usage` then a space
    // leaves the text with no menu to catch it, and this send would post the
    // literal command to the agent.
    const standaloneUiSurfaceCommand = isStandaloneCommandCandidate
      ? parseStandaloneComposerUiSurfaceCommand(trimmed)
      : null;
    if (standaloneUiSurfaceCommand) {
      if (standaloneUiSurfaceCommand === "model") {
        composerRef.current?.openModelPicker();
      } else {
        composerRef.current?.openUsageDialog();
      }
      promptRef.current = "";
      clearComposerDraftContent(composerDraftTarget);
      composerRef.current?.resetCursorState();
      return;
    }
    if (trimmed === "/council") {
      toastManager.add({ type: "info", title: "Add a question after /council" });
      return;
    }
    // `/side <question>` asks in a side chat beside this conversation; the
    // main agent never sees it.
    const sideChatCommand = parseSideChatCommand(trimmed);
    if (sideChatCommand) {
      if (!isStandaloneCommandCandidate) {
        toastManager.add(
          stackedThreadToast({
            type: "warning",
            title: "A side chat takes text only",
            description: "Remove the attachments, or send without /side.",
          }),
        );
        return;
      }
      if (!startSideChat(sideChatCommand.prompt)) return;
      promptRef.current = "";
      clearComposerDraftContent(composerDraftTarget);
      composerRef.current?.resetCursorState();
      return;
    }
    if (!hasSendableContent) {
      if (expiredTerminalContextCount > 0) {
        const toastCopy = buildExpiredTerminalContextToastCopy(
          expiredTerminalContextCount,
          "empty",
        );
        toastManager.add(
          stackedThreadToast({
            type: "warning",
            title: toastCopy.title,
            description: toastCopy.description,
          }),
        );
      }
      return;
    }
    if (!activeProject) return;
    const threadIdForSend = activeThread.id;
    if (multiModelSelections && isLocalDraftThread && draftId) {
      await sendMultiModelDraft({
        draftId,
        threadId: threadIdForSend,
        project: activeProject,
        trimmedPrompt: trimmed,
        snapshot: {
          prompt: promptForSend,
          images: [...composerImages],
          terminalContexts: [...sendableComposerTerminalContexts],
          elementContexts: [...composerElementContexts],
          previewAnnotations: [...composerPreviewAnnotations],
          reviewComments: [...composerReviewComments],
        },
        selectedModelSelection: ctxSelectedModelSelection,
        selections: multiModelSelections,
      });
      return;
    }
    const isFirstMessage = !isServerThread || activeThread.messages.length === 0;
    const baseBranchForWorktree =
      isFirstMessage && sendEnvMode === "worktree" && !activeThread.worktreePath
        ? activeThreadBranch
        : null;

    // In worktree mode, require an explicit base branch so we don't silently
    // fall back to local execution when branch selection is missing.
    const shouldCreateWorktree =
      isFirstMessage && sendEnvMode === "worktree" && !activeThread.worktreePath;
    if (shouldCreateWorktree && !activeThreadBranch) {
      setThreadError(threadIdForSend, "Select a base branch before sending in New worktree mode.");
      return;
    }

    sendInFlightRef.current = true;

    const composerImagesSnapshot = [...composerImages];
    const composerTerminalContextsSnapshot = [...sendableComposerTerminalContexts];
    const composerElementContextsSnapshot = [...composerElementContexts];
    const composerPreviewAnnotationsSnapshot = [...composerPreviewAnnotations];
    const composerReviewCommentsSnapshot: ReviewCommentContext[] = [...composerReviewComments];
    const messageTextForSend = buildComposerMessageText({
      prompt: promptForSend,
      terminalContexts: composerTerminalContextsSnapshot,
      elementContexts: composerElementContextsSnapshot,
      previewAnnotations: composerPreviewAnnotationsSnapshot,
      reviewComments: composerReviewCommentsSnapshot,
    });
    const messageIdForSend = newMessageId();
    const messageCreatedAt = new Date().toISOString();
    const outgoingMessageText = formatOutgoingPrompt({
      provider: ctxSelectedProvider,
      model: ctxSelectedModel,
      models: ctxSelectedProviderModels,
      effort: ctxSelectedPromptEffort,
      text: messageTextForSend || IMAGE_ONLY_BOOTSTRAP_PROMPT,
    });
    const turnAttachmentsPromise = Promise.all(
      composerImagesSnapshot.map(async (image) => ({
        type: image.type,
        name: image.name,
        mimeType: image.mimeType,
        sizeBytes: image.sizeBytes,
        dataUrl: await readFileAsDataUrl(image.file),
      })),
    );
    const optimisticAttachments = composerImagesSnapshot.map((image) => ({
      type: image.type,
      id: image.id,
      name: image.name,
      mimeType: image.mimeType,
      sizeBytes: image.sizeBytes,
      previewUrl: image.previewUrl,
    }));
    if (phase === "running" && behavior === "queue") {
      try {
        const turnAttachments = await turnAttachmentsPromise;
        useQueuedTurnStore.getState().enqueue({
          id: String(messageIdForSend),
          threadRef: scopeThreadRef(activeThread.environmentId, threadIdForSend),
          displayText: trimmed || (turnAttachments.length > 0 ? "Attachment" : messageTextForSend),
          status: "queued",
          error: null,
          command: {
            type: "thread.turn.start",
            commandId: newCommandId(),
            threadId: threadIdForSend,
            message: {
              messageId: messageIdForSend,
              role: "user",
              text: outgoingMessageText,
              attachments: turnAttachments,
            },
            modelSelection: ctxSelectedModelSelection,
            runtimeMode,
            interactionMode,
            createdAt: messageCreatedAt,
          },
        });
        setThreadError(threadIdForSend, null);
        promptRef.current = "";
        clearComposerDraftContent(composerDraftTarget);
        composerRef.current?.resetCursorState();
      } catch (error) {
        setThreadError(
          threadIdForSend,
          error instanceof Error ? error.message : "Failed to queue message.",
        );
      } finally {
        sendInFlightRef.current = false;
      }
      return;
    }

    beginLocalDispatch({ preparingWorktree: Boolean(baseBranchForWorktree) });
    // Scroll to the current end *before* adding the optimistic message.
    // This sets LegendList's internal isAtEnd=true so maintainScrollAtEnd
    // automatically pins to the new item when the data changes.
    isAtEndRef.current = true;
    showScrollDebouncer.current.cancel();
    setShowScrollToBottom(false);
    await legendListRef.current?.scrollToEnd?.({ animated: false });

    setOptimisticUserMessages((existing) => [
      ...existing,
      {
        id: messageIdForSend,
        role: "user",
        text: outgoingMessageText,
        ...(optimisticAttachments.length > 0 ? { attachments: optimisticAttachments } : {}),
        createdAt: messageCreatedAt,
        streaming: false,
      },
    ]);

    setThreadError(threadIdForSend, null);
    if (expiredTerminalContextCount > 0) {
      const toastCopy = buildExpiredTerminalContextToastCopy(
        expiredTerminalContextCount,
        "omitted",
      );
      toastManager.add(
        stackedThreadToast({
          type: "warning",
          title: toastCopy.title,
          description: toastCopy.description,
        }),
      );
    }
    promptRef.current = "";
    clearComposerDraftContent(composerDraftTarget);
    composerRef.current?.resetCursorState();

    let turnStartSucceeded = false;
    // Holds the fully built command so a connection failure can hand it to the
    // queue instead of unwinding the send back into the composer.
    const requeueCommandRef: { current: QueuedTurn["command"] | null } = { current: null };
    await (async () => {
      const title = truncate(
        deriveTurnTitleSeed({
          trimmedPrompt: trimmed,
          images: composerImagesSnapshot,
          terminalContexts: composerTerminalContextsSnapshot,
          elementContexts: composerElementContextsSnapshot,
        }),
      );
      // No code-constant tail: starting on a model nobody chose is how a
      // retired one kept being sent. With nothing to start on, say so and keep
      // the message in the composer.
      const threadCreateModel = ctxSelectedModel || activeProject.defaultModelSelection?.model;
      if (!threadCreateModel) {
        throw new Error(
          "No model is available to start this conversation on. Pick one in the composer, or check that a provider is enabled and signed in.",
        );
      }
      const threadCreateModelSelection = createModelSelection(
        ctxSelectedModelSelection.instanceId,
        threadCreateModel,
        ctxSelectedModelSelection.options,
      );

      // Auto-title from first message
      if (isFirstMessage && isServerThread) {
        await api.orchestration.dispatchCommand({
          type: "thread.meta.update",
          commandId: newCommandId(),
          threadId: threadIdForSend,
          title,
        });
      }

      if (isServerThread) {
        await persistThreadSettingsForNextTurn({
          threadId: threadIdForSend,
          createdAt: messageCreatedAt,
          ...(ctxSelectedModel ? { modelSelection: ctxSelectedModelSelection } : {}),
          runtimeMode,
          interactionMode,
        });
      }

      const turnAttachments = await turnAttachmentsPromise;
      const bootstrap =
        isLocalDraftThread || baseBranchForWorktree
          ? {
              ...(isLocalDraftThread
                ? {
                    createThread: {
                      projectId: activeProject.id,
                      title,
                      modelSelection: threadCreateModelSelection,
                      runtimeMode,
                      interactionMode,
                      branch: activeThreadBranch,
                      worktreePath: activeThread.worktreePath,
                      createdAt: activeThread.createdAt,
                    },
                  }
                : {}),
              ...(baseBranchForWorktree
                ? {
                    prepareWorktree: {
                      projectCwd: activeProject.cwd,
                      baseBranch: baseBranchForWorktree,
                      branch: buildTemporaryWorktreeBranchName(randomHex),
                    },
                    runSetupScript: true,
                  }
                : {}),
            }
          : undefined;
      beginLocalDispatch({ preparingWorktree: false });
      const turnStartCommand = {
        type: "thread.turn.start",
        commandId: newCommandId(),
        threadId: threadIdForSend,
        message: {
          messageId: messageIdForSend,
          role: "user",
          text: outgoingMessageText,
          attachments: turnAttachments,
        },
        modelSelection: ctxSelectedModelSelection,
        titleSeed: title,
        runtimeMode,
        interactionMode,
        ...(bootstrap ? { bootstrap } : {}),
        createdAt: messageCreatedAt,
      } as const;
      requeueCommandRef.current = turnStartCommand;
      await api.orchestration.dispatchCommand(turnStartCommand);
      turnStartSucceeded = true;
    })().catch(async (err: unknown) => {
      // A send that failed because the connection was down is not the user's
      // problem to re-do. Park it in the same queue that holds messages typed
      // while the agent is busy: it stays visible in the thread, retries by
      // itself once the socket is back, and can be resent by hand if it does
      // end up failing for a real reason.
      const queuedCommand = requeueCommandRef.current;
      if (!turnStartSucceeded && queuedCommand && isTransportConnectionError(err)) {
        setOptimisticUserMessages((existing) => {
          const removed = existing.filter((message) => message.id === messageIdForSend);
          for (const message of removed) {
            revokeUserMessagePreviewUrls(message);
          }
          const next = existing.filter((message) => message.id !== messageIdForSend);
          return next.length === existing.length ? existing : next;
        });
        useQueuedTurnStore.getState().enqueue({
          id: String(messageIdForSend),
          threadRef: scopeThreadRef(activeThread.environmentId, threadIdForSend),
          displayText:
            trimmed ||
            (queuedCommand.message.attachments.length > 0 ? "Attachment" : messageTextForSend),
          status: "queued",
          error: null,
          command: queuedCommand,
        });
        setThreadError(threadIdForSend, null);
        return;
      }
      if (!turnStartSucceeded && isComposerEmpty()) {
        setOptimisticUserMessages((existing) => {
          const removed = existing.filter((message) => message.id === messageIdForSend);
          for (const message of removed) {
            revokeUserMessagePreviewUrls(message);
          }
          const next = existing.filter((message) => message.id !== messageIdForSend);
          return next.length === existing.length ? existing : next;
        });
        writeComposerSnapshot({
          prompt: promptForSend,
          images: composerImagesSnapshot,
          terminalContexts: composerTerminalContextsSnapshot,
          elementContexts: composerElementContextsSnapshot,
          previewAnnotations: composerPreviewAnnotationsSnapshot,
          reviewComments: composerReviewCommentsSnapshot,
        });
      }
      setThreadError(
        threadIdForSend,
        err instanceof Error ? err.message : "Failed to send message.",
      );
    });
    sendInFlightRef.current = false;
    if (!turnStartSucceeded) {
      resetLocalDispatch();
    }
  };

  const onInterrupt = async () => {
    const api = readEnvironmentApi(environmentId);
    if (!api || !activeThread) return;
    const threadId = activeThread.id;
    setStoppingThreadId(threadId);
    try {
      await api.orchestration.dispatchCommand({
        type: "thread.turn.interrupt",
        commandId: newCommandId(),
        threadId,
        createdAt: new Date().toISOString(),
      });
    } catch (err) {
      setStoppingThreadId((current) => (current === threadId ? null : current));
      setThreadError(
        threadId,
        `Stop did not reach the server: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  };

  const onRespondToApproval = useCallback(
    async (requestId: ApprovalRequestId, decision: ProviderApprovalDecision) => {
      const api = readEnvironmentApi(environmentId);
      if (!api || !activeThreadId) return;

      setRespondingRequestIds((existing) =>
        existing.includes(requestId) ? existing : [...existing, requestId],
      );
      await api.orchestration
        .dispatchCommand({
          type: "thread.approval.respond",
          commandId: newCommandId(),
          threadId: activeThreadId,
          requestId,
          decision,
          createdAt: new Date().toISOString(),
        })
        .catch((err: unknown) => {
          setThreadError(
            activeThreadId,
            err instanceof Error ? err.message : "Failed to submit approval decision.",
          );
        });
      setRespondingRequestIds((existing) => existing.filter((id) => id !== requestId));
    },
    [activeThreadId, environmentId, setThreadError],
  );

  const onDismissPendingInputs = useCallback(
    async (requests: typeof pendingUserInputs, stop = false) => {
      const api = readEnvironmentApi(environmentId);
      const first = requests[0];
      if (!api || !activeThreadId || !first) return;
      const count = requests.reduce((sum, request) => sum + request.questions.length, 0);
      if (
        (stop || count > 1) &&
        !(await readLocalApi()?.dialogs.confirm(
          stop
            ? `Stop the current turn and cancel ${count} pending questions without sending answers? This cannot undo completed work.`
            : `Cancel ${count} questions in ${requests.length === 1 ? "this request" : "these " + requests.length + " requests"}? No answers will be sent. New requests and running work will continue.`,
        ))
      )
        return;
      const requestIds: [ApprovalRequestId, ...ApprovalRequestId[]] = [
        first.requestId,
        ...requests.slice(1).map((request) => request.requestId),
      ];
      setRespondingUserInputRequestIds((existing) => [...existing, ...requestIds]);
      try {
        if (stop)
          await api.orchestration.dispatchCommand({
            type: "thread.turn.interrupt",
            commandId: newCommandId(),
            threadId: activeThreadId,
            ...(activeThread?.session?.activeTurnId
              ? { turnId: activeThread.session.activeTurnId }
              : {}),
            createdAt: new Date().toISOString(),
          });
        await api.orchestration.dispatchCommand({
          type: "thread.user-input.dismiss",
          commandId: newCommandId(),
          threadId: activeThreadId,
          requestIds,
        });
        for (const id of requestIds) clearPendingUserInputDraft(id);
      } catch (error) {
        setThreadError(
          activeThreadId,
          error instanceof Error ? error.message : "Could not cancel questions.",
        );
      } finally {
        setRespondingUserInputRequestIds((existing) =>
          existing.filter((id) => !requestIds.includes(id)),
        );
      }
    },
    [
      activeThread?.session?.activeTurnId,
      activeThreadId,
      clearPendingUserInputDraft,
      environmentId,
      setThreadError,
    ],
  );

  const onRespondToUserInput = useCallback(
    async (requestId: ApprovalRequestId, answers: Record<string, unknown>) => {
      const api = readEnvironmentApi(environmentId);
      if (!api || !activeThreadId) return;

      setRespondingUserInputRequestIds((existing) =>
        existing.includes(requestId) ? existing : [...existing, requestId],
      );
      let submitted = true;
      await api.orchestration
        .dispatchCommand({
          type: "thread.user-input.respond",
          commandId: newCommandId(),
          threadId: activeThreadId,
          requestId,
          answers,
          createdAt: new Date().toISOString(),
        })
        .catch((err: unknown) => {
          submitted = false;
          setThreadError(
            activeThreadId,
            err instanceof Error ? err.message : "Failed to submit user input.",
          );
        });
      // Keep the draft on failure — it is the only copy of what was typed.
      if (submitted) {
        clearPendingUserInputDraft(requestId);
      }
      setRespondingUserInputRequestIds((existing) => existing.filter((id) => id !== requestId));
    },
    [activeThreadId, clearPendingUserInputDraft, environmentId, setThreadError],
  );

  const setActivePendingUserInputQuestionIndex = useCallback(
    (nextQuestionIndex: number) => {
      if (!activePendingUserInput) {
        return;
      }
      setPendingUserInputDraftQuestionIndex(activePendingUserInput.requestId, nextQuestionIndex);
    },
    [activePendingUserInput, setPendingUserInputDraftQuestionIndex],
  );

  const onSelectActivePendingUserInputOption = useCallback(
    (questionId: string, optionLabel: string) => {
      if (!activePendingUserInput) {
        return;
      }
      const question =
        (activePendingProgress?.activeQuestion?.id === questionId
          ? activePendingProgress.activeQuestion
          : undefined) ?? activePendingUserInput.questions.find((entry) => entry.id === questionId);
      if (!question) {
        return;
      }

      // Passing the on-screen index pins it, so picking never jumps the card
      // to the next question.
      updatePendingUserInputDraftAnswer(
        activePendingUserInput.requestId,
        questionId,
        (existing) => togglePendingUserInputOptionSelection(question, existing, optionLabel),
        activePendingQuestionIndex,
      );
    },
    [
      activePendingProgress,
      activePendingUserInput,
      activePendingQuestionIndex,
      updatePendingUserInputDraftAnswer,
    ],
  );
  const onChangeActivePendingUserInputCustomAnswer = useCallback(
    (questionId: string, value: string) => {
      if (activePendingUserInput)
        updatePendingUserInputDraftAnswer(
          activePendingUserInput.requestId,
          questionId,
          (existing) => setPendingUserInputCustomAnswer(existing, value),
          activePendingQuestionIndex,
        );
    },
    [activePendingUserInput, activePendingQuestionIndex, updatePendingUserInputDraftAnswer],
  );
  const onPartialAnswers = async () => {
    if (activePendingUserInput?.responseMode !== "message") return;
    const answers = partialAnswers(activePendingUserInput.questions, activePendingDraftAnswers);
    if (
      answers &&
      (await readLocalApi()?.dialogs.confirm(
        "Send your answers and mark unanswered questions as skipped? This closes the request.",
      ))
    )
      await onRespondToUserInput(activePendingUserInput.requestId, answers);
  };
  const onAdvanceActivePendingUserInput = useCallback(() => {
    if (!activePendingUserInput || !activePendingProgress) {
      return;
    }
    // Skipping is a separate action available only to asynchronous requests.
    if (!activePendingProgress.canAdvance) {
      return;
    }
    if (activePendingProgress.isLastQuestion) {
      if (activePendingResolvedAnswers) {
        void onRespondToUserInput(activePendingUserInput.requestId, activePendingResolvedAnswers);
      }
      return;
    }
    setActivePendingUserInputQuestionIndex(activePendingProgress.questionIndex + 1);
  }, [
    activePendingProgress,
    activePendingResolvedAnswers,
    activePendingUserInput,
    onRespondToUserInput,
    setActivePendingUserInputQuestionIndex,
  ]);

  const onPreviousActivePendingUserInputQuestion = useCallback(() => {
    if (!activePendingProgress) {
      return;
    }
    setActivePendingUserInputQuestionIndex(Math.max(activePendingProgress.questionIndex - 1, 0));
  }, [activePendingProgress, setActivePendingUserInputQuestionIndex]);

  const onSubmitPlanFollowUp = useCallback(
    async ({
      text,
      interactionMode: nextInteractionMode,
    }: {
      text: string;
      interactionMode: "default" | "plan";
    }) => {
      const api = readEnvironmentApi(environmentId);
      if (
        !api ||
        !activeThread ||
        !isServerThread ||
        isSendBusy ||
        isConnecting ||
        sendInFlightRef.current
      ) {
        return;
      }

      const trimmed = text.trim();
      if (!trimmed) {
        return;
      }

      const sendCtx = composerRef.current?.getSendContext();
      if (!sendCtx) {
        return;
      }
      const {
        selectedProvider: ctxSelectedProvider,
        selectedModel: ctxSelectedModel,
        selectedProviderModels: ctxSelectedProviderModels,
        selectedPromptEffort: ctxSelectedPromptEffort,
        selectedModelSelection: ctxSelectedModelSelection,
      } = sendCtx;

      const threadIdForSend = activeThread.id;
      const messageIdForSend = newMessageId();
      const messageCreatedAt = new Date().toISOString();
      const outgoingMessageText = formatOutgoingPrompt({
        provider: ctxSelectedProvider,
        model: ctxSelectedModel,
        models: ctxSelectedProviderModels,
        effort: ctxSelectedPromptEffort,
        text: trimmed,
      });

      sendInFlightRef.current = true;
      beginLocalDispatch({ preparingWorktree: false });
      setThreadError(threadIdForSend, null);

      // Scroll to the current end *before* adding the optimistic message.
      isAtEndRef.current = true;
      showScrollDebouncer.current.cancel();
      setShowScrollToBottom(false);
      await legendListRef.current?.scrollToEnd?.({ animated: false });

      setOptimisticUserMessages((existing) => [
        ...existing,
        {
          id: messageIdForSend,
          role: "user",
          text: outgoingMessageText,
          createdAt: messageCreatedAt,
          streaming: false,
        },
      ]);

      try {
        await persistThreadSettingsForNextTurn({
          threadId: threadIdForSend,
          createdAt: messageCreatedAt,
          modelSelection: ctxSelectedModelSelection,
          runtimeMode,
          interactionMode: nextInteractionMode,
        });

        // Keep the mode toggle and plan-follow-up banner in sync immediately
        // while the same-thread implementation turn is starting.
        setComposerDraftInteractionMode(
          scopeThreadRef(activeThread.environmentId, threadIdForSend),
          nextInteractionMode,
        );

        await api.orchestration.dispatchCommand({
          type: "thread.turn.start",
          commandId: newCommandId(),
          threadId: threadIdForSend,
          message: {
            messageId: messageIdForSend,
            role: "user",
            text: outgoingMessageText,
            attachments: [],
          },
          modelSelection: ctxSelectedModelSelection,
          titleSeed: activeThread.title,
          runtimeMode,
          interactionMode: nextInteractionMode,
          ...(nextInteractionMode === "default" && activeProposedPlan
            ? {
                sourceProposedPlan: {
                  threadId: activeThread.id,
                  planId: activeProposedPlan.id,
                },
              }
            : {}),
          createdAt: messageCreatedAt,
        });
        // Optimistically open the plan sidebar when implementing (not refining).
        // "default" mode here means the agent is executing the plan, which produces
        // step-tracking activities that the sidebar will display.
        if (nextInteractionMode === "default" && autoOpenPlanSidebar) {
          if (activeThreadRef) {
            useRightPanelStore.getState().open(activeThreadRef, "plan");
          }
        }
        sendInFlightRef.current = false;
      } catch (err) {
        setOptimisticUserMessages((existing) =>
          existing.filter((message) => message.id !== messageIdForSend),
        );
        setThreadError(
          threadIdForSend,
          err instanceof Error ? err.message : "Failed to send plan follow-up.",
        );
        sendInFlightRef.current = false;
        resetLocalDispatch();
      }
    },
    [
      activeThread,
      activeProposedPlan,
      beginLocalDispatch,
      isConnecting,
      isSendBusy,
      isServerThread,
      persistThreadSettingsForNextTurn,
      resetLocalDispatch,
      runtimeMode,
      setComposerDraftInteractionMode,
      setThreadError,
      autoOpenPlanSidebar,
      environmentId,
      composerRef,
    ],
  );

  const onImplementPlanInNewThread = useCallback(async () => {
    const api = readEnvironmentApi(environmentId);
    if (
      !api ||
      !activeThread ||
      !activeProject ||
      !activeProposedPlan ||
      !isServerThread ||
      isSendBusy ||
      isConnecting ||
      activeEnvironmentUnavailable ||
      sendInFlightRef.current
    ) {
      return;
    }

    const sendCtx = composerRef.current?.getSendContext();
    if (!sendCtx) {
      return;
    }
    const {
      selectedProvider: ctxSelectedProvider,
      selectedModel: ctxSelectedModel,
      selectedProviderModels: ctxSelectedProviderModels,
      selectedPromptEffort: ctxSelectedPromptEffort,
      selectedModelSelection: ctxSelectedModelSelection,
    } = sendCtx;

    const createdAt = new Date().toISOString();
    const nextThreadId = newThreadId();
    const planMarkdown = activeProposedPlan.planMarkdown;
    const implementationPrompt = buildPlanImplementationPrompt(planMarkdown);
    const outgoingImplementationPrompt = formatOutgoingPrompt({
      provider: ctxSelectedProvider,
      model: ctxSelectedModel,
      models: ctxSelectedProviderModels,
      effort: ctxSelectedPromptEffort,
      text: implementationPrompt,
    });
    const nextThreadTitle = truncate(buildPlanImplementationThreadTitle(planMarkdown));
    const nextThreadModelSelection: ModelSelection = ctxSelectedModelSelection;

    sendInFlightRef.current = true;
    beginLocalDispatch({ preparingWorktree: false });
    const finish = () => {
      sendInFlightRef.current = false;
      resetLocalDispatch();
    };

    await api.orchestration
      .dispatchCommand({
        type: "thread.create",
        commandId: newCommandId(),
        threadId: nextThreadId,
        projectId: activeProject.id,
        title: nextThreadTitle,
        modelSelection: nextThreadModelSelection,
        runtimeMode,
        interactionMode: "default",
        branch: activeThreadBranch,
        worktreePath: activeThread.worktreePath,
        createdAt,
      })
      .then(() => {
        return api.orchestration.dispatchCommand({
          type: "thread.turn.start",
          commandId: newCommandId(),
          threadId: nextThreadId,
          message: {
            messageId: newMessageId(),
            role: "user",
            text: outgoingImplementationPrompt,
            attachments: [],
          },
          modelSelection: ctxSelectedModelSelection,
          titleSeed: nextThreadTitle,
          runtimeMode,
          interactionMode: "default",
          sourceProposedPlan: {
            threadId: activeThread.id,
            planId: activeProposedPlan.id,
          },
          createdAt,
        });
      })
      .then(() => {
        return waitForStartedServerThread(scopeThreadRef(activeThread.environmentId, nextThreadId));
      })
      .then(() => {
        // Signal that the plan sidebar should open on the new thread when enabled.
        planSidebarOpenOnNextThreadRef.current = autoOpenPlanSidebar;
        return navigate({
          to: "/$environmentId/$threadId",
          params: {
            environmentId: activeThread.environmentId,
            threadId: nextThreadId,
          },
        });
      })
      .catch(async (err: unknown) => {
        await api.orchestration
          .dispatchCommand({
            type: "thread.delete",
            commandId: newCommandId(),
            threadId: nextThreadId,
          })
          .catch(() => undefined);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: "Could not start implementation thread",
            description:
              err instanceof Error
                ? err.message
                : "An error occurred while creating the new thread.",
          }),
        );
      })
      .then(finish, finish);
  }, [
    activeProject,
    activeProposedPlan,
    activeThreadBranch,
    activeThread,
    beginLocalDispatch,
    activeEnvironmentUnavailable,
    isConnecting,
    isSendBusy,
    isServerThread,
    navigate,
    resetLocalDispatch,
    runtimeMode,
    autoOpenPlanSidebar,
    environmentId,
    composerRef,
  ]);

  // Record a follow-up status change (done / dismissed / spun off). Targets the
  // source thread by id, so it stays valid even after navigating away.
  const upsertFollowupStatus = useCallback(
    async (
      followup: FollowupState,
      patch: { status: FollowupState["status"]; implementationThreadId?: ThreadId | null },
    ) => {
      const api = readEnvironmentApi(environmentId);
      if (!api || !activeThread || !isServerThread) {
        return;
      }
      const now = new Date().toISOString();
      await api.orchestration.dispatchCommand({
        type: "thread.followup.upsert",
        commandId: newCommandId(),
        threadId: activeThread.id,
        followup: {
          id: followup.id,
          turnId: followup.turnId,
          title: followup.title,
          detail: followup.detail,
          rationale: followup.rationale,
          status: patch.status,
          implementationThreadId: patch.implementationThreadId ?? null,
          createdAt: followup.createdAt,
          updatedAt: now,
        },
        createdAt: now,
      });
    },
    [activeThread, environmentId, isServerThread],
  );

  const onDismissFollowup = useCallback(
    (followup: FollowupState) => {
      void upsertFollowupStatus(followup, { status: "dismissed" });
    },
    [upsertFollowupStatus],
  );

  // Select-to-quote: drop the highlighted message text into the composer as a
  // <quote> block. insertTextAtEnd handles cursor placement and refocus.
  // Returns whether the insert landed so the overlay can keep the selection
  // alive when the composer is busy (approval pending, disconnected, …).
  const onQuoteSelection = useCallback(
    (text: string): boolean => {
      const handle = composerRef.current;
      if (!handle) return false;
      const insertion = buildQuoteInsertion(handle.readSnapshot().value, text);
      if (!insertion) return false;
      return handle.insertTextAtEnd(insertion);
    },
    [composerRef],
  );

  // The board proposes a sentence rather than sending one. Every action it
  // offers would have the orchestrator go and do something, so it lands in the
  // composer where you can edit or discard it — the same contract the
  // orchestrator's own tools hold themselves to.
  // ── Side chats ──────────────────────────────────────────────────────
  // A side chat opens in a tab beside this conversation. Its thread id is
  // chosen when the tab opens, and the thread itself is created with its first
  // message, so an empty side chat never exists on the server.
  const sideChatParent = useMemo<SideChatParent | null>(
    () =>
      activeThread && isServerThread
        ? {
            id: activeThread.id,
            projectId: activeThread.projectId,
            modelSelection: activeThread.modelSelection,
            runtimeMode: activeThread.runtimeMode,
            branch: activeThread.branch,
            worktreePath: activeThread.worktreePath,
          }
        : null,
    [activeThread, isServerThread],
  );
  const sideChatTitlesByThreadId = useMemo(
    () => new Map(sideChats.map((sideChat) => [sideChat.id as string, sideChat.title])),
    [sideChats],
  );
  const openSideChat = useCallback(
    (sideChatThreadId?: string) => {
      if (!activeThreadRef || !sideChatParent) {
        toastManager.add(
          stackedThreadToast({
            type: "info",
            title: "Side chats open once the conversation has started",
          }),
        );
        return null;
      }
      const threadIdToOpen = sideChatThreadId ?? newThreadId();
      useRightPanelStore.getState().openSideChat(activeThreadRef, threadIdToOpen);
      return threadIdToOpen;
    },
    [activeThreadRef, sideChatParent],
  );
  /**
   * `/side`: a bare one opens an empty side chat to type into; one with a
   * question starts the side chat with it straight away. Returns false when
   * nothing happened, so the composer keeps the text.
   */
  const startSideChat = (prompt: string): boolean => {
    if (prompt.length === 0) return openSideChat() !== null;
    const api = readEnvironmentApi(environmentId);
    if (!api || !sideChatParent || activeEnvironmentUnavailable) {
      openSideChat();
      return false;
    }
    const sideChatThreadId = openSideChat();
    if (sideChatThreadId === null) return false;
    void api.orchestration
      .dispatchCommand(
        buildSideChatStartCommand({
          parent: sideChatParent,
          threadId: ThreadId.make(sideChatThreadId),
          commandId: newCommandId(),
          messageId: newMessageId(),
          text: prompt,
          createdAt: new Date().toISOString(),
        }),
      )
      .catch((error: unknown) => {
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: "Could not start the side chat",
            description: error instanceof Error ? error.message : undefined,
          }),
        );
      });
    return true;
  };
  // "Add to chat": a link to the side chat at the end of this conversation's
  // draft. The server hands the agent the side chat's messages with it.
  const addSideChatToChat = useCallback(
    (sideChat: { id: ThreadId; title: string }) => {
      const handle = composerRef.current;
      if (!handle) return;
      const existing = handle.readSnapshot().value;
      const next = appendSideChatLink(existing, sideChat);
      if (next === existing) return;
      handle.insertTextAtEnd(next.slice(existing.length));
    },
    [composerRef],
  );

  const onBoardComposeMessage = useCallback(
    (prompt: string) => {
      const handle = composerRef.current;
      if (!handle) return;
      const existing = handle.readSnapshot().value;
      handle.insertTextAtEnd(existing.trim().length === 0 ? prompt : `\n\n${prompt}`);
    },
    [composerRef],
  );

  /**
   * Reply inside a side thread. This is deliberately not the main send path:
   * a side thread only ever exists on an established server conversation, so
   * none of the first-message work (titling, worktree bootstrap, attachments,
   * slash commands) applies. What it does share is the queue — a reply typed
   * while the agent is mid-turn waits its turn like any other message.
   */
  const sendMessageThreadReply = useCallback(
    async (anchorMessageId: MessageId, text: string): Promise<boolean> => {
      const api = readEnvironmentApi(environmentId);
      const trimmed = text.trim();
      if (!api || !activeThread || !isServerThread || trimmed.length === 0) return false;
      if (activeEnvironmentUnavailable) return false;
      const sendCtx = composerRef.current?.getSendContext();
      if (!sendCtx) return false;

      const threadIdForSend = activeThread.id;
      const messageIdForSend = newMessageId();
      const messageCreatedAt = new Date().toISOString();
      const outgoingMessageText = formatOutgoingPrompt({
        provider: sendCtx.selectedProvider,
        model: sendCtx.selectedModel,
        models: sendCtx.selectedProviderModels,
        effort: sendCtx.selectedPromptEffort,
        text: trimmed,
      });
      const command = {
        type: "thread.turn.start",
        commandId: newCommandId(),
        threadId: threadIdForSend,
        message: {
          messageId: messageIdForSend,
          role: "user",
          text: outgoingMessageText,
          attachments: [],
          replyToMessageId: anchorMessageId,
        },
        modelSelection: sendCtx.selectedModelSelection,
        titleSeed: activeThread.title,
        runtimeMode,
        interactionMode,
        createdAt: messageCreatedAt,
      } as const;

      if (phase === "running") {
        useQueuedTurnStore.getState().enqueue({
          id: String(messageIdForSend),
          threadRef: scopeThreadRef(activeThread.environmentId, threadIdForSend),
          displayText: trimmed,
          status: "queued",
          error: null,
          command,
        });
        setThreadError(threadIdForSend, null);
        return true;
      }

      sendInFlightRef.current = true;
      beginLocalDispatch({ preparingWorktree: false });
      setThreadError(threadIdForSend, null);
      setOptimisticUserMessages((existing) => [
        ...existing,
        {
          id: messageIdForSend,
          role: "user",
          text: outgoingMessageText,
          replyToMessageId: anchorMessageId,
          createdAt: messageCreatedAt,
          streaming: false,
        },
      ]);

      try {
        await api.orchestration.dispatchCommand(command);
        sendInFlightRef.current = false;
        return true;
      } catch (err) {
        setOptimisticUserMessages((existing) =>
          existing.filter((message) => message.id !== messageIdForSend),
        );
        setThreadError(
          threadIdForSend,
          err instanceof Error ? err.message : "Failed to send the thread reply.",
        );
        sendInFlightRef.current = false;
        resetLocalDispatch();
        return false;
      }
    },
    [
      activeEnvironmentUnavailable,
      activeThread,
      beginLocalDispatch,
      composerRef,
      environmentId,
      interactionMode,
      isServerThread,
      phase,
      resetLocalDispatch,
      runtimeMode,
      setThreadError,
    ],
  );

  const submitOpenMessageThreadReply = useCallback(
    (text: string) =>
      openMessageThreadAnchorId === null
        ? Promise.resolve(false)
        : sendMessageThreadReply(openMessageThreadAnchorId, text),
    [openMessageThreadAnchorId, sendMessageThreadReply],
  );

  /**
   * "Reply in thread" from a text selection: open the thread on the message the
   * selection came from, with the selection already quoted into its reply box —
   * so the agent is told exactly which sentence the question is about instead of
   * having to infer it.
   */
  const onReplyInMessageThread = useCallback(
    (anchorMessageId: string, text: string): boolean => {
      if (!isServerThread) return false;
      const insertion = buildQuoteInsertion("", text);
      if (!insertion) return false;
      const anchor = anchorMessageId as MessageId;
      setMessageThreadQuote((existing) => ({
        anchorMessageId: anchor,
        text: insertion,
        requestId: (existing?.requestId ?? 0) + 1,
      }));
      openMessageThread(anchor);
      return true;
    },
    [isServerThread, openMessageThread],
  );

  /**
   * Turn a provider/model picked in the "Start custom…" dialog into everything a
   * dispatch needs: the wire selection, plus the driver/model/effort trio the
   * prompt formatter uses to decide on a thinking-effort prefix. Returns null
   * when there is no override, in which case the composer's own state stands.
   */
  const resolveFollowupModelOverride = useCallback(
    (override: { instanceId: ProviderInstanceId; model: string } | null | undefined) => {
      if (!override) return null;
      const entry = providerInstanceEntries.find(
        (candidate) => candidate.instanceId === override.instanceId,
      );
      if (!entry) return null;
      const model =
        resolveAppModelSelectionForInstance(
          override.instanceId,
          settings,
          providerStatuses,
          override.model,
        ) ?? override.model;
      const { promptEffort, modelOptionsForDispatch } = getComposerProviderState({
        provider: entry.driverKind,
        model,
        models: entry.models,
        prompt: "",
        modelOptions: undefined,
      });
      return {
        modelSelection: createModelSelection(override.instanceId, model, modelOptionsForDispatch),
        provider: entry.driverKind,
        model,
        models: entry.models,
        effort: promptEffort,
      };
    },
    [providerInstanceEntries, providerStatuses, settings],
  );

  const onResumeInterruptedWork = async () => {
    const api = readEnvironmentApi(environmentId);
    const sendCtx = composerRef.current?.getSendContext();
    if (!api || !activeThread || !sendCtx || isSendBusy || sendInFlightRef.current) {
      return;
    }
    sendInFlightRef.current = true;
    beginLocalDispatch({ preparingWorktree: false });
    try {
      const createdAt = new Date().toISOString();
      await persistThreadSettingsForNextTurn({
        threadId: activeThread.id,
        createdAt,
        modelSelection: sendCtx.selectedModelSelection,
        runtimeMode,
        interactionMode,
      });
      await api.orchestration.dispatchCommand({
        type: "thread.turn.start",
        commandId: newCommandId(),
        threadId: activeThread.id,
        message: {
          messageId: newMessageId(),
          role: "user",
          text: formatOutgoingPrompt({
            provider: sendCtx.selectedProvider,
            model: sendCtx.selectedModel,
            models: sendCtx.selectedProviderModels,
            effort: sendCtx.selectedPromptEffort,
            text: buildResumeInterruptedPrompt(backgroundWork.interrupted),
          }),
          attachments: [],
        },
        modelSelection: sendCtx.selectedModelSelection,
        titleSeed: activeThread.title,
        runtimeMode,
        interactionMode,
        createdAt,
      });
    } catch (err) {
      setThreadError(
        activeThread.id,
        err instanceof Error ? err.message : "Failed to resume the interrupted work.",
      );
    } finally {
      sendInFlightRef.current = false;
      resetLocalDispatch();
    }
  };

  const onDoFollowupNow = useCallback(
    async (
      followup: FollowupState,
      options?: {
        /** Free text from the "Start custom…" dialog, folded into the prompt. */
        extraContext?: string;
        /** Provider/model override for this one turn. */
        modelSelection?: { instanceId: ProviderInstanceId; model: string } | null;
      },
    ) => {
      const api = readEnvironmentApi(environmentId);
      if (
        !api ||
        !activeThread ||
        !isServerThread ||
        isSendBusy ||
        isConnecting ||
        activeEnvironmentUnavailable ||
        sendInFlightRef.current
      ) {
        return;
      }
      const sendCtx = composerRef.current?.getSendContext();
      if (!sendCtx) {
        return;
      }
      const createdAt = new Date().toISOString();
      const override = resolveFollowupModelOverride(options?.modelSelection);
      const modelSelection = override?.modelSelection ?? sendCtx.selectedModelSelection;
      const outgoingText = formatOutgoingPrompt({
        provider: override?.provider ?? sendCtx.selectedProvider,
        model: override?.model ?? sendCtx.selectedModel,
        models: override?.models ?? sendCtx.selectedProviderModels,
        effort: override?.effort ?? sendCtx.selectedPromptEffort,
        text: buildFollowupPrompt(followup, options?.extraContext),
      });
      setFollowupBusyId(followup.id);
      sendInFlightRef.current = true;
      beginLocalDispatch({ preparingWorktree: false });
      try {
        await api.orchestration.dispatchCommand({
          type: "thread.turn.start",
          commandId: newCommandId(),
          threadId: activeThread.id,
          message: {
            messageId: newMessageId(),
            role: "user",
            text: outgoingText,
            attachments: [],
          },
          modelSelection,
          titleSeed: activeThread.title,
          runtimeMode,
          interactionMode: "default",
          createdAt,
        });
        await upsertFollowupStatus(followup, { status: "done" });
      } catch (err) {
        setThreadError(
          activeThread.id,
          err instanceof Error ? err.message : "Failed to start follow-up.",
        );
      } finally {
        sendInFlightRef.current = false;
        resetLocalDispatch();
        setFollowupBusyId(null);
      }
    },
    [
      activeThread,
      activeEnvironmentUnavailable,
      beginLocalDispatch,
      composerRef,
      environmentId,
      isConnecting,
      isSendBusy,
      isServerThread,
      resetLocalDispatch,
      resolveFollowupModelOverride,
      runtimeMode,
      setThreadError,
      upsertFollowupStatus,
    ],
  );

  // Spin a follow-up into its own thread. `worktree` cuts a fresh worktree off
  // the current branch instead of inheriting the source thread's checkout, so
  // the spun-off work cannot disturb what this conversation is doing.
  const onSpinOffFollowup = useCallback(
    async (
      followup: FollowupState,
      options?: {
        worktree?: boolean;
        projectId?: ProjectId;
        /** Free text from the "Start custom…" dialog, folded into the prompt. */
        extraContext?: string;
        /** Cross-link both threads and badge this one as handed off. */
        markHandoff?: boolean;
        /** Provider/model the new conversation should start on. */
        modelSelection?: { instanceId: ProviderInstanceId; model: string } | null;
      },
    ) => {
      const api = readEnvironmentApi(environmentId);
      if (
        !api ||
        !activeThread ||
        !activeProject ||
        !isServerThread ||
        isSendBusy ||
        isConnecting ||
        activeEnvironmentUnavailable ||
        sendInFlightRef.current
      ) {
        return;
      }
      const sendCtx = composerRef.current?.getSendContext();
      if (!sendCtx) {
        return;
      }
      // An explicit target project means the follow-up is leaving this project
      // (the orchestrator case). It gets a plain checkout of that project — the
      // source thread's branch and worktree belong to a different repository.
      const targetProject =
        options?.projectId && options.projectId !== activeProject.id
          ? (allProjects.find(
              (project) =>
                project.id === options.projectId &&
                project.environmentId === activeThread.environmentId,
            ) ?? null)
          : activeProject;
      if (!targetProject) {
        setThreadError(activeThread.id, "That project is no longer available.");
        return;
      }
      const crossProject = targetProject.id !== activeProject.id;
      const sourceThread = activeThread;
      const createdAt = new Date().toISOString();
      const nextThreadId = newThreadId();
      const override = resolveFollowupModelOverride(options?.modelSelection);
      const modelSelection = override?.modelSelection ?? sendCtx.selectedModelSelection;
      const outgoingText = formatOutgoingPrompt({
        provider: override?.provider ?? sendCtx.selectedProvider,
        model: override?.model ?? sendCtx.selectedModel,
        models: override?.models ?? sendCtx.selectedProviderModels,
        effort: override?.effort ?? sendCtx.selectedPromptEffort,
        text: buildFollowupPrompt(followup, options?.extraContext),
      });
      const nextThreadTitle = truncate(buildFollowupThreadTitle(followup));
      // A worktree needs an explicit base branch; without one we would silently
      // fall back to running in the source checkout, which is the opposite of
      // what the caller asked for.
      const worktreeBaseBranch =
        options?.worktree && !crossProject && activeProject.cwd ? activeThreadBranch : null;
      if (options?.worktree && !worktreeBaseBranch) {
        // Three distinct causes land here; naming the wrong one sends you
        // hunting for a branch picker that was never the problem.
        setThreadError(
          activeThread.id,
          crossProject
            ? "Starting in another project cannot use a worktree."
            : !activeProject.cwd
              ? "This project has no local checkout to cut a worktree from."
              : "Select a base branch before starting in a worktree.",
        );
        return;
      }

      setFollowupBusyId(followup.id);
      sendInFlightRef.current = true;
      beginLocalDispatch({ preparingWorktree: Boolean(worktreeBaseBranch) });
      const finish = () => {
        sendInFlightRef.current = false;
        resetLocalDispatch();
        setFollowupBusyId(null);
      };

      await api.orchestration
        .dispatchCommand({
          type: "thread.create",
          commandId: newCommandId(),
          threadId: nextThreadId,
          projectId: targetProject.id,
          title: nextThreadTitle,
          modelSelection,
          runtimeMode,
          interactionMode: "default",
          branch: crossProject ? null : activeThreadBranch,
          worktreePath: crossProject || worktreeBaseBranch ? null : sourceThread.worktreePath,
          createdAt,
        })
        .then(() =>
          api.orchestration.dispatchCommand({
            type: "thread.turn.start",
            commandId: newCommandId(),
            threadId: nextThreadId,
            message: {
              messageId: newMessageId(),
              role: "user",
              text: outgoingText,
              attachments: [],
            },
            modelSelection,
            titleSeed: nextThreadTitle,
            runtimeMode,
            interactionMode: "default",
            createdAt,
            ...(worktreeBaseBranch
              ? {
                  bootstrap: {
                    prepareWorktree: {
                      projectCwd: activeProject.cwd,
                      baseBranch: worktreeBaseBranch,
                      branch: buildTemporaryWorktreeBranchName(randomHex),
                    },
                    runSetupScript: true,
                  },
                }
              : {}),
          }),
        )
        .then(() =>
          upsertFollowupStatus(followup, {
            status: "spunOff",
            implementationThreadId: nextThreadId,
          }),
        )
        .then(() =>
          waitForStartedServerThread(scopeThreadRef(sourceThread.environmentId, nextThreadId)),
        )
        // Recorded only once the new thread is confirmed started. Writing it any
        // earlier means a failure below deletes the new thread while leaving the
        // source thread pointing at it — a permanent "Continued in…" card and
        // sidebar badge linking to a conversation that no longer exists.
        .then(async () => {
          if (!options?.markHandoff) {
            return;
          }
          // Both sides are written rather than one being derived from the other,
          // because each thread's activity log is its own aggregate and a reader
          // of either thread must not have to load the other one.
          //
          // Best effort by design: the work has already started and the thread
          // exists, so failing to write a cross-link is not worth tearing that
          // down. A half-landed pair still degrades cleanly — one side knows.
          const handoffAt = new Date().toISOString();
          await Promise.all([
            api.orchestration.dispatchCommand({
              type: "thread.handoff.record",
              commandId: newCommandId(),
              threadId: sourceThread.id,
              handoff: {
                direction: "continuedIn",
                counterpartThreadId: nextThreadId,
                counterpartTitle: nextThreadTitle,
                followupId: followup.id,
                createdAt: handoffAt,
              },
              createdAt: handoffAt,
            }),
            api.orchestration.dispatchCommand({
              type: "thread.handoff.record",
              commandId: newCommandId(),
              threadId: nextThreadId,
              handoff: {
                direction: "spunOffFrom",
                counterpartThreadId: sourceThread.id,
                counterpartTitle: sourceThread.title,
                followupId: followup.id,
                createdAt: handoffAt,
              },
              createdAt: handoffAt,
            }),
          ]).catch(() => undefined);
        })
        .then(() => {
          // Deliberately stay put. A follow-up is spun off precisely so it does
          // not interrupt what this conversation is doing — yanking the window
          // over to the new thread would undo that. The toast is the way in.
          toastManager.add(
            stackedThreadToast({
              type: "success",
              title: crossProject
                ? `Follow-up started in ${targetProject.name}`
                : "Follow-up started",
              description: nextThreadTitle,
              actionProps: {
                children: "Open",
                onClick: () => {
                  void navigate({
                    to: "/$environmentId/$threadId",
                    params: {
                      environmentId: sourceThread.environmentId,
                      threadId: nextThreadId,
                    },
                  });
                },
              },
            }),
          );
        })
        .catch(async (err: unknown) => {
          await api.orchestration
            .dispatchCommand({
              type: "thread.delete",
              commandId: newCommandId(),
              threadId: nextThreadId,
            })
            .catch(() => undefined);
          toastManager.add(
            stackedThreadToast({
              type: "error",
              title: "Could not start follow-up thread",
              description:
                err instanceof Error
                  ? err.message
                  : "An error occurred while creating the new thread.",
            }),
          );
        })
        .then(finish, finish);
    },
    [
      activeProject,
      activeThreadBranch,
      activeThread,
      allProjects,
      beginLocalDispatch,
      activeEnvironmentUnavailable,
      composerRef,
      environmentId,
      isConnecting,
      isSendBusy,
      isServerThread,
      navigate,
      resetLocalDispatch,
      resolveFollowupModelOverride,
      runtimeMode,
      setThreadError,
      upsertFollowupStatus,
    ],
  );

  const getModelDisabledReason = useCallback(
    (instanceId: ProviderInstanceId, model: string): string | null => {
      if (!activeThread) {
        return null;
      }
      const reason = getStartedThreadModelChangeBlockReason({
        providers: providerStatuses,
        hasStartedSession: activeThread.session !== null,
        currentModelSelection: activeThread.modelSelection,
        currentProviderInstanceId: activeThread.session?.providerInstanceId ?? null,
        nextModelSelection: { instanceId, model },
      });
      return reason ? `${reason.description} Start a new thread to use this model.` : null;
    },
    [activeThread, providerStatuses],
  );

  const onProviderModelSelect = useCallback(
    (instanceId: ProviderInstanceId, model: string, options?: { focusComposer?: boolean }) => {
      const focusComposer = () => {
        if (options?.focusComposer !== false) scheduleComposerFocus();
      };
      if (!activeThread) return;
      // Look up the configured instance so model normalization and custom
      // model lookup stay scoped to that exact instance. Unknown instance ids
      // are rejected by returning early; the server remains authoritative too.
      const entry = providerStatuses.find((snapshot) => snapshot.instanceId === instanceId);
      const resolvedDriverKind = entry?.driver ?? null;
      if (
        lockedProvider !== null &&
        resolvedDriverKind !== null &&
        resolvedDriverKind !== lockedProvider
      ) {
        focusComposer();
        return;
      }
      if (lockedProvider !== null && activeThread.session?.providerInstanceId) {
        const currentEntry = providerStatuses.find(
          (snapshot) => snapshot.instanceId === activeThread.session?.providerInstanceId,
        );
        if (
          currentEntry?.continuation?.groupKey &&
          entry?.continuation?.groupKey &&
          currentEntry.continuation.groupKey !== entry.continuation.groupKey
        ) {
          focusComposer();
          return;
        }
      }
      const resolvedModel = resolveAppModelSelectionForInstance(
        instanceId,
        settings,
        providerStatuses,
        model,
      );
      if (!resolvedModel) {
        focusComposer();
        return;
      }
      const nextModelSelection: ModelSelection = {
        instanceId,
        model: resolvedModel,
      };
      const modelChangeBlockReason = getStartedThreadModelChangeBlockReason({
        providers: providerStatuses,
        hasStartedSession: activeThread.session !== null,
        currentModelSelection: activeThread.modelSelection,
        currentProviderInstanceId: activeThread.session?.providerInstanceId ?? null,
        nextModelSelection,
      });
      if (modelChangeBlockReason) {
        toastManager.add({
          type: "warning",
          title: modelChangeBlockReason.title,
          description: modelChangeBlockReason.description,
        });
        focusComposer();
        return;
      }
      setComposerDraftModelSelection(
        scopeThreadRef(activeThread.environmentId, activeThread.id),
        nextModelSelection,
      );
      setStickyComposerModelSelection(nextModelSelection);
      focusComposer();
    },
    [
      activeThread,
      lockedProvider,
      scheduleComposerFocus,
      setComposerDraftModelSelection,
      setStickyComposerModelSelection,
      providerStatuses,
      settings,
    ],
  );
  const onEnvModeChange = useCallback(
    (mode: DraftThreadEnvMode) => {
      // Several picked models each get their own worktree; the mode is fixed.
      if (multiModelSelections !== null) return;
      if (canOverrideServerThreadEnvMode) {
        setPendingServerThreadEnvMode(mode);
        scheduleComposerFocus();
        return;
      }
      if (isLocalDraftThread) {
        setDraftThreadContext(composerDraftTarget, {
          envMode: mode,
          ...(mode === "worktree" && draftThread?.worktreePath ? { worktreePath: null } : {}),
        });
      }
      scheduleComposerFocus();
    },
    [
      canOverrideServerThreadEnvMode,
      composerDraftTarget,
      draftThread?.worktreePath,
      isLocalDraftThread,
      multiModelSelections,
      setPendingServerThreadEnvMode,
      scheduleComposerFocus,
      setDraftThreadContext,
    ],
  );

  const onExpandTimelineImage = useCallback((preview: ExpandedImagePreview) => {
    setExpandedImage(preview);
  }, []);
  const onOpenTurnDiff = useCallback(
    (turnId: TurnId, filePath?: string) => {
      if (!isServerThread) {
        return;
      }
      onDiffPanelOpen?.();
      void navigate({
        to: "/$environmentId/$threadId",
        params: {
          environmentId,
          threadId,
        },
        search: (previous) => {
          const rest = stripDiffSearchParams(previous);
          return filePath
            ? { ...rest, diff: "1", diffTurnId: turnId, diffFilePath: filePath }
            : { ...rest, diff: "1", diffTurnId: turnId };
        },
      });
    },
    [environmentId, isServerThread, navigate, onDiffPanelOpen, threadId],
  );
  // Both the Map and the revert handler are read from refs at call-time so
  // the callback reference is fully stable and never busts context identity.
  const revertTurnCountRef = useRef(revertTurnCountByUserMessageId);
  revertTurnCountRef.current = revertTurnCountByUserMessageId;
  const onRevertToTurnCountRef = useRef(onRevertToTurnCount);
  onRevertToTurnCountRef.current = onRevertToTurnCount;
  const onRevertUserMessage = useCallback((messageId: MessageId) => {
    const targetTurnCount = revertTurnCountRef.current.get(messageId);
    if (typeof targetTurnCount !== "number") {
      return;
    }
    void onRevertToTurnCountRef.current(targetTurnCount);
  }, []);

  // Empty state: no active thread
  if (!activeThread) {
    return <NoActiveThreadState showRecentThreads />;
  }

  // Handed to both timelines so the side-thread panel renders rows exactly the
  // way the conversation does, without ChatView listing fifteen props twice.
  const messagesTimelineSharedProps: MessagesTimelineSharedProps = {
    latestTurn: activeLatestTurn,
    turnDiffSummaryByAssistantMessageId,
    routeThreadKey,
    onOpenTurnDiff,
    onOpenThread,
    revertTurnCountByUserMessageId,
    onRevertUserMessage,
    isRevertingCheckpoint,
    onImageExpand: onExpandTimelineImage,
    activeThreadEnvironmentId: activeThread.environmentId,
    markdownCwd: gitCwd ?? undefined,
    resolvedTheme,
    timestampFormat,
    workspaceRoot: activeWorkspaceRoot,
    skills: activeProviderStatus?.skills ?? EMPTY_PROVIDER_SKILLS,
  };
  const messageThreadDisabledReason = !isServerThread
    ? "Threads open once the conversation has started."
    : activeEnvironmentUnavailable
      ? `${activeEnvironmentUnavailableLabel ?? "This environment"} is unavailable`
      : isConnecting
        ? "Connecting…"
        : null;

  const panelToggleControls = (
    <PanelLayoutControls
      terminalAvailable={Boolean(activeProject)}
      terminalOpen={Boolean(terminalUiState.terminalOpen)}
      terminalShortcutLabel={terminalToggleShortcutLabel}
      rightPanelAvailable={Boolean(activeProject)}
      rightPanelOpen={rightPanelOpen}
      rightPanelShortcutLabel={rightPanelToggleShortcutLabel}
      onToggleTerminal={toggleTerminalVisibility}
      onToggleRightPanel={toggleRightPanel}
    />
  );
  const panelLayoutControls = (
    <div className="workspace-titlebar-controls z-50 gap-1 [-webkit-app-region:no-drag]">
      {rightPanelOpen && !shouldUsePlanSidebarSheet ? (
        <RightPanelMaximizeControl
          maximized={rightPanelMaximized}
          onToggle={toggleRightPanelMaximized}
        />
      ) : null}
      {panelToggleControls}
    </div>
  );
  const rightPanelContent = activeThreadRef ? (
    activeRightPanelSurface?.kind === "preview" ? (
      <Suspense fallback={null}>
        <PreviewPanel
          mode="embedded"
          threadRef={activeThreadRef}
          tabId={activeRightPanelSurface.resourceId}
          configuredUrls={configuredPreviewUrls}
          visible
        />
      </Suspense>
    ) : activeRightPanelSurface?.kind === "terminal" ? (
      <PersistentThreadTerminalPanel
        threadRef={activeThreadRef}
        surface={activeRightPanelSurface}
        launchContext={activeTerminalLaunchContext ?? null}
        focusRequestId={terminalFocusRequestId}
        keybindings={keybindings}
        onAddTerminalContext={addTerminalContextToDraft}
        onSplitTerminal={splitPanelTerminal}
        onSplitTerminalVertical={splitPanelTerminalVertical}
        onNewTerminal={addTerminalSurface}
        onActiveTerminalChange={activatePanelTerminal}
        onCloseTerminal={closePanelTerminal}
        splitShortcutLabel={splitTerminalShortcutLabel ?? undefined}
        splitVerticalShortcutLabel={splitTerminalVerticalShortcutLabel ?? undefined}
        newShortcutLabel={newTerminalShortcutLabel ?? undefined}
        closeShortcutLabel={closeTerminalShortcutLabel ?? undefined}
      />
    ) : activeRightPanelSurface?.kind === "diff" ? (
      <Suspense fallback={null}>
        <DiffPanel mode="embedded" composerDraftTarget={composerDraftTarget} />
      </Suspense>
    ) : activeRightPanelSurface?.kind === "messageThread" ? (
      <MessageThreadPanel
        key={activeRightPanelSurface.anchorMessageId}
        anchorRole={openMessageThreadAnchor?.role ?? "assistant"}
        anchorText={openMessageThreadAnchor?.text ?? "This message is no longer loaded."}
        hasReplies={(openMessageThreadSummary?.entries.length ?? 0) > 0}
        skills={activeProviderStatus?.skills ?? EMPTY_PROVIDER_SKILLS}
        disabled={messageThreadDisabledReason !== null}
        disabledReason={messageThreadDisabledReason ?? undefined}
        willQueue={phase === "running"}
        {...(messageThreadQuote?.anchorMessageId === openMessageThreadAnchorId
          ? { pendingQuote: messageThreadQuote }
          : {})}
        onSend={submitOpenMessageThreadReply}
        onJumpToAnchor={scrollToMessageThreadAnchor}
        timeline={
          <MessagesTimeline
            {...messagesTimelineSharedProps}
            key={`message-thread:${activeRightPanelSurface.anchorMessageId}`}
            listRef={messageThreadListRef}
            timelineEntries={openMessageThreadEntries}
            isWorking={isWorking && activeMessageThreadTurnAnchorId === openMessageThreadAnchorId}
            activeTurnInProgress={isWorking || !latestTurnSettled}
            activeTurnStartedAt={activeWorkStartedAt}
            onIsAtEndChange={NOOP_IS_AT_END_CHANGE}
          />
        }
      />
    ) : activeRightPanelSurface?.kind === "sideChat" && sideChatParent ? (
      <SideChatPanel
        key={activeRightPanelSurface.threadId}
        environmentId={environmentId}
        parent={sideChatParent}
        sideChatThreadId={activeRightPanelSurface.threadId}
        disabledReason={messageThreadDisabledReason}
        onAddToChat={addSideChatToChat}
        onNewSideChat={() => void openSideChat()}
        timelineProps={{
          onImageExpand: onExpandTimelineImage,
          markdownCwd: gitCwd ?? undefined,
          resolvedTheme,
          timestampFormat,
          workspaceRoot: activeWorkspaceRoot,
          skills: activeProviderStatus?.skills ?? EMPTY_PROVIDER_SKILLS,
          onOpenThread,
        }}
      />
    ) : activeRightPanelSurface?.kind === "htmlRender" ? (
      <HtmlPagePanel
        key={activeRightPanelSurface.pageKey}
        environmentId={environmentId}
        page={htmlPages.find((page) => page.pageKey === activeRightPanelSurface.pageKey) ?? null}
        fallbackTitle={activeRightPanelSurface.title}
        pinnedVersion={activeRightPanelSurface.version}
        onSelectVersion={(version) => openHtmlPage(activeRightPanelSurface, version)}
        onShowAllPages={openPagesSurface}
      />
    ) : activeRightPanelSurface?.kind === "pages" ? (
      <HtmlPagesPanel pages={htmlPages} onOpenPage={openHtmlPage} />
    ) : activeRightPanelSurface?.kind === "board" ? (
      <OrchestratorBoardPanel
        mode="embedded"
        environmentId={environmentId}
        onComposeMessage={onBoardComposeMessage}
      />
    ) : activeRightPanelSurface?.kind === "plan" ? (
      <PlanSidebar
        activePlan={activePlan}
        activeProposedPlan={sidebarProposedPlan}
        label={planSidebarLabel}
        environmentId={environmentId}
        threadRef={activeThreadRef}
        markdownCwd={gitCwd ?? undefined}
        workspaceRoot={activeWorkspaceRoot}
        timestampFormat={timestampFormat}
        mode="embedded"
      />
    ) : (activeRightPanelSurface?.kind === "files" || activeRightPanelSurface?.kind === "file") &&
      activeProject &&
      filePreviewCwd ? (
      <Suspense fallback={null}>
        <FilePreviewPanel
          key={`${activeProject.environmentId}:${filePreviewCwd}`}
          environmentId={activeProject.environmentId}
          cwd={filePreviewCwd}
          projectName={activeProject.name}
          threadRef={activeThreadRef}
          composerDraftTarget={composerDraftTarget}
          keybindings={keybindings}
          availableEditors={availableEditors}
          relativePath={
            activeRightPanelSurface.kind === "file" ? activeRightPanelSurface.relativePath : null
          }
          revealLine={activeFileSurface?.revealLine ?? null}
          revealRequestId={activeFileSurface?.revealRequestId ?? 0}
          onOpenFile={openFileSurface}
          onPendingChange={handleFilePendingChange}
        />
      </Suspense>
    ) : null
  ) : null;

  return (
    <div className="app-chat-surface relative flex min-h-0 min-w-0 flex-1 overflow-hidden">
      {isElectron && activeThreadRef ? (
        <PreviewAutomationOwner threadRef={activeThreadRef} visible={previewPanelOpen} />
      ) : null}
      {rightPanelOpen && !shouldUsePlanSidebarSheet ? panelLayoutControls : null}
      <div
        className={cn(
          "flex min-h-0 min-w-0 flex-col overflow-hidden",
          rightPanelMaximized ? "w-0 flex-none" : "flex-1",
        )}
        data-chat-column-maximized-away={rightPanelMaximized ? "true" : "false"}
      >
        {/* Top bar */}
        <header
          data-chat-header
          className={cn(
            isElectron
              ? cn(
                  "workspace-topbar drag-region relative px-3 sm:px-5",
                  reserveTitleBarControlInset &&
                    !inlineRightPanelOwnsTitleBar &&
                    "wco:pr-[var(--workspace-native-controls-inset)]",
                )
              : "workspace-topbar pl-[calc(env(safe-area-inset-left)+0.75rem)] pr-[calc(env(safe-area-inset-right)+0.75rem)] sm:pl-[calc(env(safe-area-inset-left)+1.25rem)] sm:pr-[calc(env(safe-area-inset-right)+1.25rem)]",
          )}
        >
          {!rightPanelOpen ? panelLayoutControls : null}
          <ChatHeader
            activeThreadEnvironmentId={activeThread.environmentId}
            activeThreadId={activeThread.id}
            {...(routeKind === "draft" && draftId ? { draftId } : {})}
            activeThreadTitle={activeThread.title}
            activeProjectName={activeProject?.name}
            openInCwd={gitCwd}
            activeProjectScripts={activeProject?.scripts}
            preferredScriptId={
              activeProject ? (lastInvokedScriptByProjectId[activeProject.id] ?? null) : null
            }
            keybindings={keybindings}
            availableEditors={availableEditors}
            gitCwd={gitCwd}
            sourceHandoff={
              sourceHandoff
                ? {
                    counterpartThreadId: sourceHandoff.counterpartThreadId,
                    counterpartTitle: sourceHandoff.counterpartTitle,
                  }
                : null
            }
            onOpenThread={onOpenThread}
            onRunProjectScript={runProjectScript}
            onAddProjectScript={saveProjectScript}
            onUpdateProjectScript={updateProjectScript}
            onDeleteProjectScript={deleteProjectScript}
            rightPanelOpen={rightPanelOpen}
            pageCount={htmlPages.length}
            onOpenPages={openPagesSurface}
            sideChats={sideChats}
            onOpenSideChat={sideChatParent ? openSideChat : undefined}
          />
        </header>

        {/* Working surface: bordered + rounded on the top-left only, so the
            chat area reads as a panel under the borderless header above it. */}
        <div className="app-chat-panel flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background">
          {/* Error banner */}
          <ProviderStatusBanner status={activeProviderStatus} />
          <ThreadErrorBanner
            error={activeThread.error}
            onDismiss={() => setThreadError(activeThread.id, null)}
            signIn={threadErrorSignIn}
          />
          {routeKind !== "draft" ? (
            <ThreadGoalBar key={scopedThreadKey(routeThreadRef)} threadRef={routeThreadRef} />
          ) : null}
          {/* Main content area with optional plan sidebar */}
          <div className="flex min-h-0 min-w-0 flex-1">
            {/* Chat column */}
            <div className="flex min-h-0 min-w-0 flex-1 flex-col">
              {/* Messages Wrapper */}
              <div ref={messagesWrapperRef} className="relative flex min-h-0 flex-1 flex-col">
                {/* Messages — LegendList handles virtualization and scrolling internally */}
                <MessagesTimeline
                  key={activeThread.id}
                  isWorking={isWorking && activeMessageThreadTurnAnchorId === null}
                  activeTurnInProgress={isWorking || !latestTurnSettled}
                  activeTurnStartedAt={activeWorkStartedAt}
                  listRef={legendListRef}
                  timelineEntries={messageThreadPartition.mainEntries}
                  latestTurn={activeLatestTurn}
                  turnDiffSummaryByAssistantMessageId={turnDiffSummaryByAssistantMessageId}
                  activeThreadEnvironmentId={activeThread.environmentId}
                  routeThreadKey={routeThreadKey}
                  onOpenTurnDiff={onOpenTurnDiff}
                  onOpenThread={onOpenThread}
                  revertTurnCountByUserMessageId={revertTurnCountByUserMessageId}
                  onRevertUserMessage={onRevertUserMessage}
                  isRevertingCheckpoint={isRevertingCheckpoint}
                  onImageExpand={onExpandTimelineImage}
                  markdownCwd={gitCwd ?? undefined}
                  resolvedTheme={resolvedTheme}
                  timestampFormat={timestampFormat}
                  workspaceRoot={activeWorkspaceRoot}
                  skills={activeProviderStatus?.skills ?? EMPTY_PROVIDER_SKILLS}
                  onIsAtEndChange={onIsAtEndChange}
                  messageThreadsByAnchorId={messageThreadPartition.threadsByAnchorId}
                  openMessageThreadAnchorId={openMessageThreadAnchorId}
                  onOpenMessageThread={openMessageThread}
                  findOpen={timelineFindOpen}
                  findQuery={timelineFindQuery}
                  onFindQueryChange={setTimelineFindQuery}
                  findPreferredRowId={timelineFindPreferredRowId}
                  findFocusRequest={timelineFindFocusRequest}
                  onFindClose={closeTimelineFind}
                />

                {/* scroll to bottom pill — shown when user has scrolled away from the bottom */}
                {showScrollToBottom && (
                  <div className="pointer-events-none absolute bottom-1 left-1/2 z-30 flex -translate-x-1/2 justify-center py-1.5">
                    <button
                      type="button"
                      onClick={() => scrollToEnd(true)}
                      className="pointer-events-auto flex items-center gap-1.5 rounded-full border border-border/60 bg-card px-3 py-1 text-muted-foreground text-xs shadow-sm transition-colors hover:border-border hover:text-foreground hover:cursor-pointer"
                    >
                      <ChevronDownIcon className="size-3.5" />
                      Scroll to bottom
                    </button>
                  </div>
                )}

                {/* Select-to-quote pill — appears next to a text selection in the timeline */}
                <QuoteSelectionOverlay
                  containerRef={messagesWrapperRef}
                  onQuote={onQuoteSelection}
                  onReplyInThread={isServerThread ? onReplyInMessageThread : undefined}
                />

                {/* Suggested-task deck — floats over the top-right of the chat
                    column so it costs no transcript space and shifts left with
                    the column when the right panel opens. */}
                {isServerThread && pendingFollowups.length > 0 ? (
                  <FollowupChipDeck
                    followups={pendingFollowups}
                    busyId={followupBusyId}
                    cwd={gitCwd}
                    canStartInWorktree={isGitRepo && Boolean(activeThreadBranch)}
                    projectChoices={followupProjectChoices}
                    onStartLocally={(followup) => void onSpinOffFollowup(followup)}
                    onStartInWorktree={(followup) =>
                      void onSpinOffFollowup(followup, { worktree: true })
                    }
                    onStartInProject={(followup, projectId) =>
                      void onSpinOffFollowup(followup, { projectId })
                    }
                    onFixInSession={(followup) => void onDoFollowupNow(followup)}
                    onStartCustom={(followup) => {
                      setCustomStartDefaultSelection(
                        composerRef.current?.getSendContext().selectedModelSelection ?? null,
                      );
                      setCustomStartFollowup(followup);
                    }}
                    onDismiss={onDismissFollowup}
                  />
                ) : null}

                <FollowupCustomStartDialog
                  followup={customStartFollowup}
                  open={customStartFollowup !== null}
                  onOpenChange={(open) => {
                    if (!open) {
                      setCustomStartFollowup(null);
                    }
                  }}
                  canStartInWorktree={isGitRepo && Boolean(activeThreadBranch)}
                  canRunInCurrentChat={isServerThread}
                  projectChoices={followupProjectChoices}
                  instanceEntries={providerInstanceEntries}
                  modelOptionsByInstance={modelOptionsByInstance}
                  defaultModelSelection={customStartDefaultSelection}
                  lockedProvider={lockedProvider}
                  keybindings={keybindings}
                  getModelDisabledReason={getModelDisabledReason}
                  onStart={(followup, options) => {
                    setCustomStartFollowup(null);
                    if (options.target === "currentChat") {
                      void onDoFollowupNow(followup, {
                        extraContext: options.extraContext,
                        modelSelection: options.modelSelection,
                      });
                      return;
                    }
                    void onSpinOffFollowup(followup, {
                      worktree: options.worktree,
                      ...(options.projectId ? { projectId: options.projectId } : {}),
                      extraContext: options.extraContext,
                      markHandoff: options.markHandoff,
                      modelSelection: options.modelSelection,
                    });
                  }}
                />
              </div>

              {/* Input bar */}
              <div
                className={cn(
                  "pl-[calc(env(safe-area-inset-left)+0.75rem)] pr-[calc(env(safe-area-inset-right)+0.75rem)] pt-1.5 sm:pl-[calc(env(safe-area-inset-left)+1.25rem)] sm:pr-[calc(env(safe-area-inset-right)+1.25rem)] sm:pt-2",
                  // The extra padding only applies where no toolbar row follows.
                  // Non-git projects still get the mobile nav row (with the
                  // sidebar toggle) below the composer, so that case needs the
                  // tight padding under `md` and the roomy one above it.
                  isGitRepo
                    ? "pb-[calc(env(safe-area-inset-bottom)+0.25rem)]"
                    : "pb-[calc(env(safe-area-inset-bottom)+0.25rem)] md:pb-[calc(env(safe-area-inset-bottom)+1rem)]",
                )}
              >
                <div className="relative isolate">
                  {activeThreadRef ? (
                    <QueuedTurns
                      turns={activeQueuedTurns}
                      onMove={(id, offset) =>
                        useQueuedTurnStore.getState().move(activeThreadRef, id, offset)
                      }
                      onRemove={(id) => useQueuedTurnStore.getState().remove(activeThreadRef, id)}
                      onRetry={(id) => useQueuedTurnStore.getState().retry(activeThreadRef, id)}
                      onSendNow={sendQueuedTurnNow}
                    />
                  ) : null}
                  {isServerThread ? (
                    <BackgroundWorkBar
                      key={routeThreadKey}
                      work={backgroundWork}
                      turnIsRunning={isWorking}
                      canResume={!isSendBusy && !isConnecting && !activeEnvironmentUnavailable}
                      onResume={() => void onResumeInterruptedWork()}
                      onStopTask={subagentsAreControllable ? onStopSubagent : undefined}
                      onLoadTranscript={
                        subagentsAreControllable ? onLoadSubagentTranscript : undefined
                      }
                    />
                  ) : null}
                  {isServerThread && activeThread ? (
                    <SecretRequestCards
                      environmentId={activeThread.environmentId}
                      threadId={activeThread.id}
                      activities={threadActivities}
                      latestTurn={activeThread.latestTurn}
                    />
                  ) : null}
                  {sideChatParent && sideChats.length > 0 ? (
                    <ActiveSideChats sideChats={sideChats} onOpenSideChat={openSideChat} />
                  ) : null}
                  <ComposerBannerStack className="relative z-0" items={composerBannerItems} />
                  <div className="relative z-10">
                    <ChatComposer
                      composerRef={composerRef}
                      composerDraftTarget={composerDraftTarget}
                      environmentId={environmentId}
                      routeKind={routeKind}
                      routeThreadRef={routeThreadRef}
                      draftId={draftId}
                      sideChats={sideChats}
                      activeThreadId={activeThreadId}
                      activeThreadEnvironmentId={activeThread?.environmentId}
                      activeThread={activeThread}
                      isServerThread={isServerThread}
                      isLocalDraftThread={isLocalDraftThread}
                      phase={phase}
                      isStopping={isStopping}
                      isConnecting={isConnecting}
                      isSendBusy={isSendBusy}
                      isPreparingWorktree={isPreparingWorktree}
                      environmentUnavailable={activeEnvironmentUnavailableState}
                      activePendingApproval={activePendingApproval}
                      pendingApprovals={pendingApprovals}
                      pendingUserInputs={pendingUserInputs}
                      onDismissPendingInputs={onDismissPendingInputs}
                      onBrowseRequest={setPickedRequest}
                      onSkipQuestion={() =>
                        setActivePendingUserInputQuestionIndex(activePendingQuestionIndex + 1)
                      }
                      onPartialAnswers={onPartialAnswers}
                      activePendingIsResponding={activePendingIsResponding}
                      activePendingDraftAnswers={activePendingDraftAnswers}
                      activePendingQuestionIndex={activePendingQuestionIndex}
                      respondingRequestIds={respondingRequestIds}
                      showPlanFollowUpPrompt={showPlanFollowUpPrompt}
                      activeProposedPlan={activeProposedPlan}
                      activePlan={activePlan as { turnId?: TurnId } | null}
                      sidebarProposedPlan={sidebarProposedPlan as { turnId?: TurnId } | null}
                      planSidebarLabel={planSidebarLabel}
                      planSidebarOpen={planSidebarOpen}
                      runtimeMode={runtimeMode}
                      interactionMode={interactionMode}
                      lockedProvider={lockedProvider}
                      providerStatuses={providerStatuses as ServerProvider[]}
                      activeProjectDefaultModelSelection={activeProject?.defaultModelSelection}
                      activeThreadModelSelection={activeThread?.modelSelection}
                      activeThreadActivities={activeThread?.activities}
                      resolvedTheme={resolvedTheme}
                      settings={settings}
                      keybindings={keybindings}
                      terminalOpen={Boolean(terminalUiState.terminalOpen)}
                      gitCwd={gitCwd}
                      promptRef={promptRef}
                      composerImagesRef={composerImagesRef}
                      composerTerminalContextsRef={composerTerminalContextsRef}
                      composerElementContextsRef={composerElementContextsRef}
                      shouldAutoScrollRef={isAtEndRef}
                      scheduleStickToBottom={scrollToEnd}
                      onSend={onSend}
                      onInterrupt={onInterrupt}
                      onImplementPlanInNewThread={onImplementPlanInNewThread}
                      onRespondToApproval={onRespondToApproval}
                      onSelectActivePendingUserInputOption={onSelectActivePendingUserInputOption}
                      onAdvanceActivePendingUserInput={onAdvanceActivePendingUserInput}
                      onPreviousActivePendingUserInputQuestion={
                        onPreviousActivePendingUserInputQuestion
                      }
                      onChangeActivePendingUserInputCustomAnswer={
                        onChangeActivePendingUserInputCustomAnswer
                      }
                      onProviderModelSelect={onProviderModelSelect}
                      multiModelSendBlockReason={multiModelSendBlockReason}
                      getModelDisabledReason={getModelDisabledReason}
                      toggleInteractionMode={toggleInteractionMode}
                      handleRuntimeModeChange={handleRuntimeModeChange}
                      handleInteractionModeChange={handleInteractionModeChange}
                      togglePlanSidebar={togglePlanSidebar}
                      toggleOrchestratorBoard={toggleOrchestratorBoard}
                      focusComposer={focusComposer}
                      scheduleComposerFocus={scheduleComposerFocus}
                      setThreadError={setThreadError}
                      onExpandImage={onExpandTimelineImage}
                    />
                  </div>
                </div>
                {
                  <BranchToolbar
                    forceNewWorktree={multiModelSelections !== null && isLocalDraftThread}
                    isGitRepo={isGitRepo}
                    environmentId={activeThread.environmentId}
                    threadId={activeThread.id}
                    {...(routeKind === "draft" && draftId ? { draftId } : {})}
                    onEnvModeChange={onEnvModeChange}
                    {...(canOverrideServerThreadEnvMode
                      ? { effectiveEnvModeOverride: envMode }
                      : {})}
                    {...(canOverrideServerThreadEnvMode
                      ? {
                          activeThreadBranchOverride: activeThreadBranch,
                          onActiveThreadBranchOverrideChange: setPendingServerThreadBranch,
                        }
                      : {})}
                    envLocked={envLocked}
                    onComposerFocusRequest={scheduleComposerFocus}
                    {...(canCheckoutPullRequestIntoThread
                      ? { onCheckoutPullRequestRequest: openPullRequestDialog }
                      : {})}
                    {...(hasMultipleEnvironments ? { onEnvironmentChange } : {})}
                    availableEnvironments={logicalProjectEnvironments}
                  />
                }
              </div>

              {pullRequestDialogState ? (
                <PullRequestThreadDialog
                  key={pullRequestDialogState.key}
                  open
                  environmentId={activeThread.environmentId}
                  threadId={activeThread.id}
                  cwd={activeProject?.cwd ?? null}
                  initialReference={pullRequestDialogState.initialReference}
                  onOpenChange={(open) => {
                    if (!open) {
                      closePullRequestDialog();
                    }
                  }}
                  onPrepared={handlePreparedPullRequestThread}
                />
              ) : null}
            </div>
            {/* end chat column */}
          </div>
          {/* end horizontal flex container */}
          {activeThreadRef ? (
            <PersistentThreadTerminalDrawer
              threadRef={activeThreadRef}
              threadId={activeThreadRef.threadId}
              visible={terminalUiState.terminalOpen}
              launchContext={activeTerminalLaunchContext ?? null}
              focusRequestId={terminalFocusRequestId}
              splitShortcutLabel={splitTerminalShortcutLabel ?? undefined}
              splitVerticalShortcutLabel={splitTerminalVerticalShortcutLabel ?? undefined}
              newShortcutLabel={newTerminalShortcutLabel ?? undefined}
              closeShortcutLabel={closeTerminalShortcutLabel ?? undefined}
              keybindings={keybindings}
              onAddTerminalContext={addTerminalContextToDraft}
            />
          ) : null}
        </div>
      </div>

      {!shouldUsePlanSidebarSheet && rightPanelOpen && activeThreadRef ? (
        <RightPanelTabs
          mode="inline"
          maximized={rightPanelMaximized}
          surfaces={rightPanelState.surfaces}
          activeSurfaceId={activeRightPanelSurface?.id ?? null}
          pendingSurfaceIds={pendingFileSurfaceIds}
          previewSessions={activePreviewState.sessions}
          terminalLabelsById={activeTerminalLabelsById}
          messageThreadLabelsByAnchorId={messageThreadLabelsByAnchorId}
          sideChatTitlesByThreadId={sideChatTitlesByThreadId}
          pageTitlesByKey={htmlPageTitlesByKey}
          onActivate={activateRightPanelSurface}
          onCloseSurface={closeRightPanelSurface}
          onCloseOtherSurfaces={closeOtherRightPanelSurfaces}
          onCloseSurfacesToRight={closeRightPanelSurfacesToRight}
          onCloseAllSurfaces={closeAllRightPanelSurfaces}
          onCopyFilePath={copyRightPanelFilePath}
          onAddBrowser={createBrowserSurface}
          onAddTerminal={addTerminalSurface}
          onAddDiff={addDiffSurface}
          onAddFiles={addFilesSurface}
          onAddPages={openPagesSurface}
          browserAvailable={isPreviewSupportedInRuntime()}
          diffAvailable={isServerThread && isGitRepo}
          filesAvailable={Boolean(activeProject)}
        >
          {rightPanelContent}
        </RightPanelTabs>
      ) : null}

      {shouldUsePlanSidebarSheet && rightPanelOpen && activeThreadRef ? (
        <RightPanelSheet open onClose={planSidebarOpen ? closePlanSidebar : closePreviewPanel}>
          <RightPanelTabs
            mode="sheet"
            layoutControls={panelToggleControls}
            surfaces={rightPanelState.surfaces}
            activeSurfaceId={activeRightPanelSurface?.id ?? null}
            pendingSurfaceIds={pendingFileSurfaceIds}
            previewSessions={activePreviewState.sessions}
            terminalLabelsById={activeTerminalLabelsById}
            messageThreadLabelsByAnchorId={messageThreadLabelsByAnchorId}
            sideChatTitlesByThreadId={sideChatTitlesByThreadId}
            pageTitlesByKey={htmlPageTitlesByKey}
            onActivate={activateRightPanelSurface}
            onCloseSurface={closeRightPanelSurface}
            onCloseOtherSurfaces={closeOtherRightPanelSurfaces}
            onCloseSurfacesToRight={closeRightPanelSurfacesToRight}
            onCloseAllSurfaces={closeAllRightPanelSurfaces}
            onCopyFilePath={copyRightPanelFilePath}
            onAddBrowser={createBrowserSurface}
            onAddTerminal={addTerminalSurface}
            onAddDiff={addDiffSurface}
            onAddFiles={addFilesSurface}
            onAddPages={openPagesSurface}
            browserAvailable={isPreviewSupportedInRuntime()}
            diffAvailable={isServerThread && isGitRepo}
            filesAvailable={Boolean(activeProject)}
          >
            {rightPanelContent}
          </RightPanelTabs>
        </RightPanelSheet>
      ) : null}

      {expandedImage && (
        <ExpandedImageDialog preview={expandedImage} onClose={closeExpandedImage} />
      )}
    </div>
  );
}

export default function ChatView(props: ChatViewProps) {
  return (
    <DiffWorkerPoolProvider>
      <ChatViewContent {...props} />
    </DiffWorkerPoolProvider>
  );
}
