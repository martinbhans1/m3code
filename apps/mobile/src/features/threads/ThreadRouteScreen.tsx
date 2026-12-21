import { conversationFollowups } from "../../lib/conversationActions";
import { showChatActions } from "./chatActions";
import {
  pendingThreadCreations,
  usePendingThreadCreations,
} from "../../state/use-pending-thread-creations";
import type { NativeStackNavigationProp } from "expo-router/build/react-navigation/native-stack";
import { markThreadVisited } from "../../state/use-navigation-preferences";
import { Stack, useLocalSearchParams, useNavigation, useRouter } from "expo-router";
import { useCallback, useEffect, useMemo, useState } from "react";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import { pipe } from "effect/Function";
import {
  EnvironmentId,
  ThreadId,
  type ProjectScript,
  type UploadChatAttachment,
} from "@t3tools/contracts";
import { projectScriptCwd, projectScriptRuntimeEnv } from "@t3tools/shared/projectScripts";
import { AppText as Text } from "../../components/AppText";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { ActionSheetIOS, Alert, Platform, Pressable, ScrollView, View } from "react-native";
import { useThemeColor } from "../../lib/useThemeColor";
import { useVcsStatus } from "../../state/use-vcs-status";
import { dismissGitActionResult, useGitActionProgress } from "../../state/use-vcs-action-state";

import { EmptyState } from "../../components/EmptyState";
import { LoadingScreen } from "../../components/LoadingScreen";
import {
  buildThreadFollowupsRoutePath,
  buildThreadReviewRoutePath,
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
  useRemoteConnections,
  useRemoteConnectionStatus,
  useRemoteEnvironmentState,
} from "../../state/use-remote-environment-registry";
import { useKnownTerminalSessions } from "../../state/use-terminal-session";
import { retryThreadDetail, useSelectedThreadDetailState } from "../../state/use-thread-detail";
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
import { ThreadHeader } from "./ThreadHeader";
import { ThreadNavigationDrawer } from "./ThreadNavigationDrawer";
import { ThreadSnoozeSheet, wakeThread, type SnoozeTarget } from "./ThreadSnoozeSheet";
import { formatSnoozeWake, isThreadSnoozed } from "@t3tools/client-runtime";
import { useSelectedThreadCommands } from "../../state/use-selected-thread-commands";
import { useSelectedThreadFollowups } from "../../state/use-selected-thread-followups";
import { useSelectedThreadGitActions } from "../../state/use-selected-thread-git-actions";
import { useSelectedThreadGitState } from "../../state/use-selected-thread-git-state";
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

function OpeningThreadLoadingScreen(props: {
  onRetry?: () => void;
  error?: string;
  title?: string;
}) {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const [timedOut, setTimedOut] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setTimedOut(true), 20_000);
    return () => clearTimeout(timer);
  }, []);
  return (
    <View className="flex-1 bg-screen">
      {props.error || timedOut ? (
        <View className="flex-1 justify-center px-6">
          <EmptyState
            title="Couldn’t open this conversation"
            detail={
              props.error ??
              "Loading is taking longer than expected. You can retry or go back to your chats."
            }
            actionLabel="Retry"
            onAction={props.onRetry}
          />
        </View>
      ) : (
        <LoadingScreen message="Opening thread…" messagePlacement="above-spinner" />
      )}
      {props.title ? (
        <Text
          numberOfLines={1}
          className="absolute text-[17px] font-t3-bold text-foreground"
          style={{ top: insets.top + 20, left: 96, right: 24 }}
        >
          {props.title}
        </Text>
      ) : null}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Back to chats"
        onPress={() => (router.canGoBack() ? router.back() : router.replace("/"))}
        style={{ position: "absolute", top: insets.top + 8, left: 16, padding: 12 }}
      >
        <Text className="font-t3-bold text-foreground">‹ Back</Text>
      </Pressable>
    </View>
  );
}

export function ThreadRouteScreen() {
  const params = useLocalSearchParams<{ environmentId?: string; threadId?: string }>();
  return <DeferredThreadRoute key={`${params.environmentId}:${params.threadId}`} />;
}

function DeferredThreadRoute() {
  const navigation = useNavigation<NativeStackNavigationProp<{ thread: undefined }>>();
  const { selectedThread } = useThreadSelection();
  // Start the detail request while iOS animates the lightweight opening screen.
  useSelectedThreadDetailState();
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const unsubscribe = navigation.addListener("transitionEnd", (event) => {
      if (!event.data.closing) setReady(true);
    });
    // Initial routes and deep links may have no stack transition.
    const fallback = setTimeout(() => setReady(true), 220);
    return () => {
      unsubscribe();
      clearTimeout(fallback);
    };
  }, [navigation]);
  return ready ? (
    <LoadedThreadRoute />
  ) : (
    <OpeningThreadLoadingScreen title={selectedThread?.title} />
  );
}

function LoadedThreadRoute() {
  const { isLoadingSavedConnection, environmentStateById, pendingConnectionError } =
    useRemoteEnvironmentState();
  const { connectionState, connectionError: aggregateConnectionError } =
    useRemoteConnectionStatus();
  const { projects, listedThreads } = useRemoteCatalog();
  const { selectedThread, selectedThreadProject, selectedEnvironmentConnection } =
    useThreadSelection();
  const threadDetailState = useSelectedThreadDetailState();
  const selectedThreadDetail = threadDetailState.data;
  const pendingFollowupCount = useMemo(
    () =>
      conversationFollowups(selectedThreadDetail?.activities ?? []).filter(
        (f) => f.status === "pending",
      ).length,
    [selectedThreadDetail?.activities],
  );
  const { selectedThreadCwd } = useSelectedThreadWorktree();
  const composer = useThreadComposerState();
  const gitState = useSelectedThreadGitState();
  const gitActions = useSelectedThreadGitActions();
  const requests = useSelectedThreadRequests();
  const { followups } = useSelectedThreadFollowups();
  const sideChats = useSelectedThreadSideChats();
  const [startingSideChat, setStartingSideChat] = useState(false);
  const commands = useSelectedThreadCommands({
    refreshSelectedThreadGitStatus: gitActions.refreshSelectedThreadGitStatus,
  });
  const router = useRouter();
  const { onReconnectEnvironment } = useRemoteConnections();
  const [loadAttempt, setLoadAttempt] = useState(0);
  const params = useLocalSearchParams<{
    environmentId?: string | string[];
    threadId?: string | string[];
  }>();
  const [drawerVisible, setDrawerVisible] = useState(false);
  const [snoozeTarget, setSnoozeTarget] = useState<SnoozeTarget | null>(null);
  const environmentIdRaw = firstRouteParam(params.environmentId);
  const environmentId = environmentIdRaw ? EnvironmentId.make(environmentIdRaw) : null;
  const threadId = firstRouteParam(params.threadId);
  const creation = usePendingThreadCreations().find(
    (entry) => entry.key === `${environmentIdRaw}:${threadId}`,
  );
  const attachmentPreviewUris = useMemo(
    () =>
      creation
        ? Object.fromEntries(
            creation.command.message.attachments.map((attachment, index) => [
              `${creation.command.message.messageId}-${index}`,
              attachment.dataUrl,
            ]),
          )
        : undefined,
    [creation],
  );
  useEffect(() => {
    if (environmentIdRaw && threadId) markThreadVisited(`${environmentIdRaw}:${threadId}`);
  }, [environmentIdRaw, threadId]);
  const routeEnvironmentRuntime = environmentId
    ? (environmentStateById[environmentId] ?? null)
    : null;
  const routeConnectionState = routeEnvironmentRuntime?.connectionState ?? connectionState;
  const routeConnectionError =
    pendingConnectionError ?? routeEnvironmentRuntime?.connectionError ?? aggregateConnectionError;
  const missingThreadGraceElapsed = useMissingThreadGraceElapsed(
    environmentId && threadId && !selectedThread ? `${environmentId}:${threadId}` : null,
  );

  const retryOpeningThread = () => {
    setLoadAttempt((attempt) => attempt + 1);
    if (!environmentId || !threadId) return;
    if (routeConnectionState !== "ready") onReconnectEnvironment(environmentId);
    retryThreadDetail({ environmentId, threadId: ThreadId.make(threadId) });
  };

  /* ─── Native header theming ──────────────────────────────────────── */
  const iconColor = String(useThemeColor("--color-icon"));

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

  if (!environmentId || !threadId) {
    return (
      <OpeningThreadLoadingScreen
        key={`${environmentIdRaw}:${threadId}:${loadAttempt}`}
        onRetry={retryOpeningThread}
      />
    );
  }

  if (!selectedThread && creation) {
    return (
      <OpeningThreadLoadingScreen
        key={`${creation.key}:${loadAttempt}`}
        title={creation.command.bootstrap?.createThread?.title}
        error={
          creation.status === "failed"
            ? (creation.error ?? "Couldn’t start this conversation.")
            : undefined
        }
        onRetry={() => {
          setLoadAttempt((value) => value + 1);
          pendingThreadCreations.retry(creation.key);
        }}
      />
    );
  }

  if (!selectedThread) {
    const stillHydrating =
      isLoadingSavedConnection ||
      routeConnectionState === "connecting" ||
      routeConnectionState === "reconnecting" ||
      !missingThreadGraceElapsed;

    if (stillHydrating) {
      return (
        <OpeningThreadLoadingScreen
          key={`${environmentIdRaw}:${threadId}:${loadAttempt}`}
          onRetry={retryOpeningThread}
        />
      );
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

  if (!selectedThreadDetail) {
    const loadError = threadDetailState.isDeleted
      ? "This conversation is no longer available on the computer."
      : threadDetailState.error
        ? "The computer couldn’t load this conversation. Please try again."
        : routeConnectionState === "disconnected"
          ? "The connection to your computer was interrupted. Check your connection and retry."
          : undefined;
    return (
      <OpeningThreadLoadingScreen
        key={`${environmentIdRaw}:${threadId}:${loadAttempt}`}
        onRetry={retryOpeningThread}
        error={loadError}
      />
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

  const isCompleted = selectedThreadDetail.doneAt !== null;
  const goal = selectedThreadDetail.goal;
  const isSnoozed = isThreadSnoozed(selectedThread, Date.now());
  // Snoozed: wake it straight away. Awake: choose how long in the snooze sheet.
  const snoozeLabel = isSnoozed ? "Wake now" : "Snooze…";
  const snoozeOrWake = () => {
    if (isSnoozed) void wakeThread(selectedThread);
    else setSnoozeTarget(selectedThread);
  };
  // Long-press on the title: everything about the conversation itself, as
  // opposed to the git and terminal controls in the toolbar below.
  const openThreadActions = () => {
    // The header shows branch and git state, so the snooze wake time is shown here.
    const actionsMessage = [
      isSnoozed
        ? `Snoozed · wakes ${formatSnoozeWake(selectedThread.snoozedUntil!, { now: Date.now() })}`
        : null,
      goal ? `Goal: ${goal}` : "No goal yet",
    ]
      .filter(Boolean)
      .join("\n");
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
        selectedThreadDetail.title,
      );
    const offersSideChat = !sideChats.isSideChat;
    // Pin, archive and delete live in the shared conversation menu.
    const moreActions = () =>
      showChatActions(
        { ...selectedThreadDetail, environmentId: selectedThread.environmentId },
        () => router.replace("/"),
      );
    if (Platform.OS !== "ios") {
      // Android has no text prompt; the goal line above the feed edits it there.
      // Android alerts show at most three buttons, so when a side chat is on
      // offer it takes Cancel's place; tapping outside the alert still cancels.
      Alert.alert(
        selectedThreadDetail.title,
        actionsMessage,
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
      "More…",
      "Cancel",
    ];
    ActionSheetIOS.showActionSheetWithOptions(
      {
        title: selectedThreadDetail.title,
        message: actionsMessage,
        options,
        cancelButtonIndex: options.length - 1,
      },
      (index) => {
        if (index === 0) void commands.onSetThreadCompleted(!isCompleted);
        else if (index === 1) snoozeOrWake();
        else if (index === 2) editGoal();
        else if (index === 3) rename();
        else if (index === 4 && offersSideChat) handleNewSideChat();
        else if (index === options.length - 2) moreActions();
      },
    );
  };

  return (
    <>
      <Stack.Screen
        options={{
          headerShown: true,
          headerTransparent: true,
          headerStyle: { backgroundColor: "transparent" },
          headerShadowVisible: false,
          headerTintColor: iconColor,
          headerBackTitle: "",
          headerTitle: () => (
            <ThreadHeader
              environmentId={selectedThread.environmentId}
              title={selectedThreadDetail.title}
              branch={selectedThreadDetail.branch}
              status={gitStatus.data}
              followupCount={pendingFollowupCount}
              onOpenFollowups={() =>
                router.push({
                  pathname: "/threads/[environmentId]/[threadId]/actions",
                  params: { environmentId, threadId, section: "followups" },
                })
              }
              onOpenReview={() => router.push(buildThreadReviewRoutePath(selectedThread))}
              onOpenGit={() =>
                router.push({
                  pathname: "/threads/[environmentId]/[threadId]/git",
                  params: { environmentId, threadId },
                })
              }
              onLongPress={openThreadActions}
            />
          ),
        }}
      />

      <ThreadGitControls
        currentBranch={selectedThreadDetail.branch}
        gitStatus={gitStatus.data}
        gitOperationLabel={gitState.gitOperationLabel}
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
        <ThreadDetailScreen
          attachmentPreviewUris={attachmentPreviewUris}
          onEditCreation={() => {
            if (!creation) return;
            pendingThreadCreations.complete(creation.key);
            router.replace({
              pathname: "/new/draft",
              params: {
                environmentId: creation.environmentId,
                projectId: creation.command.bootstrap!.createThread!.projectId,
                title: selectedThreadProject?.title ?? "New conversation",
              },
            });
          }}
          creationStatus={creation?.status}
          creationError={creation?.error}
          onRetryCreation={() => {
            if (creation) pendingThreadCreations.retry(creation.key);
          }}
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
          questionQueue={requests.questionQueue}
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
          onOpenFollowups={() => router.push(buildThreadFollowupsRoutePath(selectedThread))}
          isCompleted={isCompleted}
          onSetThreadGoal={(text) => void commands.onSetThreadGoal(text)}
          onSetThreadCompleted={(completed) => void commands.onSetThreadCompleted(completed)}
          queueHasErrors={composer.selectedThreadQueuedMessages.some((m) => !!m.error)}
          onOpenDrawer={handleOpenDrawer}
          onOpenConnectionEditor={handleOpenConnectionEditor}
          onReconnect={() => {
            if (environmentId) onReconnectEnvironment(environmentId);
          }}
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

        <ThreadNavigationDrawer
          visible={drawerVisible}
          projects={projects}
          threads={listedThreads}
          selectedThreadKey={selectedThreadKey}
          onClose={() => setDrawerVisible(false)}
          onAddConnection={() => router.push("/connections/new")}
          onSelectThread={(thread) => {
            router.replace(buildThreadRoutePath(thread));
          }}
          onStartNewTask={() => router.push("/new")}
          onNewThread={(project) =>
            router.push({
              pathname: "/new/draft",
              params: {
                environmentId: project.environmentId,
                projectId: project.id,
                title: project.title,
              },
            })
          }
        />

        <ThreadSnoozeSheet target={snoozeTarget} onClose={() => setSnoozeTarget(null)} />
      </View>
    </>
  );
}
