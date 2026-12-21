import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import { useHeaderHeight } from "expo-router/build/react-navigation/elements";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import { pipe } from "effect/Function";
import {
  EnvironmentId,
  type ProjectScript,
  type ThreadId,
  type UploadChatAttachment,
} from "@t3tools/contracts";
import { projectScriptCwd, projectScriptRuntimeEnv } from "@t3tools/shared/projectScripts";
import {
  ActionSheetIOS,
  ActivityIndicator,
  Alert,
  Platform,
  Pressable,
  ScrollView,
  Text as RNText,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useThemeColor } from "../../lib/useThemeColor";
import { useVcsStatus } from "../../state/use-vcs-status";
import {
  dismissGitActionResult,
  useGitActionProgress,
  useVcsActionState,
} from "../../state/use-vcs-action-state";

import { EmptyState } from "../../components/EmptyState";
import { LoadingScreen } from "../../components/LoadingScreen";
import {
  buildThreadFollowupsRoutePath,
  buildThreadRoutePath,
  buildThreadTerminalNavigation,
} from "../../lib/routes";
import { scopedThreadKey } from "../../lib/scopedEntities";
import { routeComposerSend } from "../../lib/sideChatSend";
import { appAtomRegistry } from "../../state/atom-registry";
import { clearComposerDraft, composerDraftsAtom } from "../../state/use-composer-drafts";
import { useSelectedThreadSideChats } from "../../state/use-selected-thread-side-chats";
import { connectionTone } from "../connection/connectionTone";

import { useRemoteCatalog } from "../../state/use-remote-catalog";
import {
  useRemoteConnectionStatus,
  useRemoteEnvironmentState,
} from "../../state/use-remote-environment-registry";
import { useKnownTerminalSessions } from "../../state/use-terminal-session";
import { prefetchThreadDetail, useSelectedThreadDetail } from "../../state/use-thread-detail";
import { useThreadSelection } from "../../state/use-thread-selection";
import { GitActionProgressOverlay } from "./GitActionProgressOverlay";
import {
  buildTerminalMenuSessions,
  nextOpenTerminalId,
  resolveProjectScriptTerminalId,
} from "../terminal/terminalMenu";
import {
  resolvePreferredThreadWorktreePath,
  stagePendingTerminalLaunch,
} from "../terminal/terminalLaunchContext";
import { terminalDebugLog } from "../terminal/terminalDebugLog";
import { ThreadDetailScreen } from "./ThreadDetailScreen";
import { ThreadGitControls } from "./ThreadGitControls";
import { ThreadGoalBar } from "./ThreadGoalBar";
import { ThreadNavigationDrawer } from "./ThreadNavigationDrawer";
import { ThreadSideChatBar } from "./ThreadSideChats";
import { ThreadSnoozeSheet, wakeThread, type SnoozeTarget } from "./ThreadSnoozeSheet";
import {
  formatSnoozeWake,
  isThreadSnoozed,
  type EnvironmentScopedThreadShell,
} from "@t3tools/client-runtime";
import { useSelectedThreadCommands } from "../../state/use-selected-thread-commands";
import { useSelectedThreadFollowups } from "../../state/use-selected-thread-followups";
import { useSelectedThreadGitActions } from "../../state/use-selected-thread-git-actions";
import { useSelectedThreadRequests } from "../../state/use-selected-thread-requests";
import { useSelectedThreadWorktree } from "../../state/use-selected-thread-worktree";
import { useThreadComposerState } from "../../state/use-thread-composer-state";

function firstRouteParam(value: string | string[] | undefined): string | null {
  if (Array.isArray(value)) {
    return value[0] ?? null;
  }

  return value ?? null;
}

// A thread the catalog does not list yet is usually one that was just created
// (on this device or another) and whose shell update is still in flight, so
// keep showing "Opening thread" this long before calling it unavailable.
const MISSING_THREAD_GRACE_MS = 15_000;

function useMissingThreadGraceElapsed(missingThreadKey: string | null): boolean {
  const [elapsedKey, setElapsedKey] = useState<string | null>(null);
  useEffect(() => {
    if (missingThreadKey === null) {
      return;
    }
    const timer = setTimeout(() => setElapsedKey(missingThreadKey), MISSING_THREAD_GRACE_MS);
    return () => clearTimeout(timer);
  }, [missingThreadKey]);
  return missingThreadKey !== null && elapsedKey === missingThreadKey;
}

function OpeningThreadLoadingScreen() {
  return <LoadingScreen message="Opening thread…" messagePlacement="above-spinner" />;
}

const ThreadFeedSkeleton = memo(function ThreadFeedSkeleton(props: {
  readonly goal: string | null;
  readonly isCompleted: boolean;
  readonly onSetThreadGoal: (goal: string) => void;
  readonly onSetThreadCompleted: (completed: boolean) => void;
  readonly sideChatOf: {
    readonly parentTitle: string;
    readonly canAddToChat: boolean;
    readonly onOpenParent: () => void;
    readonly onAddToChat: () => void;
  } | null;
}) {
  const headerHeight = useHeaderHeight();
  const insets = useSafeAreaInsets();
  const mutedColor = useThemeColor("--color-icon-muted");

  return (
    <View className="flex-1">
      {props.sideChatOf ? (
        <ThreadSideChatBar
          parentTitle={props.sideChatOf.parentTitle}
          canAddToChat={props.sideChatOf.canAddToChat}
          top={headerHeight}
          onOpenParent={props.sideChatOf.onOpenParent}
          onAddToChat={props.sideChatOf.onAddToChat}
        />
      ) : (
        <ThreadGoalBar
          goal={props.goal}
          isCompleted={props.isCompleted}
          top={headerHeight}
          onSetGoal={props.onSetThreadGoal}
          onSetCompleted={props.onSetThreadCompleted}
        />
      )}

      <View
        className="flex-1 justify-end gap-4 px-4"
        style={{
          paddingTop: headerHeight + 56,
          paddingBottom: Math.max(insets.bottom, 16) + 76,
        }}
      >
        <View className="items-end">
          <View className="h-11 w-[62%] rounded-[20px] bg-subtle opacity-70" />
        </View>
        <View className="gap-2 px-1">
          <View className="h-3.5 w-[88%] rounded-full bg-subtle opacity-75" />
          <View className="h-3.5 w-[74%] rounded-full bg-subtle opacity-60" />
          <View className="h-3.5 w-[52%] rounded-full bg-subtle opacity-45" />
        </View>
        <View className="items-end">
          <View className="h-10 w-[48%] rounded-[20px] bg-subtle opacity-60" />
        </View>
        <View className="flex-row items-center gap-2.5 px-1 pt-1">
          <ActivityIndicator size="small" color={mutedColor} />
          <View className="h-3 w-[38%] rounded-full bg-subtle opacity-55" />
        </View>
      </View>
    </View>
  );
});

const DRAWER_CLOSE_UNMOUNT_MS = 260;

const ThreadNavigationDrawerCatalogContent = memo(
  function ThreadNavigationDrawerCatalogContent(props: {
    readonly visible: boolean;
    readonly selectedThreadKey: string | null;
    readonly onClose: () => void;
    readonly onSelectThread: (thread: EnvironmentScopedThreadShell) => void;
    readonly onStartNewTask: () => void;
  }) {
    const { projects, listedThreads } = useRemoteCatalog();
    return (
      <ThreadNavigationDrawer
        visible={props.visible}
        projects={projects}
        threads={listedThreads}
        selectedThreadKey={props.selectedThreadKey}
        onClose={props.onClose}
        onSelectThread={props.onSelectThread}
        onStartNewTask={props.onStartNewTask}
      />
    );
  },
);

const ThreadNavigationDrawerHost = memo(function ThreadNavigationDrawerHost(props: {
  readonly visible: boolean;
  readonly selectedThreadKey: string | null;
  readonly onClose: () => void;
  readonly onSelectThread: (thread: EnvironmentScopedThreadShell) => void;
  readonly onStartNewTask: () => void;
}) {
  const [mounted, setMounted] = useState(props.visible);

  useEffect(() => {
    if (props.visible) {
      setMounted(true);
      return;
    }
    const timer = setTimeout(() => setMounted(false), DRAWER_CLOSE_UNMOUNT_MS);
    return () => clearTimeout(timer);
  }, [props.visible]);

  if (!mounted && !props.visible) {
    return null;
  }

  return <ThreadNavigationDrawerCatalogContent {...props} />;
});

export function ThreadRouteScreen() {
  const { isLoadingSavedConnection, environmentStateById, pendingConnectionError } =
    useRemoteEnvironmentState();
  const { connectionState, connectionError: aggregateConnectionError } =
    useRemoteConnectionStatus();
  const { selectedThread, selectedThreadProject, selectedEnvironmentConnection } =
    useThreadSelection();
  const selectedThreadDetail = useSelectedThreadDetail();
  const { selectedThreadCwd } = useSelectedThreadWorktree();
  const composer = useThreadComposerState();
  const gitActions = useSelectedThreadGitActions();
  const requests = useSelectedThreadRequests();
  const { followups } = useSelectedThreadFollowups();
  const sideChats = useSelectedThreadSideChats();
  const [startingSideChat, setStartingSideChat] = useState(false);
  const commands = useSelectedThreadCommands({
    refreshSelectedThreadGitStatus: gitActions.refreshSelectedThreadGitStatus,
  });
  const router = useRouter();
  const params = useLocalSearchParams<{
    environmentId?: string | string[];
    threadId?: string | string[];
  }>();
  const [drawerVisible, setDrawerVisible] = useState(false);
  const [snoozeTarget, setSnoozeTarget] = useState<SnoozeTarget | null>(null);
  const environmentIdRaw = firstRouteParam(params.environmentId);
  const environmentId = environmentIdRaw ? EnvironmentId.make(environmentIdRaw) : null;
  const threadId = firstRouteParam(params.threadId);
  const routeEnvironmentRuntime = environmentId
    ? (environmentStateById[environmentId] ?? null)
    : null;
  const routeConnectionState = routeEnvironmentRuntime?.connectionState ?? connectionState;
  const routeConnectionError =
    pendingConnectionError ?? routeEnvironmentRuntime?.connectionError ?? aggregateConnectionError;
  const missingThreadGraceElapsed = useMissingThreadGraceElapsed(
    environmentId && threadId && !selectedThread ? `${environmentId}:${threadId}` : null,
  );

  /* ─── Native header theming ──────────────────────────────────────── */
  const iconColor = String(useThemeColor("--color-icon"));
  const foregroundColor = String(useThemeColor("--color-foreground"));
  const secondaryFg = String(useThemeColor("--color-foreground-secondary"));

  /* ─── Git status for native header trigger ───────────────────────── */
  const gitStatus = useVcsStatus({
    environmentId: selectedThread?.environmentId ?? null,
    cwd: selectedThreadCwd,
  });
  const knownTerminalSessions = useKnownTerminalSessions({
    environmentId: selectedThread?.environmentId ?? null,
    threadId: selectedThread?.id ?? null,
  });
  const terminalMenuSessions = useMemo(
    () =>
      buildTerminalMenuSessions({
        knownSessions: knownTerminalSessions,
        workspaceRoot: selectedThreadProject?.workspaceRoot ?? null,
      }),
    [knownTerminalSessions, selectedThreadProject?.workspaceRoot],
  );
  const selectedThreadDetailWorktreePath = selectedThreadDetail?.worktreePath ?? null;

  /* ─── Git action progress (for overlay banner) ──────────────────── */
  const gitActionProgressTarget = useMemo(
    () => ({
      environmentId: selectedThread?.environmentId ?? null,
      cwd: selectedThreadCwd,
    }),
    [selectedThread?.environmentId, selectedThreadCwd],
  );
  const gitActionState = useVcsActionState(gitActionProgressTarget);
  const gitActionProgress = useGitActionProgress(gitActionProgressTarget);

  const handleOpenDrawer = useCallback(() => {
    setDrawerVisible(true);
  }, []);

  const handleOpenConnectionEditor = useCallback(() => {
    void router.push("/connections");
  }, [router]);

  const handleOpenTerminal = useCallback(
    (nextTerminalId?: string | null) => {
      terminalDebugLog("terminal-menu:open-existing", {
        terminalId: nextTerminalId ?? null,
        hasThread: Boolean(selectedThread),
        hasWorkspaceRoot: Boolean(selectedThreadProject?.workspaceRoot),
      });

      if (!selectedThread || !selectedThreadProject?.workspaceRoot) {
        return;
      }

      void router.push(buildThreadTerminalNavigation(selectedThread, nextTerminalId));
    },
    [router, selectedThread, selectedThreadProject?.workspaceRoot],
  );

  const handleOpenNewTerminal = useCallback(() => {
    terminalDebugLog("terminal-menu:open-new", {
      hasThread: Boolean(selectedThread),
      hasWorkspaceRoot: Boolean(selectedThreadProject?.workspaceRoot),
      listedTerminalIds: terminalMenuSessions.map((session) => session.terminalId),
    });

    if (!selectedThread || !selectedThreadProject?.workspaceRoot) {
      return;
    }

    const nextId = nextOpenTerminalId({
      listedTerminalIds: terminalMenuSessions.map((session) => session.terminalId),
    });
    void router.push(buildThreadTerminalNavigation(selectedThread, nextId));
  }, [router, selectedThread, selectedThreadProject?.workspaceRoot, terminalMenuSessions]);

  const handleRunProjectScript = useCallback(
    async (script: ProjectScript) => {
      terminalDebugLog("project-script:press", {
        scriptId: script.id,
        command: script.command,
        hasThread: Boolean(selectedThread),
        hasWorkspaceRoot: Boolean(selectedThreadProject?.workspaceRoot),
      });

      if (!selectedThread || !selectedThreadProject?.workspaceRoot) {
        terminalDebugLog("project-script:abort", {
          scriptId: script.id,
          reason: "no-thread-or-workspace",
        });
        return;
      }

      const targetTerminalId = resolveProjectScriptTerminalId({
        existingTerminalIds: terminalMenuSessions.map((session) => session.terminalId),
        hasRunningTerminal: terminalMenuSessions.some(
          (session) => session.status === "running" || session.status === "starting",
        ),
      });
      const preferredWorktreePath = resolvePreferredThreadWorktreePath({
        threadShellWorktreePath: selectedThread.worktreePath ?? null,
        threadDetailWorktreePath: selectedThreadDetailWorktreePath,
      });
      const cwd = projectScriptCwd({
        project: { cwd: selectedThreadProject.workspaceRoot },
        worktreePath: preferredWorktreePath,
      });
      const env = projectScriptRuntimeEnv({
        project: { cwd: selectedThreadProject.workspaceRoot },
        worktreePath: preferredWorktreePath,
      });
      stagePendingTerminalLaunch({
        target: {
          environmentId: selectedThread.environmentId,
          threadId: selectedThread.id,
          terminalId: targetTerminalId,
        },
        launch: {
          cwd,
          worktreePath: preferredWorktreePath,
          env,
          initialInput: `${script.command}\r`,
        },
      });
      terminalDebugLog("project-script:staged", {
        scriptId: script.id,
        terminalId: targetTerminalId,
        cwd,
        worktreePath: preferredWorktreePath,
      });

      void router.push(buildThreadTerminalNavigation(selectedThread, targetTerminalId));
    },
    [
      router,
      selectedThread,
      selectedThreadDetailWorktreePath,
      selectedThreadProject,
      terminalMenuSessions,
    ],
  );

  const openThread = useCallback(
    (targetThreadId: ThreadId) => {
      if (!selectedThread) return;
      prefetchThreadDetail({
        environmentId: selectedThread.environmentId,
        threadId: targetThreadId,
      });
      void router.push(
        buildThreadRoutePath({
          environmentId: selectedThread.environmentId,
          threadId: targetThreadId,
        }),
      );
    },
    [router, selectedThread],
  );

  // Starts a side chat of this conversation and opens it. `sentDraftText` is the
  // composer text it came from: cleared once the side chat exists, unless the
  // user has typed something else since.
  const startSideChatAndOpen = useCallback(
    async (
      prompt: string,
      attachments: ReadonlyArray<UploadChatAttachment>,
      sentDraftText: string | null,
    ) => {
      if (!selectedThread || startingSideChat) return;
      setStartingSideChat(true);
      try {
        const sideChatId = await sideChats.startSideChat(prompt, attachments);
        const draftKey = scopedThreadKey(selectedThread.environmentId, selectedThread.id);
        if (
          sentDraftText !== null &&
          (appAtomRegistry.get(composerDraftsAtom)[draftKey]?.text ?? "") === sentDraftText
        ) {
          clearComposerDraft(draftKey);
        }
        openThread(sideChatId);
      } catch (error) {
        Alert.alert(
          "Side chat not started",
          error instanceof Error ? error.message : "Could not start a side chat.",
        );
      } finally {
        setStartingSideChat(false);
      }
    },
    [openThread, selectedThread, sideChats, startingSideChat],
  );

  // "New side chat" without a question typed yet. Android has no text prompt,
  // so there the composer takes the question after `/side`.
  const askForSideChatQuestion = useCallback(
    (sentDraftText: string | null, attachments: ReadonlyArray<UploadChatAttachment>) => {
      if (Platform.OS === "ios") {
        Alert.prompt(
          "New side chat",
          "Ask a quick question without interrupting this conversation.",
          (text) => {
            const prompt = text.trim();
            if (prompt.length > 0) void startSideChatAndOpen(prompt, attachments, sentDraftText);
          },
          "plain-text",
        );
        return;
      }
      if (composer.draftMessage.trim().length === 0) {
        composer.onChangeDraftMessage("/side ");
      }
      Alert.alert("New side chat", "Type your question after /side, then send it.");
    },
    [composer, startSideChatAndOpen],
  );

  // `/side` never reaches this conversation's agent: it starts a side chat.
  const handleComposerSend = useCallback(
    (steer: boolean) => {
      const route = routeComposerSend({
        text: composer.draftMessage,
        inSideChat: sideChats.isSideChat,
      });
      switch (route.kind) {
        case "message":
          if (steer) composer.onSteerMessage();
          else composer.onSendMessage();
          return;
        case "side-chat-nested":
          Alert.alert(
            "Side chats cannot start side chats",
            "Start it from the main conversation instead.",
          );
          return;
        case "side-chat-needs-question":
          askForSideChatQuestion(composer.draftMessage, composer.draftAttachments);
          return;
        case "side-chat":
          void startSideChatAndOpen(route.prompt, composer.draftAttachments, composer.draftMessage);
          return;
      }
    },
    [askForSideChatQuestion, composer, sideChats.isSideChat, startSideChatAndOpen],
  );
  const handleSendMessage = useCallback(() => handleComposerSend(false), [handleComposerSend]);
  const handleSteerMessage = useCallback(() => handleComposerSend(true), [handleComposerSend]);
  const handleNewSideChat = useCallback(
    () => askForSideChatQuestion(null, []),
    [askForSideChatQuestion],
  );

  const parentThreadId = sideChats.parentThreadId;
  const openParentThread = useCallback(() => {
    if (!selectedThread || parentThreadId === null) return;
    prefetchThreadDetail({
      environmentId: selectedThread.environmentId,
      threadId: parentThreadId,
    });
    // Back to the conversation if it is where the side chat was opened from;
    // otherwise this screen becomes it.
    router.dismissTo(
      buildThreadRoutePath({
        environmentId: selectedThread.environmentId,
        threadId: parentThreadId,
      }),
    );
  }, [parentThreadId, router, selectedThread]);
  const { addToParentDraft } = sideChats;
  const addSideChatToParent = useCallback(() => {
    addToParentDraft();
    openParentThread();
  }, [addToParentDraft, openParentThread]);
  const sideChatOf = useMemo(
    () =>
      sideChats.isSideChat
        ? {
            parentTitle: sideChats.parentThread?.title ?? "its conversation",
            canAddToChat: sideChats.canAddToParent,
            onOpenParent: openParentThread,
            onAddToChat: addSideChatToParent,
          }
        : null,
    [
      addSideChatToParent,
      openParentThread,
      sideChats.canAddToParent,
      sideChats.isSideChat,
      sideChats.parentThread?.title,
    ],
  );

  const handleOpenFollowups = useCallback(() => {
    if (!selectedThread) return;
    router.push(buildThreadFollowupsRoutePath(selectedThread));
  }, [router, selectedThread]);
  const handleSetThreadGoal = useCallback(
    (text: string) => void commands.onSetThreadGoal(text),
    [commands],
  );
  const handleSetThreadCompleted = useCallback(
    (completed: boolean) => void commands.onSetThreadCompleted(completed),
    [commands],
  );
  const handleCloseDrawer = useCallback(() => setDrawerVisible(false), []);
  const handleSelectDrawerThread = useCallback(
    (thread: EnvironmentScopedThreadShell) => {
      prefetchThreadDetail({
        environmentId: thread.environmentId,
        threadId: thread.id,
      });
      router.replace(buildThreadRoutePath(thread));
    },
    [router],
  );
  const handleStartNewTask = useCallback(() => router.push("/new"), [router]);
  const handleCloseSnooze = useCallback(() => setSnoozeTarget(null), []);

  const headerTitleText = selectedThreadDetail?.title ?? selectedThread?.title ?? "";
  const isCompleted = (selectedThreadDetail?.doneAt ?? selectedThread?.doneAt ?? null) !== null;
  const goal = selectedThreadDetail?.goal ?? selectedThread?.goal ?? null;
  const isSnoozed = selectedThread ? isThreadSnoozed(selectedThread, Date.now()) : false;
  const headerSubtitle = useMemo(
    () =>
      selectedThread
        ? [
            isSnoozed && selectedThread.snoozedUntil
              ? `Snoozed · wakes ${formatSnoozeWake(selectedThread.snoozedUntil, { now: Date.now() })}`
              : null,
            selectedThreadProject?.title ?? null,
            selectedEnvironmentConnection?.environmentLabel ?? null,
          ]
            .filter(Boolean)
            .join(" · ")
        : "",
    [
      isSnoozed,
      selectedEnvironmentConnection?.environmentLabel,
      selectedThread,
      selectedThreadProject?.title,
    ],
  );

  const openThreadActionsRef = useRef<() => void>(() => {});
  const handleHeaderLongPress = useCallback(() => {
    openThreadActionsRef.current();
  }, []);
  const renderHeaderTitle = useCallback(
    () => (
      <Pressable
        style={{ alignItems: "center", maxWidth: 200 }}
        onLongPress={handleHeaderLongPress}
      >
        <RNText
          numberOfLines={1}
          style={{
            fontFamily: "DMSans_700Bold",
            fontSize: 18,
            fontWeight: "900",
            color: foregroundColor,
            letterSpacing: -0.4,
          }}
        >
          {headerTitleText}
        </RNText>
        <RNText
          numberOfLines={1}
          style={{
            fontFamily: "DMSans_700Bold",
            fontSize: 12,
            fontWeight: "700",
            color: secondaryFg,
            letterSpacing: 0.3,
          }}
        >
          {headerSubtitle}
        </RNText>
      </Pressable>
    ),
    [foregroundColor, handleHeaderLongPress, headerSubtitle, headerTitleText, secondaryFg],
  );
  const headerScreenOptions = useMemo(
    () => ({
      headerShown: true,
      headerTransparent: true,
      headerStyle: { backgroundColor: "transparent" },
      headerShadowVisible: false,
      headerTintColor: iconColor,
      headerBackTitle: "",
      headerTitle: renderHeaderTitle,
    }),
    [iconColor, renderHeaderTitle],
  );

  if (!environmentId || !threadId) {
    return <OpeningThreadLoadingScreen />;
  }

  if (!selectedThread) {
    const stillHydrating =
      isLoadingSavedConnection ||
      routeConnectionState === "connecting" ||
      routeConnectionState === "reconnecting" ||
      !missingThreadGraceElapsed;

    if (stillHydrating) {
      return <OpeningThreadLoadingScreen />;
    }

    return (
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={{
          flexGrow: 1,
          justifyContent: "center",
          paddingHorizontal: 24,
          paddingVertical: 32,
        }}
        className="bg-screen flex-1"
      >
        <EmptyState
          title="Thread unavailable"
          detail="This thread is not available in the current mobile snapshot."
        />
      </ScrollView>
    );
  }

  const selectedThreadKey = scopedThreadKey(selectedThread.environmentId, selectedThread.id);
  const serverConfig =
    routeEnvironmentRuntime?.serverConfig ??
    pipe(
      Object.values(environmentStateById),
      Arr.map((runtime) => runtime.serverConfig),
      Arr.findFirst((value) => value !== null),
      Option.getOrNull,
    );

  // Snoozed: wake it straight away. Awake: choose how long in the snooze sheet.
  const snoozeLabel = isSnoozed ? "Wake now" : "Snooze…";
  const snoozeOrWake = () => {
    if (isSnoozed) void wakeThread(selectedThread);
    else setSnoozeTarget(selectedThread);
  };
  // Long-press on the title: everything about the conversation itself, as
  // opposed to the git and terminal controls in the toolbar below.
  openThreadActionsRef.current = () => {
    const editGoal = () =>
      Alert.prompt(
        "Goal",
        "What does finished look like for this conversation?",
        (text) => void commands.onSetThreadGoal(text),
        "plain-text",
        goal ?? "",
      );
    const rename = () =>
      Alert.prompt(
        "Rename conversation",
        undefined,
        (text) => void commands.onRenameThread(text),
        "plain-text",
        headerTitleText,
      );
    const offersSideChat = !sideChats.isSideChat;
    if (Platform.OS !== "ios") {
      // Android has no text prompt; the goal line above the feed edits it there.
      // Android alerts show at most three buttons, so when a side chat is on
      // offer it takes Cancel's place; tapping outside the alert still cancels.
      Alert.alert(
        headerTitleText,
        goal ? `Goal: ${goal}` : "No goal yet",
        [
          {
            text: isCompleted ? "Reopen" : "Mark completed",
            onPress: () => void commands.onSetThreadCompleted(!isCompleted),
          },
          { text: snoozeLabel, onPress: snoozeOrWake },
          offersSideChat
            ? { text: "New side chat", onPress: handleNewSideChat }
            : { text: "Cancel", style: "cancel" },
        ],
        { cancelable: true },
      );
      return;
    }
    const options = [
      isCompleted ? "Reopen" : "Mark completed",
      snoozeLabel,
      goal ? "Edit goal" : "Set goal",
      "Rename",
      ...(offersSideChat ? ["New side chat"] : []),
      "Cancel",
    ];
    ActionSheetIOS.showActionSheetWithOptions(
      {
        title: headerTitleText,
        message: goal ? `Goal: ${goal}` : "No goal yet",
        options,
        cancelButtonIndex: options.length - 1,
      },
      (index) => {
        if (index === 0) void commands.onSetThreadCompleted(!isCompleted);
        else if (index === 1) snoozeOrWake();
        else if (index === 2) editGoal();
        else if (index === 3) rename();
        else if (index === 4 && offersSideChat) handleNewSideChat();
      },
    );
  };

  return (
    <>
      <Stack.Screen options={headerScreenOptions} />

      <ThreadGitControls
        currentBranch={selectedThreadDetail?.branch ?? selectedThread.branch}
        gitStatus={gitStatus.data}
        gitOperationLabel={gitActionState.currentLabel}
        canOpenTerminal={Boolean(selectedThreadProject?.workspaceRoot)}
        projectScripts={selectedThreadProject?.scripts ?? []}
        terminalSessions={terminalMenuSessions}
        onOpenTerminal={handleOpenTerminal}
        onOpenNewTerminal={handleOpenNewTerminal}
        onRunProjectScript={handleRunProjectScript}
        onPull={gitActions.onPullSelectedThreadBranch}
        onRunAction={gitActions.onRunSelectedThreadGitAction}
      />

      <GitActionProgressOverlay progress={gitActionProgress} onDismiss={dismissGitActionResult} />

      <View className="flex-1 bg-screen">
        {selectedThreadDetail ? (
          <ThreadDetailScreen
            selectedThread={selectedThreadDetail}
            screenTone={connectionTone(routeConnectionState)}
            connectionError={routeConnectionError}
            httpBaseUrl={selectedEnvironmentConnection?.httpBaseUrl ?? null}
            bearerToken={selectedEnvironmentConnection?.bearerToken ?? null}
            selectedThreadFeed={composer.selectedThreadFeed}
            activeWorkStartedAt={composer.activeWorkStartedAt}
            activePendingApproval={requests.activePendingApproval}
            respondingApprovalId={requests.respondingApprovalId}
            activePendingUserInput={requests.activePendingUserInput}
            activePendingUserInputDrafts={requests.activePendingUserInputDrafts}
            activePendingUserInputAnswers={requests.activePendingUserInputAnswers}
            respondingUserInputId={requests.respondingUserInputId}
            pendingSecretRequests={requests.pendingSecretRequests}
            draftMessage={composer.draftMessage}
            draftAttachments={composer.draftAttachments}
            connectionStateLabel={routeConnectionState}
            activeThreadBusy={composer.activeThreadBusy}
            environmentId={selectedThread.environmentId}
            projectWorkspaceRoot={selectedThreadProject?.workspaceRoot ?? null}
            selectedThreadQueueCount={composer.selectedThreadQueueCount}
            pendingFollowupCount={followups.length}
            onOpenFollowups={handleOpenFollowups}
            isCompleted={isCompleted}
            onSetThreadGoal={handleSetThreadGoal}
            onSetThreadCompleted={handleSetThreadCompleted}
            onOpenDrawer={handleOpenDrawer}
            onOpenConnectionEditor={handleOpenConnectionEditor}
            onChangeDraftMessage={composer.onChangeDraftMessage}
            onPickDraftImages={composer.onPickDraftImages}
            onNativePasteImages={composer.onNativePasteImages}
            onRemoveDraftImage={composer.onRemoveDraftImage}
            serverConfig={serverConfig}
            onStopThread={commands.onStopThread}
            onSendMessage={handleSendMessage}
            onSteerMessage={handleSteerMessage}
            onSteerQueuedMessage={composer.onSteerQueuedMessage}
            onUpdateThreadModelSelection={commands.onUpdateThreadModelSelection}
            onUpdateThreadRuntimeMode={commands.onUpdateThreadRuntimeMode}
            onUpdateThreadInteractionMode={commands.onUpdateThreadInteractionMode}
            onRespondToApproval={requests.onRespondToApproval}
            onSelectUserInputOption={requests.onSelectUserInputOption}
            onChangeUserInputCustomAnswer={requests.onChangeUserInputCustomAnswer}
            onSubmitUserInput={requests.onSubmitUserInput}
            sideChats={sideChats.sideChats}
            offersSideChat={!sideChats.isSideChat}
            onOpenSideChat={openThread}
            onNewSideChat={handleNewSideChat}
            sideChatOf={sideChatOf}
          />
        ) : (
          <ThreadFeedSkeleton
            goal={goal}
            isCompleted={isCompleted}
            onSetThreadGoal={handleSetThreadGoal}
            onSetThreadCompleted={handleSetThreadCompleted}
            sideChatOf={sideChatOf}
          />
        )}

        <ThreadNavigationDrawerHost
          visible={drawerVisible}
          selectedThreadKey={selectedThreadKey}
          onClose={handleCloseDrawer}
          onSelectThread={handleSelectDrawerThread}
          onStartNewTask={handleStartNewTask}
        />

        <ThreadSnoozeSheet target={snoozeTarget} onClose={handleCloseSnooze} />
      </View>
    </>
  );
}
