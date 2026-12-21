import { useThemeColor } from "../../lib/useThemeColor";
import { CollapsibleUserMessage } from "./CollapsibleUserMessage";
import { useMarkdownStyles } from "./ThreadFeed";
import {
  SelectableMarkdownText,
  hasNativeSelectableMarkdownText,
} from "../../native/SelectableMarkdownText";
import { resolveOrchestratorThreadAccess } from "@t3tools/shared/orchestratorAccess";
import { useServerSettings } from "../../state/use-server-settings";
import { ControlPillMenu } from "../../components/ControlPill";
import { useMemo, useRef, useState, useEffect } from "react";
import { ActivityIndicator, Alert, Pressable, ScrollView, Share, View } from "react-native";
import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import {
  CommandId,
  type OrchestrationFollowup,
  type OrchestrationProposedPlan,
  type ThreadId,
} from "@t3tools/contracts";
import {
  buildFollowupPrompt,
  buildFollowupThreadTitle,
  sortFollowupsByRecency,
} from "@t3tools/shared/followup";
import {
  buildPlanImplementationPrompt,
  buildCollapsedProposedPlanPreviewMarkdown,
  buildPlanImplementationThreadTitle,
} from "@t3tools/shared/proposedPlan";
import { AppText as Text } from "../../components/AppText";
import { useThreadSelection } from "../../state/use-thread-selection";
import { useSelectedThreadDetail } from "../../state/use-thread-detail";
import { useThreadComposerState } from "../../state/use-thread-composer-state";
import { getEnvironmentClient } from "../../state/environment-session-registry";
import { useRemoteCatalog } from "../../state/use-remote-catalog";
import { conversationFollowups } from "../../lib/conversationActions";
import { buildThreadRoutePath } from "../../lib/routes";
import { uuidv4 } from "../../lib/uuid";
import { showChatActions } from "./chatActions";
import { useProjectActions } from "./use-project-actions";

type ActionsSection = "followups" | "queue" | "plans" | "conversation";
const SECTIONS: readonly ActionsSection[] = ["followups", "queue", "plans", "conversation"];
const SECTION_TITLES = {
  followups: "Follow-ups",
  queue: "Queued messages",
  plans: "Plans",
  conversation: "Conversation",
};

export function ConversationActionsScreen() {
  const params = useLocalSearchParams<{ section?: string }>();
  const [section, setSection] = useState<ActionsSection>(
    SECTIONS.find((value) => value === params.section) ?? "followups",
  );
  const [sortOrder, setSortOrder] = useState<"newest" | "oldest">("newest");
  const [showHistory, setShowHistory] = useState(false);
  const scrollRef = useRef<ScrollView>(null);
  useEffect(() => {
    scrollRef.current?.scrollTo({ y: 0, animated: false });
  }, [section]);
  const { selectedThread: shell, selectedThreadProject: project } = useThreadSelection();
  const thread = useSelectedThreadDetail();
  const composer = useThreadComposerState();
  const server = useServerSettings(shell?.environmentId ?? null);
  const { projects } = useRemoteCatalog();
  const { onCreateThreadWithOptions } = useProjectActions();
  const router = useRouter();
  const markdown = useMarkdownStyles();
  const cardColor = useThemeColor("--color-card");
  const mutedColor = useThemeColor("--color-foreground-muted");
  const [busy, setBusy] = useState<string | null>(null);
  const lock = useRef(false);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const followups = useMemo(
    () => (thread ? conversationFollowups(thread.activities) : []),
    [thread],
  );
  const sortedFollowups = useMemo(
    () => sortFollowupsByRecency(followups, sortOrder),
    [followups, sortOrder],
  );
  const pendingCount = followups.filter((f) => f.status === "pending").length;
  const visibleFollowups = showHistory
    ? sortedFollowups
    : sortedFollowups.filter((f) => f.status === "pending");
  if (!thread || !shell || !project)
    return (
      <View className="flex-1 bg-sheet justify-center">
        <ActivityIndicator />
      </View>
    );
  const client = () => {
    const c = getEnvironmentClient(shell.environmentId);
    if (!c) throw new Error("Reconnect to your desktop and try again.");
    return c;
  };
  const run = async (id: string, action: () => Promise<unknown>) => {
    if (lock.current) return;
    lock.current = true;
    setBusy(id);
    try {
      await action();
    } catch (e) {
      Alert.alert("Could not complete action", e instanceof Error ? e.message : "Try again.");
    } finally {
      lock.current = false;
      setBusy(null);
    }
  };
  const openThread = (id: ThreadId) =>
    router.replace(buildThreadRoutePath({ environmentId: shell.environmentId, threadId: id }));
  const updateFollowup = (
    f: OrchestrationFollowup,
    status: OrchestrationFollowup["status"],
    implementationThreadId: ThreadId | null = f.implementationThreadId,
  ) =>
    client().orchestration.dispatchCommand({
      type: "thread.followup.upsert",
      commandId: CommandId.make(uuidv4()),
      threadId: thread.id,
      followup: { ...f, status, implementationThreadId, updatedAt: new Date().toISOString() },
      createdAt: new Date().toISOString(),
    });
  const startNew = (
    target: typeof project,
    prompt: string,
    title: string,
    plan?: OrchestrationProposedPlan,
    f?: OrchestrationFollowup,
    handoff = false,
  ) => {
    if (lock.current) return;
    lock.current = true;
    const commandId = CommandId.make(uuidv4());

    const sourceCommandId = CommandId.make(uuidv4());
    const targetCommandId = CommandId.make(uuidv4());
    const now = new Date().toISOString();
    const result = onCreateThreadWithOptions({
      project: target,
      modelSelection: thread.modelSelection,
      envMode: "local",
      branch: target.id === project.id ? thread.branch : null,
      worktreePath: target.id === project.id ? thread.worktreePath : null,
      runtimeMode: thread.runtimeMode,
      interactionMode: "default",
      initialMessageText: prompt,
      initialAttachments: [],
      title,
      ...(plan ? { sourceProposedPlan: { threadId: thread.id, planId: plan.id } } : {}),
      onAccepted: async (id) => {
        if (f)
          await client().orchestration.dispatchCommand({
            type: "thread.followup.upsert",
            commandId,
            threadId: thread.id,
            followup: { ...f, status: "spunOff", implementationThreadId: id, updatedAt: now },
            createdAt: now,
          });
        if (handoff) {
          // Stable IDs let a creation retry repair either half without duplicate handoffs.
          await client().orchestration.dispatchCommand({
            type: "thread.handoff.record",
            commandId: sourceCommandId,
            threadId: thread.id,
            handoff: {
              direction: "continuedIn",
              counterpartThreadId: id,
              counterpartTitle: title,
              followupId: f?.id ?? null,
              createdAt: now,
            },
            createdAt: now,
          });
          await client().orchestration.dispatchCommand({
            type: "thread.handoff.record",
            commandId: targetCommandId,
            threadId: id,
            handoff: {
              direction: "spunOffFrom",
              counterpartThreadId: thread.id,
              counterpartTitle: thread.title,
              followupId: f?.id ?? null,
              createdAt: now,
            },
            createdAt: now,
          });
        }
      },
    });
    lock.current = false;
    if (result) openThread(result.threadId);
    else
      Alert.alert(
        "Could not start conversation",
        "Check the desktop connection and project model.",
      );
  };
  const chooseProject = (f: OrchestrationFollowup, extra = "", handoff = false) => {
    const choices = projects.filter((p) => p.environmentId === shell.environmentId);
    Alert.alert("Start follow-up in…", undefined, [
      ...choices.map((p) => ({
        text: p.title,
        onPress: () =>
          startNew(
            p,
            buildFollowupPrompt(f, extra),
            buildFollowupThreadTitle(f),
            undefined,
            f,
            handoff,
          ),
      })),
      { text: "Cancel", style: "cancel" as const },
    ]);
  };
  const button = (label: string, onPress: () => void, disabled = busy !== null) => (
    <Pressable
      accessibilityRole="button"
      disabled={disabled}
      onPress={onPress}
      className="rounded-xl bg-subtle px-3 py-3"
      style={{ opacity: disabled ? 0.4 : 1 }}
    >
      <Text className="text-[13px] font-t3-bold text-foreground">{label}</Text>
    </Pressable>
  );
  return (
    <View collapsable={false} className="flex-1 bg-sheet">
      <Stack.Screen options={{ headerTitle: SECTION_TITLES[section] }} />
      <Stack.Toolbar placement="right">
        <Stack.Toolbar.Button
          icon="xmark"
          accessibilityLabel="Close drawer"
          onPress={() => router.back()}
        />
      </Stack.Toolbar>
      <View className="flex-row flex-wrap gap-2 px-5 py-3">
        {SECTIONS.map((value) => (
          <Pressable
            key={value}
            accessibilityRole="button"
            accessibilityState={{ selected: section === value }}
            onPress={() => setSection(value)}
            className={
              section === value
                ? "rounded-full bg-subtle-strong px-3 py-3"
                : "rounded-full bg-subtle px-3 py-3"
            }
          >
            <Text className="text-[12px] font-t3-bold">
              {value === "followups"
                ? `Tasks · ${pendingCount}`
                : value === "queue"
                  ? `Queue · ${composer.selectedThreadQueuedMessages.length}`
                  : SECTION_TITLES[value]}
            </Text>
          </Pressable>
        ))}
      </View>
      <ScrollView
        ref={scrollRef}
        style={{ flex: 1 }}
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={{ padding: 20, paddingBottom: 40, gap: 20 }}
      >
        {section === "conversation" ? (
          <>
            {server.settings ? (
              <View className="rounded-2xl bg-card p-4 gap-3">
                <Text className="font-t3-bold text-foreground">Orchestrator access</Text>
                <ControlPillMenu
                  title="Conversation access"
                  actions={[
                    { id: "inherit", title: "Use desktop default" },
                    { id: "none", title: "Private" },
                    { id: "watch", title: "Read only" },
                    { id: "control", title: "Read & steer" },
                  ].map((o) => ({
                    ...o,
                    disabled: server.busy,
                    state:
                      (server.settings!.orchestratorThreadAccess[thread.id] ?? "inherit") === o.id
                        ? "on"
                        : "off",
                  }))}
                  onPressAction={({ nativeEvent }) => {
                    void server.update({
                      orchestratorThreadAccessEntry: {
                        threadId: thread.id,
                        access:
                          nativeEvent.event === "inherit"
                            ? null
                            : (nativeEvent.event as "none" | "watch" | "control"),
                      },
                    });
                  }}
                >
                  <View className="py-3">
                    <Text className="text-foreground">
                      {server.settings.orchestratorThreadAccess[thread.id] ??
                        `Default: ${server.settings.defaultOrchestratorThreadAccess}`}{" "}
                      ▾
                    </Text>
                  </View>
                </ControlPillMenu>
                <Text className="text-[12px] text-foreground-muted">
                  Effective access:{" "}
                  {thread.projectId === server.settings.orchestratorProjectId
                    ? "excluded"
                    : resolveOrchestratorThreadAccess({
                        perConversation: server.settings.orchestratorThreadAccess[thread.id],
                        defaultAccess: server.settings.defaultOrchestratorThreadAccess,
                        override: server.settings.orchestratorAccessOverride,
                      })}
                  . Desktop override: {server.settings.orchestratorAccessOverride}. Orchestrator
                  chats themselves are excluded.
                </Text>
                {server.error ? (
                  <Text accessibilityRole="alert" className="text-foreground">
                    {server.error}
                  </Text>
                ) : null}
              </View>
            ) : null}
            {button("Manage conversation…", () =>
              showChatActions(shell, () => router.replace("/")),
            )}
          </>
        ) : null}
        {busy ? (
          <View className="flex-row gap-2">
            <ActivityIndicator />
            <Text className="text-foreground-muted">Updating…</Text>
          </View>
        ) : null}
        {section === "queue" ? (
          <>
            <Text className="font-t3-bold text-[19px] text-foreground">
              Queued messages · {composer.selectedThreadQueuedMessages.length}
            </Text>
            {!composer.selectedThreadQueuedMessages.length ? (
              <Text className="text-foreground-muted">
                Messages queued while the agent is working appear here.
              </Text>
            ) : null}
            {composer.selectedThreadQueuedMessages.map((m, i, queue) => {
              const sending = composer.dispatchingQueuedMessageId === m.messageId;
              return (
                <View key={m.messageId} className="gap-3 rounded-2xl bg-card p-4">
                  <CollapsibleUserMessage
                    key={m.messageId}
                    backgroundColor={cardColor}
                    controlColor={mutedColor}
                    lineHeight={22}
                  >
                    <Text className="text-[15px] leading-[22px] text-foreground">
                      {m.text || "Image message"}
                    </Text>
                  </CollapsibleUserMessage>
                  <Text
                    accessibilityRole={m.error ? "alert" : undefined}
                    className="text-[13px] text-foreground-muted"
                  >
                    {sending
                      ? "Sending…"
                      : (m.error ?? `Queued · ${m.attachments.length} attachments`)}
                  </Text>
                  <View className="flex-row flex-wrap gap-2">
                    {button(
                      m.error ? "Retry" : "Send now",
                      () => void composer.sendQueuedMessage(m),
                      composer.dispatchingQueuedMessageId !== null,
                    )}
                    {button("Move up", () => composer.moveQueuedMessage(m, -1), sending || i === 0)}
                    {button(
                      "Move down",
                      () => composer.moveQueuedMessage(m, 1),
                      sending || i === queue.length - 1,
                    )}
                    {button(
                      "Remove",
                      () => composer.removeQueuedMessage(m.environmentId, m.threadId, m.messageId),
                      sending,
                    )}
                  </View>
                </View>
              );
            })}
          </>
        ) : null}
        {section === "plans" ? (
          <>
            <Text className="font-t3-bold text-[19px] text-foreground">Plans</Text>
            {!thread.proposedPlans.length ? (
              <Text className="text-foreground-muted">Proposed plans will appear here.</Text>
            ) : null}
            {thread.proposedPlans.map((plan) => (
              <View key={plan.id} className="gap-3 rounded-2xl bg-card p-4">
                <Pressable
                  accessibilityRole="button"
                  accessibilityState={{ expanded: !!expanded[plan.id] }}
                  onPress={() => setExpanded((s) => ({ ...s, [plan.id]: !s[plan.id] }))}
                >
                  {hasNativeSelectableMarkdownText() ? (
                    <SelectableMarkdownText
                      markdown={
                        expanded[plan.id]
                          ? plan.planMarkdown
                          : buildCollapsedProposedPlanPreviewMarkdown(plan.planMarkdown)
                      }
                      textStyle={markdown.assistant.nativeTextStyle}
                    />
                  ) : (
                    <Text
                      className="text-foreground"
                      numberOfLines={expanded[plan.id] ? undefined : 8}
                    >
                      {plan.planMarkdown}
                    </Text>
                  )}
                </Pressable>
                <Text className="text-[13px] text-foreground-muted">
                  {plan.implementedAt ? "Implementation started" : "Proposed plan · tap to expand"}
                </Text>
                <View className="flex-row flex-wrap gap-2">
                  {plan.implementationThreadId ? (
                    button("Open implementation", () => openThread(plan.implementationThreadId!))
                  ) : (
                    <>
                      {button("Implement here", () => {
                        if (
                          composer.selectedThreadQueuedMessages.some(
                            (m) => m.sourceProposedPlan?.planId === plan.id,
                          )
                        )
                          return;
                        const queued = composer.queueThreadPrompt({
                          environmentId: shell.environmentId,
                          threadId: thread.id,
                          text: buildPlanImplementationPrompt(plan.planMarkdown),
                          sourceProposedPlan: { threadId: thread.id, planId: plan.id },
                          interactionMode: "default",
                        });
                        if (queued) router.back();
                      })}
                      {button("Implement in new chat", () =>
                        startNew(
                          project,
                          buildPlanImplementationPrompt(plan.planMarkdown),
                          buildPlanImplementationThreadTitle(plan.planMarkdown),
                          plan,
                        ),
                      )}
                    </>
                  )}
                  {button("Share", () => {
                    void Share.share({ message: plan.planMarkdown });
                  })}
                </View>
              </View>
            ))}
          </>
        ) : null}
        {section === "followups" ? (
          <>
            <View className="flex-row flex-wrap items-center justify-between gap-2">
              {button(
                sortOrder === "newest" ? "Newest first ↓" : "Oldest first ↑",
                () => setSortOrder((value) => (value === "newest" ? "oldest" : "newest")),
                false,
              )}
              {button(
                showHistory ? "Hide completed" : "Show history",
                () => setShowHistory((value) => !value),
                false,
              )}
            </View>
            <Text className="text-[12px] text-foreground-muted">
              Sorted by when the suggestion was made.
            </Text>
            {!visibleFollowups.length ? (
              <Text className="text-foreground-muted">
                No pending suggestions. Completed and dismissed tasks are in history.
              </Text>
            ) : null}
            {visibleFollowups.map((f) => {
              const queued = composer.selectedThreadQueuedMessages.some(
                (m) => m.followupUpdate?.followup.id === f.id,
              );
              const taskDisabled = busy !== null || queued;
              return (
                <View key={f.id} className="gap-3 rounded-2xl bg-card p-4">
                  <Text className="font-t3-bold text-foreground">{f.title}</Text>
                  {f.detail ? <Text className="text-foreground">{f.detail}</Text> : null}
                  {f.rationale ? (
                    <Text className="text-foreground-muted">{f.rationale}</Text>
                  ) : null}
                  <Text className="text-[12px] text-foreground-muted">
                    Suggested {new Date(f.createdAt).toLocaleString()} ·{" "}
                    {f.status === "spunOff" ? "Started in another chat" : f.status}
                  </Text>
                  {queued ? (
                    <Text className="text-[12px] text-foreground-muted">
                      Queued to start here · see Queue to manage it.
                    </Text>
                  ) : null}
                  <View className="flex-row flex-wrap gap-2">
                    {f.implementationThreadId
                      ? button("Open conversation", () => openThread(f.implementationThreadId!))
                      : null}
                    {f.status === "pending" ? (
                      <>
                        {button(
                          queued ? "Queued here" : "Start here",
                          () => {
                            if (
                              composer.selectedThreadQueuedMessages.some(
                                (m) => m.followupUpdate?.followup.id === f.id,
                              )
                            )
                              return;
                            composer.queueThreadPrompt({
                              environmentId: shell.environmentId,
                              threadId: thread.id,
                              text: buildFollowupPrompt(f),
                              interactionMode: "default",
                              followupUpdate: {
                                type: "thread.followup.upsert",
                                commandId: CommandId.make(uuidv4()),
                                threadId: thread.id,
                                followup: {
                                  ...f,
                                  status: "done",
                                  updatedAt: new Date().toISOString(),
                                },
                                createdAt: new Date().toISOString(),
                              },
                            });
                          },
                          taskDisabled,
                        )}
                        {button("New chat…", () => chooseProject(f), taskDisabled)}
                        {button(
                          "Continue in linked chat…",
                          () => chooseProject(f, "", true),
                          taskDisabled,
                        )}
                        {button(
                          "Start custom…",
                          () =>
                            Alert.prompt(
                              "Extra instructions",
                              "Add instructions and choose a project for a new chat. Your additions take precedence over the suggestion.",
                              [
                                { text: "Cancel", style: "cancel" },
                                {
                                  text: "Choose project",
                                  onPress: (value?: string) => chooseProject(f, value),
                                },
                              ],
                            ),
                          taskDisabled,
                        )}
                        {button(
                          "Done",
                          () => void run(f.id, () => updateFollowup(f, "done")),
                          taskDisabled,
                        )}
                        {button(
                          "Dismiss",
                          () => void run(f.id, () => updateFollowup(f, "dismissed")),
                          taskDisabled,
                        )}
                      </>
                    ) : (
                      button(
                        "Restore suggestion",
                        () => void run(f.id, () => updateFollowup(f, "pending")),
                      )
                    )}
                  </View>
                </View>
              );
            })}
            <Text className="text-[12px] text-foreground-muted">
              Start here queues the task in this chat. New chat starts it separately. Continue in
              linked chat records links between both chats. Start custom adds your instructions
              before creating a new chat.
            </Text>
          </>
        ) : null}
        {section === "conversation" ? (
          <>
            <Text className="font-t3-bold text-[19px] text-foreground">Linked conversations</Text>
            {thread.activities
              .filter((a) => a.kind === "thread.handoff")
              .map((a) => {
                const h = (a.payload as { handoff?: unknown }).handoff as
                  | {
                      counterpartThreadId?: ThreadId;
                      counterpartTitle?: string;
                      direction?: string;
                    }
                  | undefined;
                return h?.counterpartThreadId ? (
                  <View key={a.id}>
                    {button(
                      `${h.direction === "continuedIn" ? "Continued in" : "From"} ${h.counterpartTitle ?? "conversation"}`,
                      () => openThread(h.counterpartThreadId!),
                    )}
                  </View>
                ) : null;
              })}
          </>
        ) : null}
      </ScrollView>
    </View>
  );
}
