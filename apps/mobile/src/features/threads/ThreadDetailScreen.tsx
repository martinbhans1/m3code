import { useForegroundClock } from "../../state/use-foreground-clock";
import type {
  ApprovalRequestId,
  EnvironmentId,
  MessageId,
  ModelSelection,
  OrchestrationThread,
  OrchestrationThreadShell,
  ProviderApprovalDecision,
  ProviderInteractionMode,
  RuntimeMode,
  ServerConfig as T3ServerConfig,
  ThreadId,
} from "@t3tools/contracts";
import type { PendingSecretRequest } from "@t3tools/client-runtime";
import { formatElapsed } from "@t3tools/shared/orchestrationTiming";
import * as Haptics from "expo-haptics";
import { useHeaderHeight } from "expo-router/build/react-navigation/elements";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { SymbolView } from "expo-symbols";
import {
  Pressable,
  ScrollView,
  TextInput,
  View,
  type GestureResponderEvent,
  type LayoutChangeEvent,
} from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import { KeyboardStickyView, useKeyboardState } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { runOnJS } from "react-native-reanimated";

import { AppText as Text } from "../../components/AppText";
import type { ComposerEditorHandle } from "../../components/ComposerEditor";
import type { StatusTone } from "../../components/StatusPill";
import type { DraftComposerAttachment } from "../../lib/composerImages";
import type { MobileLayoutVariant } from "../../lib/mobileLayout";
import { resolveThreadFeedBottomInset } from "../../lib/threadFeedLayout";
import type {
  PendingApproval,
  PendingUserInput,
  PendingUserInputDraftAnswer,
  ThreadFeedEntry,
} from "../../lib/threadActivity";
import { PendingApprovalCard } from "./PendingApprovalCard";
import { PendingUserInputCard } from "./PendingUserInputCard";
import { SecretRequestCard } from "./SecretRequestCard";
import {
  COMPOSER_COLLAPSED_CHROME,
  COMPOSER_EXPANDED_CHROME,
  ThreadComposer,
} from "./ThreadComposer";
import { ThreadFeed } from "./ThreadFeed";
import { ThreadGoalBar } from "./ThreadGoalBar";
import { SIDE_CHATS_ROW_HEIGHT, ThreadSideChatBar, ThreadSideChatsRow } from "./ThreadSideChats";

export interface ThreadDetailScreenProps {
  readonly selectedThread: OrchestrationThread;
  readonly screenTone: StatusTone;
  readonly connectionError: string | null;
  readonly httpBaseUrl: string | null;
  readonly bearerToken: string | null;
  readonly selectedThreadFeed: ReadonlyArray<ThreadFeedEntry>;
  readonly activeWorkStartedAt: string | null;
  readonly activePendingApproval: PendingApproval | null;
  readonly respondingApprovalId: ApprovalRequestId | null;
  readonly activePendingUserInput: PendingUserInput | null;
  readonly activePendingUserInputDrafts: Record<string, PendingUserInputDraftAnswer>;
  readonly activePendingUserInputAnswers: Record<string, string> | null;
  readonly respondingUserInputId: ApprovalRequestId | null;
  readonly pendingSecretRequests: ReadonlyArray<PendingSecretRequest>;
  readonly draftMessage: string;
  readonly draftAttachments: ReadonlyArray<DraftComposerAttachment>;
  readonly connectionStateLabel: "ready" | "connecting" | "reconnecting" | "disconnected" | "idle";
  readonly activeThreadBusy: boolean;
  readonly environmentId: EnvironmentId;
  readonly projectWorkspaceRoot: string | null;
  readonly selectedThreadQueueCount: number;
  readonly pendingFollowupCount: number;
  readonly onOpenFollowups: () => void;
  /** Whether the user has marked the conversation completed. */
  readonly isCompleted: boolean;
  readonly onSetThreadGoal: (goal: string) => void;
  readonly onSetThreadCompleted: (completed: boolean) => void;
  readonly serverConfig: T3ServerConfig | null;
  readonly layoutVariant?: MobileLayoutVariant;
  readonly onOpenDrawer: () => void;
  readonly onOpenConnectionEditor: () => void;
  readonly onChangeDraftMessage: (value: string) => void;
  readonly onPickDraftImages: () => Promise<void>;
  readonly onNativePasteImages: (uris: ReadonlyArray<string>) => Promise<void>;
  readonly onRemoveDraftImage: (imageId: string) => void;
  readonly onStopThread: () => Promise<void>;
  readonly onSendMessage: () => void;
  readonly onSteerMessage: () => void;
  readonly onSteerQueuedMessage: (messageId: MessageId) => void;
  readonly onUpdateThreadModelSelection: (modelSelection: ModelSelection) => Promise<void>;
  readonly onUpdateThreadRuntimeMode: (runtimeMode: RuntimeMode) => Promise<void>;
  readonly onUpdateThreadInteractionMode: (
    interactionMode: ProviderInteractionMode,
  ) => Promise<void>;
  readonly onRespondToApproval: (
    requestId: ApprovalRequestId,
    decision: ProviderApprovalDecision,
  ) => Promise<void>;
  readonly onSelectUserInputOption: (
    requestId: ApprovalRequestId,
    questionId: string,
    label: string,
  ) => void;
  readonly onChangeUserInputCustomAnswer: (
    requestId: ApprovalRequestId,
    questionId: string,
    customAnswer: string,
  ) => void;
  readonly onSubmitUserInput: () => Promise<void>;
  /** This conversation's side chats. Empty in a side chat: they do not nest. */
  readonly sideChats: ReadonlyArray<OrchestrationThreadShell>;
  /** Whether `/side` and "New side chat" are offered here. */
  readonly offersSideChat: boolean;
  readonly onOpenSideChat: (threadId: ThreadId) => void;
  readonly onNewSideChat: () => void;
  /** Set when this thread is itself a side chat: the conversation it belongs to. */
  readonly sideChatOf: {
    readonly parentTitle: string;
    readonly canAddToChat: boolean;
    readonly onOpenParent: () => void;
    readonly onAddToChat: () => void;
  } | null;
  readonly showContent?: boolean;
}

function latestStreamingAssistantMessage(
  feed: ReadonlyArray<ThreadFeedEntry>,
): { readonly id: string; readonly textLength: number } | null {
  for (let index = feed.length - 1; index >= 0; index -= 1) {
    const entry = feed[index];
    if (entry?.type !== "message") {
      continue;
    }
    if (entry.message.role !== "assistant" || !entry.message.streaming) {
      continue;
    }
    return {
      id: entry.message.id,
      textLength: entry.message.text.length,
    };
  }

  return null;
}

function useStreamingHaptics(threadId: ThreadId, feed: ReadonlyArray<ThreadFeedEntry>) {
  const lastStreamingAssistantRef = useRef<{
    readonly id: string;
    readonly textLength: number;
  } | null>(null);
  const lastStreamHapticAtRef = useRef(0);
  const hydratedRef = useRef(false);
  const previousThreadIdRef = useRef(threadId);

  useEffect(() => {
    if (previousThreadIdRef.current !== threadId) {
      previousThreadIdRef.current = threadId;
      hydratedRef.current = false;
    }

    const latestStreamingMessage = latestStreamingAssistantMessage(feed);

    if (!hydratedRef.current) {
      hydratedRef.current = true;
      lastStreamingAssistantRef.current = latestStreamingMessage;
      return;
    }

    if (!latestStreamingMessage) {
      lastStreamingAssistantRef.current = null;
      return;
    }

    const previousStreamingMessage = lastStreamingAssistantRef.current;
    lastStreamingAssistantRef.current = latestStreamingMessage;

    const isNewStream = previousStreamingMessage?.id !== latestStreamingMessage.id;
    const textGrew =
      previousStreamingMessage?.id === latestStreamingMessage.id &&
      latestStreamingMessage.textLength > previousStreamingMessage.textLength;

    if (!isNewStream && !textGrew) {
      return;
    }

    const now = Date.now();
    if (!isNewStream && now - lastStreamHapticAtRef.current < 320) {
      return;
    }

    lastStreamHapticAtRef.current = now;
    void Haptics.selectionAsync();
  }, [threadId, feed]);
}

const WORKING_INDICATOR_HEIGHT = 44;

const WorkingDurationPill = memo(function WorkingDurationPill(props: {
  readonly startedAt: string;
}) {
  const nowMs = useForegroundClock();

  const durationLabel = formatElapsed(props.startedAt, new Date(nowMs).toISOString()) ?? "0s";

  return (
    <View className="px-4 pb-2" style={{ flexShrink: 0 }}>
      <View className="self-start rounded-full border border-neutral-200/80 bg-neutral-50/90 px-3 py-2 dark:border-white/[0.08] dark:bg-white/[0.04]">
        <View className="flex-row items-center gap-2">
          <View className="flex-row items-center gap-1">
            <View className="h-1.5 w-1.5 rounded-full bg-neutral-400 dark:bg-neutral-500" />
            <View className="h-1.5 w-1.5 rounded-full bg-neutral-400/80 dark:bg-neutral-500/80" />
            <View className="h-1.5 w-1.5 rounded-full bg-neutral-400/60 dark:bg-neutral-500/60" />
          </View>
          <Text className="font-t3-medium text-xs text-neutral-600 dark:text-neutral-400">
            Working for {durationLabel}
          </Text>
        </View>
      </View>
    </View>
  );
});

const SuggestedTasksPill = memo(function SuggestedTasksPill(props: {
  readonly count: number;
  readonly onPress: () => void;
}) {
  return (
    <View className="ml-auto px-4 pb-2" style={{ flexShrink: 0 }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Show ${props.count} suggested task${props.count === 1 ? "" : "s"}`}
        className="flex-row items-center gap-1.5 rounded-full border border-neutral-200/80 bg-neutral-50/90 px-3 py-2 dark:border-white/[0.08] dark:bg-white/[0.04]"
        onPress={props.onPress}
      >
        <SymbolView name="lightbulb" size={13} tintColor="#d97706" type="monochrome" />
        <Text className="font-t3-medium text-xs text-neutral-600 dark:text-neutral-400">
          {props.count} suggested
        </Text>
      </Pressable>
    </View>
  );
});

export const ThreadDetailScreen = memo(function ThreadDetailScreen(props: ThreadDetailScreenProps) {
  const { onOpenDrawer } = props;

  const insets = useSafeAreaInsets();
  const headerHeight = useHeaderHeight();
  const hasRequests = Boolean(
    props.activePendingApproval ||
    props.activePendingUserInput ||
    props.pendingSecretRequests.length,
  );
  const keyboardHeight = useKeyboardState((state) => state.height);
  const requestsRef = useRef<ScrollView>(null);
  const requestContentRef = useRef<View>(null);
  const firstRequestId =
    props.pendingSecretRequests[0]?.secretRequestId ??
    props.activePendingApproval?.requestId ??
    props.activePendingUserInput?.requestId;
  useEffect(() => {
    requestsRef.current?.scrollTo({ y: 0, animated: false });
  }, [firstRequestId]);

  const handleRequestsLayout = useCallback(
    (event: LayoutChangeEvent) => {
      const content = requestContentRef.current;
      if (!content || !keyboardHeight) return;
      // The viewport shrinks when typing. Keep the focused field above the composer.
      const height = event.nativeEvent.layout.height;
      TextInput.State.currentlyFocusedInput()?.measureLayout(
        content,
        (_, y, _width, fieldHeight) => {
          requestsRef.current?.scrollTo({
            y: Math.max(0, y + fieldHeight + 8 - height),
            animated: false,
          });
        },
      );
    },
    [keyboardHeight],
  );
  const agentLabel = `${props.selectedThread.modelSelection.instanceId} agent`;
  const composerRef = useRef<ComposerEditorHandle>(null);
  const feedTouchStartRef = useRef<{ pageX: number; pageY: number } | null>(null);
  const [composerExpanded, setComposerExpanded] = useState(false);
  const composerBottomInset = composerExpanded ? 0 : Math.max(insets.bottom, 12);
  const composerChrome = composerExpanded ? COMPOSER_EXPANDED_CHROME : COMPOSER_COLLAPSED_CHROME;
  const composerOverlapHeight = composerChrome + composerBottomInset;
  const activeWorkIndicatorHeight =
    props.activeWorkStartedAt || props.pendingFollowupCount > 0 ? WORKING_INDICATOR_HEIGHT : 0;
  const sideChatsRowHeight = props.sideChats.length > 0 ? SIDE_CHATS_ROW_HEIGHT : 0;
  const estimatedOverlayHeight =
    composerOverlapHeight + activeWorkIndicatorHeight + sideChatsRowHeight;
  const [measuredOverlayHeight, setMeasuredOverlayHeight] = useState(0);
  // The goal line floats under the header, so the feed starts below it.
  const [goalBarHeight, setGoalBarHeight] = useState(0);
  const handleGoalBarLayout = useCallback((event: LayoutChangeEvent) => {
    const nextHeight = Math.ceil(event.nativeEvent.layout.height);
    setGoalBarHeight((current) => (Math.abs(current - nextHeight) > 1 ? nextHeight : current));
  }, []);
  const showContent = props.showContent ?? true;
  const layoutVariant = props.layoutVariant ?? "compact";
  const isSplitLayout = layoutVariant === "split";
  const selectedInstanceId = props.selectedThread.modelSelection.instanceId;
  useStreamingHaptics(props.selectedThread.id, props.selectedThreadFeed);
  const feedBottomInset = resolveThreadFeedBottomInset({
    estimatedOverlayHeight,
    measuredOverlayHeight,
    gap: 8,
  });
  const selectedProviderSkills = useMemo(
    () =>
      props.serverConfig?.providers.find((provider) => provider.instanceId === selectedInstanceId)
        ?.skills ?? [],
    [props.serverConfig, selectedInstanceId],
  );

  const completeDrawerGesture = useCallback(() => {
    void Haptics.selectionAsync();
    onOpenDrawer();
  }, [onOpenDrawer]);

  const drawerGestureThreshold = 80;
  const headerDrawerGesture = useMemo(
    () =>
      Gesture.Pan()
        .enabled(!isSplitLayout)
        .hitSlop({ left: 0, width: 40 })
        .activeOffsetX([10, 999])
        .failOffsetY([-24, 24])
        .onEnd((event) => {
          const translationX = Math.max(event.translationX, 0);
          if (event.y < drawerGestureThreshold && translationX > 56) {
            runOnJS(completeDrawerGesture)();
          }
        }),
    [completeDrawerGesture, isSplitLayout],
  );

  const handleOverlayLayout = useCallback((event: LayoutChangeEvent) => {
    const nextHeight = Math.ceil(event.nativeEvent.layout.height);
    setMeasuredOverlayHeight((current) =>
      Math.abs(current - nextHeight) > 1 ? nextHeight : current,
    );
  }, []);

  const collapseComposer = useCallback(() => {
    composerRef.current?.blur();
  }, []);

  const handleFeedTouchStart = useCallback((event: GestureResponderEvent) => {
    feedTouchStartRef.current = {
      pageX: event.nativeEvent.pageX,
      pageY: event.nativeEvent.pageY,
    };
  }, []);

  const handleFeedTouchMove = useCallback((event: GestureResponderEvent) => {
    const start = feedTouchStartRef.current;
    if (!start) {
      return;
    }
    const deltaX = event.nativeEvent.pageX - start.pageX;
    const deltaY = event.nativeEvent.pageY - start.pageY;
    if (Math.hypot(deltaX, deltaY) > 8) {
      feedTouchStartRef.current = null;
    }
  }, []);

  const handleFeedTouchEnd = useCallback(() => {
    if (feedTouchStartRef.current) {
      collapseComposer();
    }
    feedTouchStartRef.current = null;
  }, [collapseComposer]);

  const handleFeedTouchCancel = useCallback(() => {
    feedTouchStartRef.current = null;
  }, []);

  return (
    <GestureDetector gesture={headerDrawerGesture}>
      <View className="flex-1">
        {showContent ? (
          <View
            style={{ flex: 1 }}
            onTouchStart={handleFeedTouchStart}
            onTouchMove={handleFeedTouchMove}
            onTouchEnd={handleFeedTouchEnd}
            onTouchCancel={handleFeedTouchCancel}
          >
            <ThreadFeed
              key={props.selectedThread.id}
              threadId={props.selectedThread.id}
              environmentId={props.environmentId}
              feed={props.selectedThreadFeed}
              httpBaseUrl={props.httpBaseUrl}
              bearerToken={props.bearerToken}
              agentLabel={agentLabel}
              latestTurn={props.selectedThread.latestTurn}
              contentTopInset={headerHeight + goalBarHeight}
              contentBottomInset={feedBottomInset}
              layoutVariant={layoutVariant}
              composerExpanded={composerExpanded}
              skills={selectedProviderSkills}
              {...(props.connectionStateLabel === "ready"
                ? { onSteerQueuedMessage: props.onSteerQueuedMessage }
                : {})}
              onOpenSideChat={props.onOpenSideChat}
            />
          </View>
        ) : (
          <View style={{ flex: 1 }} />
        )}

        {showContent && props.sideChatOf ? (
          <ThreadSideChatBar
            key={props.selectedThread.id}
            parentTitle={props.sideChatOf.parentTitle}
            canAddToChat={props.sideChatOf.canAddToChat}
            top={headerHeight}
            onOpenParent={props.sideChatOf.onOpenParent}
            onAddToChat={props.sideChatOf.onAddToChat}
            onLayout={handleGoalBarLayout}
          />
        ) : showContent ? (
          <ThreadGoalBar
            key={props.selectedThread.id}
            goal={props.selectedThread.goal}
            isCompleted={props.isCompleted}
            top={headerHeight}
            onSetGoal={props.onSetThreadGoal}
            onSetCompleted={props.onSetThreadCompleted}
            onLayout={handleGoalBarLayout}
          />
        ) : null}

        {/* Floating composer — sticks to keyboard via KeyboardStickyView */}
        {showContent ? (
          <KeyboardStickyView
            pointerEvents="box-none"
            style={{
              position: "absolute",
              bottom: 0,
              left: 0,
              right: 0,
              // StickyView translates the whole stack up by the keyboard height.
              top: hasRequests ? headerHeight + goalBarHeight + keyboardHeight + 8 : undefined,
              justifyContent: "flex-end",
            }}
            offset={{ closed: 0, opened: 0 }}
          >
            <View onLayout={handleOverlayLayout} style={{ flexShrink: 1 }}>
              <ThreadSideChatsRow
                sideChats={props.sideChats}
                onOpenSideChat={props.onOpenSideChat}
                onNewSideChat={props.onNewSideChat}
              />

              {props.activeWorkStartedAt || props.pendingFollowupCount > 0 ? (
                <View className="flex-row items-center">
                  {props.activeWorkStartedAt ? (
                    <WorkingDurationPill startedAt={props.activeWorkStartedAt} />
                  ) : null}
                  {props.pendingFollowupCount > 0 ? (
                    <SuggestedTasksPill
                      count={props.pendingFollowupCount}
                      onPress={props.onOpenFollowups}
                    />
                  ) : null}
                </View>
              ) : null}

              {hasRequests ? (
                <ScrollView
                  ref={requestsRef}
                  onLayout={handleRequestsLayout}
                  style={{ flexGrow: 0, flexShrink: 1, marginHorizontal: 16, marginBottom: 12 }}
                  contentInsetAdjustmentBehavior="never"
                  keyboardShouldPersistTaps="handled"
                  keyboardDismissMode="on-drag"
                  alwaysBounceVertical={false}
                >
                  <View ref={requestContentRef} collapsable={false} style={{ gap: 12 }}>
                    {props.pendingSecretRequests.map((request) => (
                      <SecretRequestCard
                        key={request.secretRequestId}
                        environmentId={props.environmentId}
                        threadId={props.selectedThread.id}
                        request={request}
                      />
                    ))}
                    {props.activePendingApproval ? (
                      <PendingApprovalCard
                        approval={props.activePendingApproval}
                        respondingApprovalId={props.respondingApprovalId}
                        onRespond={props.onRespondToApproval}
                      />
                    ) : null}
                    {props.activePendingUserInput ? (
                      <PendingUserInputCard
                        pendingUserInput={props.activePendingUserInput}
                        drafts={props.activePendingUserInputDrafts}
                        answers={props.activePendingUserInputAnswers}
                        respondingUserInputId={props.respondingUserInputId}
                        onSelectOption={props.onSelectUserInputOption}
                        onChangeCustomAnswer={props.onChangeUserInputCustomAnswer}
                        onSubmit={props.onSubmitUserInput}
                      />
                    ) : null}
                  </View>
                </ScrollView>
              ) : null}

              <ThreadComposer
                editorRef={composerRef}
                draftMessage={props.draftMessage}
                draftAttachments={props.draftAttachments}
                placeholder="Ask the repo agent, or run a command…"
                connectionState={props.connectionStateLabel}
                selectedThread={props.selectedThread}
                serverConfig={props.serverConfig}
                queueCount={props.selectedThreadQueueCount}
                activeThreadBusy={props.activeThreadBusy}
                environmentId={props.environmentId}
                projectCwd={props.projectWorkspaceRoot}
                offersSideChat={props.offersSideChat}
                sideChats={props.sideChats}
                bottomInset={composerBottomInset}
                onChangeDraftMessage={props.onChangeDraftMessage}
                onPickDraftImages={props.onPickDraftImages}
                onNativePasteImages={props.onNativePasteImages}
                onRemoveDraftImage={props.onRemoveDraftImage}
                onStopThread={props.onStopThread}
                onSendMessage={props.onSendMessage}
                onSteerMessage={props.onSteerMessage}
                onUpdateModelSelection={props.onUpdateThreadModelSelection}
                onUpdateRuntimeMode={props.onUpdateThreadRuntimeMode}
                onUpdateInteractionMode={props.onUpdateThreadInteractionMode}
                onExpandedChange={setComposerExpanded}
              />
            </View>
          </KeyboardStickyView>
        ) : null}
      </View>
    </GestureDetector>
  );
});
