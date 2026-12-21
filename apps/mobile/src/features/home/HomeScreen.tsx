import {
  formatSnoozeWake,
  type EnvironmentScopedProjectShell,
  type EnvironmentScopedThreadShell,
  type ScopedThreadSearchResult,
  type VcsStatusState,
} from "@t3tools/client-runtime";
import type { EnvironmentId } from "@t3tools/contracts";
import { threadMatchesListFilter } from "@t3tools/shared/threadTags";
import { SymbolView } from "expo-symbols";
import { memo, useCallback, useMemo, useState } from "react";
import { ActivityIndicator, Pressable, ScrollView, View } from "react-native";
import * as Arr from "effect/Array";
import * as Order from "effect/Order";
import { useThemeColor } from "../../lib/useThemeColor";

import { AppText as Text } from "../../components/AppText";
import { EmptyState } from "../../components/EmptyState";
import { ProjectFavicon } from "../../components/ProjectFavicon";
import type { SavedRemoteConnection } from "../../lib/connection";
import { scopedProjectKey } from "../../lib/scopedEntities";
import { splitHomeThreads, threadActivityMs } from "../../lib/threadSnooze";
import { relativeTime } from "../../lib/time";
import type { RemoteCatalogState } from "../../state/use-remote-catalog";
import { primeThreadDetailFromCache } from "../../state/use-thread-detail";
import { useThreadMessageSearch } from "../../state/use-thread-message-search";
import { useVcsStatus } from "../../state/use-vcs-status";
import { threadStatusTone } from "../threads/threadPresentation";
import {
  ThreadSnoozeSheet,
  useSnoozeNowMs,
  wakeThread,
  type SnoozeTarget,
} from "../threads/ThreadSnoozeSheet";

/* ─── Types ──────────────────────────────────────────────────────────── */

interface HomeScreenProps {
  readonly projects: ReadonlyArray<EnvironmentScopedProjectShell>;
  readonly threads: ReadonlyArray<EnvironmentScopedThreadShell>;
  readonly catalogState: RemoteCatalogState;
  readonly savedConnectionsById: Readonly<Record<string, SavedRemoteConnection>>;
  readonly searchQuery: string;
  /** Hide completed conversations (ignored while searching, so old work stays findable). */
  readonly hideCompleted: boolean;
  /** Scoped project key -> tags the list is narrowed to. */
  readonly selectedTagsByProject: Readonly<Record<string, ReadonlyArray<string>>>;
  /** Scoped keys of each environment's orchestrator project. */
  readonly orchestratorProjectKeys: ReadonlySet<string>;
  readonly onAddConnection: () => void;
  readonly onSelectThread: (thread: EnvironmentScopedThreadShell) => void;
  readonly onSelectSearchResult: (result: ScopedThreadSearchResult) => void;
  /** Shown above the list while the search box is focused and empty. */
  readonly recentSearches?: RecentSearchesProps | null;
}

interface RecentSearchesProps {
  readonly queries: ReadonlyArray<string>;
  readonly onPick: (query: string) => void;
  readonly onRemove: (query: string) => void;
  readonly onClear: () => void;
}

type ProjectGroupKind = "orchestrator" | "pinned" | "project";

interface ProjectGroup {
  readonly key: string;
  readonly kind: ProjectGroupKind;
  readonly project: EnvironmentScopedProjectShell;
  readonly threads: ReadonlyArray<EnvironmentScopedThreadShell>;
}

function pinnedTime(thread: EnvironmentScopedThreadShell): number {
  return thread.pinnedAt ? new Date(thread.pinnedAt).getTime() : 0;
}

// Groups arrive with their threads newest first, so the first one dates the group.
function projectGroupActivityOrder(nowMs: number) {
  return Order.mapInput(
    Order.Struct({
      activityAt: Order.flip(Order.Number),
    }),
    (group: ProjectGroup) => ({
      activityAt: threadActivityMs(group.threads[0]!, nowMs),
    }),
  );
}

/* ─── Status indicator colors ────────────────────────────────────────── */

function statusColors(thread: EnvironmentScopedThreadShell): { bg: string; fg: string } {
  switch (thread.session?.status) {
    case "running":
      return { bg: "rgba(249,115,22,0.14)", fg: "#f97316" };
    case "ready":
      return { bg: "rgba(34,197,94,0.14)", fg: "#22c55e" };
    case "starting":
      return { bg: "rgba(59,130,246,0.14)", fg: "#3b82f6" };
    case "error":
      return { bg: "rgba(239,68,68,0.14)", fg: "#ef4444" };
    default:
      return { bg: "rgba(163,163,163,0.10)", fg: "#a3a3a3" };
  }
}

const COLLAPSED_THREAD_LIMIT = 6;
// The orchestrator is read for its latest conversation; older ones stay one tap away.
const ORCHESTRATOR_COLLAPSED_LIMIT = 1;

function collapsedLimit(kind: ProjectGroupKind): number {
  return kind === "orchestrator" ? ORCHESTRATOR_COLLAPSED_LIMIT : COLLAPSED_THREAD_LIMIT;
}

function deriveEmptyState(props: {
  readonly catalogState: RemoteCatalogState;
  readonly projectCount: number;
}): { readonly title: string; readonly detail: string; readonly loading: boolean } {
  const { catalogState } = props;
  if (catalogState.isLoadingSavedConnections) {
    return {
      title: "Loading environments",
      detail: "Checking saved environments on this device.",
      loading: true,
    };
  }

  if (!catalogState.hasSavedConnections) {
    return {
      title: "No environments connected",
      detail: "Add an environment to load projects and start coding sessions.",
      loading: false,
    };
  }

  if (catalogState.connectionState === "disconnected" && !catalogState.hasLoadedShellSnapshot) {
    return {
      title: "Environment unavailable",
      detail:
        catalogState.connectionError ??
        "The saved environment is offline. Check the URL or start the environment, then retry.",
      loading: false,
    };
  }

  if (
    catalogState.hasConnectingEnvironment &&
    !catalogState.hasLoadedShellSnapshot &&
    catalogState.connectionError === null
  ) {
    return {
      title: "Connecting to environment",
      detail: "Loading projects and threads from the saved environment.",
      loading: true,
    };
  }

  if (props.projectCount === 0 && catalogState.hasLoadedShellSnapshot) {
    return {
      title: "No projects found",
      detail: "The connected environment did not report any projects.",
      loading: false,
    };
  }

  return {
    title: "No threads yet",
    detail: "Create a task to start a new coding session in one of your connected projects.",
    loading: false,
  };
}

/* ─── Project group header ───────────────────────────────────────────── */

const ProjectGroupLabel = memo(function ProjectGroupLabel(props: {
  readonly groupKey: string;
  readonly project: EnvironmentScopedProjectShell;
  readonly kind: ProjectGroupKind;
  readonly totalThreadCount: number;
  readonly httpBaseUrl: string | null;
  readonly bearerToken: string | null;
  readonly isExpanded: boolean;
  readonly onToggleExpand: (groupKey: string) => void;
}) {
  const iconSubtleColor = useThemeColor("--color-icon-subtle");
  const hiddenCount = props.totalThreadCount - collapsedLimit(props.kind);
  const handleToggle = useCallback(
    () => props.onToggleExpand(props.groupKey),
    [props.groupKey, props.onToggleExpand],
  );

  return (
    <View className="flex-row items-center gap-2.5 px-1 pb-2">
      <ProjectFavicon
        size={18}
        projectTitle={props.project.title}
        httpBaseUrl={props.httpBaseUrl}
        workspaceRoot={props.project.workspaceRoot}
        bearerToken={props.bearerToken}
      />
      <Text
        className="flex-1 text-[12px] font-t3-medium uppercase text-foreground-muted"
        style={{ letterSpacing: 0.5 }}
        numberOfLines={1}
      >
        {props.project.title}
      </Text>

      {props.kind === "pinned" ? (
        <SymbolView name="pin.fill" size={11} tintColor={iconSubtleColor} type="monochrome" />
      ) : null}

      {hiddenCount > 0 ? (
        <Pressable onPress={handleToggle} hitSlop={8}>
          <Text
            className="text-[12px] font-t3-medium text-foreground-muted"
            style={{ letterSpacing: 0.4 }}
          >
            {props.isExpanded ? "Show less" : `${hiddenCount} more`}
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
});

/* ─── Git summary line ──────────────────────────────────────────────── */

function gitSummaryParts(gitStatus: VcsStatusState): ReadonlyArray<string> {
  if (!gitStatus.data) return [];
  const { data } = gitStatus;
  const parts: string[] = [];
  if (data.hasWorkingTreeChanges) {
    parts.push(`${data.workingTree.files.length} changed`);
  }
  if (data.aheadCount > 0) parts.push(`${data.aheadCount} ahead`);
  if (data.behindCount > 0) parts.push(`${data.behindCount} behind`);
  if (data.pr?.state === "open") parts.push(`PR #${data.pr.number}`);
  return parts;
}

/* ─── Thread row ─────────────────────────────────────────────────────── */

const ThreadRow = memo(function ThreadRow(props: {
  readonly thread: EnvironmentScopedThreadShell;
  readonly projectCwd: string | null;
  readonly onSelectThread: (thread: EnvironmentScopedThreadShell) => void;
  readonly onLongPressThread: (thread: EnvironmentScopedThreadShell) => void;
  readonly isLast: boolean;
}) {
  const separatorColor = useThemeColor("--color-separator");
  const iconSubtleColor = useThemeColor("--color-icon-subtle");
  const { bg, fg } = statusColors(props.thread);
  const tone = threadStatusTone(props.thread);
  const timestamp = relativeTime(props.thread.updatedAt ?? props.thread.createdAt);
  const branch = props.thread.branch;
  const handlePressIn = useCallback(() => {
    primeThreadDetailFromCache({
      environmentId: props.thread.environmentId,
      threadId: props.thread.id,
    });
  }, [props.thread.environmentId, props.thread.id]);
  const handlePress = useCallback(
    () => props.onSelectThread(props.thread),
    [props.onSelectThread, props.thread],
  );
  const handleLongPress = useCallback(
    () => props.onLongPressThread(props.thread),
    [props.onLongPressThread, props.thread],
  );

  // Subscribe to live git status — only when thread has a branch set.
  // Threads sharing the same cwd share one WS subscription via ref-counting.
  const cwd = branch ? (props.thread.worktreePath ?? props.projectCwd) : null;
  const gitStatus = useVcsStatus({
    environmentId: cwd ? props.thread.environmentId : null,
    cwd,
  });
  const gitParts = gitSummaryParts(gitStatus);

  return (
    <Pressable
      onPressIn={handlePressIn}
      onPress={handlePress}
      onLongPress={handleLongPress}
      style={({ pressed }) => ({ opacity: pressed ? 0.7 : 1 })}
    >
      <View
        style={{
          flexDirection: "row",
          paddingLeft: 16,
          paddingRight: 16,
          paddingVertical: 10,
          gap: 12,
          borderBottomWidth: props.isLast ? 0 : 1,
          borderBottomColor: separatorColor,
        }}
      >
        {/* Git status indicator */}
        <View
          style={{
            width: 30,
            height: 30,
            borderRadius: 9,
            backgroundColor: bg,
            alignItems: "center",
            justifyContent: "center",
            marginTop: 2,
          }}
        >
          <SymbolView name="arrow.triangle.branch" size={13} tintColor={fg} type="monochrome" />
        </View>

        {/* Content */}
        <View style={{ flex: 1, gap: 3 }}>
          {/* Title + Status + Timestamp */}
          <View className="flex-row items-center justify-between gap-2">
            <Text
              className="flex-1 text-[15px] font-t3-bold leading-[20px] text-foreground"
              numberOfLines={1}
            >
              {props.thread.title}
            </Text>
            <View className="flex-row items-center gap-2">
              <View
                className={tone.pillClassName}
                style={{ borderRadius: 99, paddingHorizontal: 6, paddingVertical: 2 }}
              >
                <Text className={`text-[10px] font-t3-bold ${tone.textClassName}`}>
                  {tone.label}
                </Text>
              </View>
              <Text
                className="text-[12px] text-foreground-tertiary"
                style={{ fontVariant: ["tabular-nums"] }}
              >
                {timestamp}
              </Text>
            </View>
          </View>

          {/* Branch + git info */}
          {branch ? (
            <View className="flex-row items-center gap-1.5" style={{ marginTop: 1 }}>
              <SymbolView
                name="arrow.triangle.branch"
                size={10}
                tintColor={iconSubtleColor}
                type="monochrome"
              />
              <Text
                className="text-[11px] text-foreground-tertiary"
                numberOfLines={1}
                style={{ fontFamily: "monospace" }}
              >
                {branch}
              </Text>
              {gitParts.length > 0 ? (
                <Text className="text-[11px] text-foreground-tertiary">
                  {" · " + gitParts.join(" · ")}
                </Text>
              ) : null}
            </View>
          ) : null}
        </View>
      </View>
    </Pressable>
  );
});

/* ─── Message search hit ─────────────────────────────────────────────── */

const MessageHitRow = memo(function MessageHitRow(props: {
  readonly result: ScopedThreadSearchResult;
  readonly onSelectResult: (result: ScopedThreadSearchResult) => void;
  readonly isLast: boolean;
}) {
  const separatorColor = useThemeColor("--color-separator");
  const { result } = props;
  const context = [result.projectTitle, ...(result.archivedAt ? ["Archived"] : [])].join(" · ");
  const snippet = result.snippet
    ? `${result.matchedRole === "user" ? "You: " : ""}${result.snippet}`
    : null;
  const handlePressIn = useCallback(() => {
    primeThreadDetailFromCache({
      environmentId: result.environmentId,
      threadId: result.threadId,
    });
  }, [result.environmentId, result.threadId]);
  const handlePress = useCallback(
    () => props.onSelectResult(result),
    [props.onSelectResult, result],
  );

  return (
    <Pressable
      onPressIn={handlePressIn}
      onPress={handlePress}
      style={({ pressed }) => ({ opacity: pressed ? 0.7 : 1 })}
    >
      <View
        style={{
          paddingHorizontal: 16,
          paddingVertical: 10,
          gap: 3,
          borderBottomWidth: props.isLast ? 0 : 1,
          borderBottomColor: separatorColor,
        }}
      >
        <View className="flex-row items-center justify-between gap-2">
          <Text
            className="flex-1 text-[15px] font-t3-bold leading-[20px] text-foreground"
            numberOfLines={1}
          >
            {result.title}
          </Text>
          <Text
            className="text-[12px] text-foreground-tertiary"
            style={{ fontVariant: ["tabular-nums"] }}
          >
            {relativeTime(result.updatedAt)}
          </Text>
        </View>
        <Text className="text-[11px] text-foreground-tertiary" numberOfLines={1}>
          {context}
        </Text>
        {snippet ? (
          <Text className="text-[13px] leading-[18px] text-foreground-muted" numberOfLines={3}>
            {snippet}
          </Text>
        ) : null}
      </View>
    </Pressable>
  );
});

function RecentSearches(props: RecentSearchesProps) {
  const separatorColor = useThemeColor("--color-separator");
  const iconColor = useThemeColor("--color-icon-muted");
  return (
    <View>
      <View className="flex-row items-center gap-2.5 px-1 pb-2">
        <Text
          className="flex-1 text-[12px] font-t3-medium uppercase text-foreground-muted"
          style={{ letterSpacing: 0.5 }}
        >
          Recent searches
        </Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Clear recent searches"
          hitSlop={8}
          onPress={props.onClear}
          style={({ pressed }) => ({ opacity: pressed ? 0.5 : 1 })}
        >
          <Text className="text-[13px] text-foreground-muted">Clear</Text>
        </Pressable>
      </View>
      <View
        className="overflow-hidden rounded-[20px] bg-card"
        style={{ borderCurve: "continuous" }}
      >
        {props.queries.map((query, index) => (
          <View
            key={query}
            className="flex-row items-center"
            style={{
              borderBottomWidth: index === props.queries.length - 1 ? 0 : 1,
              borderBottomColor: separatorColor,
            }}
          >
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`Search for ${query}`}
              onPress={() => props.onPick(query)}
              style={({ pressed }) => ({
                flex: 1,
                flexDirection: "row",
                alignItems: "center",
                gap: 12,
                opacity: pressed ? 0.7 : 1,
                paddingLeft: 16,
                paddingVertical: 12,
              })}
            >
              <SymbolView
                name="clock.arrow.circlepath"
                size={14}
                tintColor={iconColor}
                type="monochrome"
              />
              <Text className="flex-1 text-[15px] text-foreground" numberOfLines={1}>
                {query}
              </Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`Remove ${query} from recent searches`}
              hitSlop={6}
              onPress={() => props.onRemove(query)}
              style={({ pressed }) => ({
                opacity: pressed ? 0.5 : 1,
                paddingHorizontal: 16,
                paddingVertical: 12,
              })}
            >
              <SymbolView name="xmark" size={12} tintColor={iconColor} type="monochrome" />
            </Pressable>
          </View>
        ))}
      </View>
    </View>
  );
}

function threadKey(environmentId: EnvironmentId, threadId: string): string {
  return `${environmentId}:${threadId}`;
}

/* ─── Snoozed section ────────────────────────────────────────────────── */

const SnoozedSection = memo(function SnoozedSection(props: {
  readonly threads: ReadonlyArray<EnvironmentScopedThreadShell>;
  readonly nowMs: number;
  readonly projectTitleByKey: ReadonlyMap<string, string>;
  readonly onSelectThread: (thread: EnvironmentScopedThreadShell) => void;
  readonly onLongPressThread: (thread: EnvironmentScopedThreadShell) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const separatorColor = useThemeColor("--color-separator");
  const iconSubtleColor = useThemeColor("--color-icon-subtle");
  if (props.threads.length === 0) return null;

  return (
    <View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Snoozed, ${props.threads.length}`}
        accessibilityState={{ expanded }}
        onPress={() => setExpanded((current) => !current)}
        hitSlop={8}
        className="flex-row items-center gap-2.5 px-1 pb-2"
      >
        <SymbolView name="moon.zzz" size={15} tintColor={iconSubtleColor} type="monochrome" />
        <Text
          className="flex-1 text-[12px] font-t3-medium uppercase text-foreground-muted"
          style={{ letterSpacing: 0.5 }}
        >
          {`Snoozed · ${props.threads.length}`}
        </Text>
        <SymbolView
          name={expanded ? "chevron.up" : "chevron.down"}
          size={11}
          tintColor={iconSubtleColor}
          type="monochrome"
        />
      </Pressable>
      {expanded ? (
        <View
          className="overflow-hidden rounded-[20px] bg-card"
          style={{ borderCurve: "continuous" }}
        >
          {props.threads.map((thread, index) => (
            <View
              key={threadKey(thread.environmentId, thread.id)}
              style={{
                flexDirection: "row",
                alignItems: "center",
                borderBottomWidth: index === props.threads.length - 1 ? 0 : 1,
                borderBottomColor: separatorColor,
              }}
            >
              <Pressable
                onPressIn={() =>
                  primeThreadDetailFromCache({
                    environmentId: thread.environmentId,
                    threadId: thread.id,
                  })
                }
                onPress={() => props.onSelectThread(thread)}
                onLongPress={() => props.onLongPressThread(thread)}
                style={({ pressed }) => ({
                  flex: 1,
                  opacity: pressed ? 0.7 : 1,
                  paddingLeft: 16,
                  paddingVertical: 10,
                  gap: 2,
                })}
              >
                <Text className="text-[15px] font-t3-medium text-foreground" numberOfLines={1}>
                  {thread.title}
                </Text>
                <Text className="text-[11px] text-foreground-tertiary" numberOfLines={1}>
                  {[
                    props.projectTitleByKey.get(
                      scopedProjectKey(thread.environmentId, thread.projectId),
                    ),
                    `wakes ${formatSnoozeWake(thread.snoozedUntil!, { now: props.nowMs })}`,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`Wake ${thread.title} now`}
                onPress={() => void wakeThread(thread)}
                hitSlop={6}
                style={({ pressed }) => ({
                  opacity: pressed ? 0.6 : 1,
                  paddingHorizontal: 16,
                  paddingVertical: 10,
                })}
              >
                <Text className="text-[13px] font-t3-bold text-foreground-muted">Wake</Text>
              </Pressable>
            </View>
          ))}
        </View>
      ) : null}
    </View>
  );
});

/* ─── Main screen ────────────────────────────────────────────────────── */

export function HomeScreen(props: HomeScreenProps) {
  const [expandedProjects, setExpandedProjects] = useState<Set<string>>(() => new Set());
  const accentColor = useThemeColor("--color-icon-muted");

  const toggleExpanded = useCallback((key: string) => {
    setExpandedProjects((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

  /* Build project title lookup for search */
  const projectTitleByKey = useMemo(() => {
    const map = new Map<string, string>();
    for (const p of props.projects) {
      map.set(scopedProjectKey(p.environmentId, p.id), p.title);
    }
    return map;
  }, [props.projects]);

  /* Filter threads by search query */
  const filteredThreads = useMemo(() => {
    const q = props.searchQuery.trim().toLowerCase();
    const listed = props.threads.filter((thread) =>
      threadMatchesListFilter(thread, {
        hideCompleted: props.hideCompleted && !q,
        selectedTags:
          props.selectedTagsByProject[scopedProjectKey(thread.environmentId, thread.projectId)] ??
          [],
      }),
    );
    if (!q) return listed;
    return listed.filter((t) => {
      if (t.title.toLowerCase().includes(q)) return true;
      const key = scopedProjectKey(t.environmentId, t.projectId);
      return projectTitleByKey.get(key)?.toLowerCase().includes(q) ?? false;
    });
  }, [
    props.threads,
    props.searchQuery,
    props.hideCompleted,
    props.selectedTagsByProject,
    projectTitleByKey,
  ]);

  /* Snoozed conversations leave the list until they wake; woken ones count as fresh activity */
  const snoozeNowMs = useSnoozeNowMs(props.threads);
  const [snoozeTarget, setSnoozeTarget] = useState<SnoozeTarget | null>(null);
  const handleCloseSnoozeSheet = useCallback(() => setSnoozeTarget(null), []);
  const searching = props.searchQuery.trim().length > 0;
  const { listedThreads, snoozedThreads } = useMemo(() => {
    const { listed, snoozed } = splitHomeThreads(filteredThreads, {
      nowMs: snoozeNowMs,
      searching,
    });
    return {
      listedThreads: Arr.sort(
        listed,
        Order.mapInput(Order.flip(Order.Number), (thread: EnvironmentScopedThreadShell) =>
          threadActivityMs(thread, snoozeNowMs),
        ),
      ),
      snoozedThreads: snoozed,
    };
  }, [filteredThreads, snoozeNowMs, searching]);

  /* Search inside conversations on the server, alongside the instant title filter */
  const environmentIdsKey = useMemo(
    () => [...new Set(props.threads.map((thread) => thread.environmentId))].toSorted().join("|"),
    [props.threads],
  );
  const environmentIds = useMemo(
    () => (environmentIdsKey ? (environmentIdsKey.split("|") as EnvironmentId[]) : []),
    [environmentIdsKey],
  );
  const messageSearch = useThreadMessageSearch({ query: props.searchQuery, environmentIds });
  const messageHits = useMemo(() => {
    if (!messageSearch.active) return [];
    // A thread already listed above because its title matched isn't repeated here.
    const shown = new Set(filteredThreads.map((t) => threadKey(t.environmentId, t.id)));
    return messageSearch.results.filter(
      (result) => !shown.has(threadKey(result.environmentId, result.threadId)),
    );
  }, [messageSearch.active, messageSearch.results, filteredThreads]);

  /* Group filtered threads by project */
  const projectGroups = useMemo<ReadonlyArray<ProjectGroup>>(() => {
    const byProject = new Map<string, EnvironmentScopedThreadShell[]>();
    for (const thread of listedThreads) {
      const key = scopedProjectKey(thread.environmentId, thread.projectId);
      const existing = byProject.get(key);
      if (existing) existing.push(thread);
      else byProject.set(key, [thread]);
    }

    // Fixed order: orchestrator first, then pinned conversations (in the order
    // they were pinned), then the remaining projects by most recent activity.
    const orchestratorGroups: ProjectGroup[] = [];
    const pinnedGroups: ProjectGroup[] = [];
    const activityGroups: ProjectGroup[] = [];
    for (const project of props.projects) {
      const key = scopedProjectKey(project.environmentId, project.id);
      const threads = byProject.get(key);
      if (!threads || threads.length === 0) continue;

      if (props.orchestratorProjectKeys.has(key)) {
        orchestratorGroups.push({ key, kind: "orchestrator", project, threads });
        continue;
      }

      const pinned = threads.filter((thread) => thread.pinnedAt);
      const unpinned = threads.filter((thread) => !thread.pinnedAt);
      if (pinned.length > 0) {
        pinnedGroups.push({
          key: `pinned:${key}`,
          kind: "pinned",
          project,
          threads: Arr.sort(
            pinned,
            Order.mapInput(Order.Number, (thread: EnvironmentScopedThreadShell) =>
              pinnedTime(thread),
            ),
          ),
        });
      }
      if (unpinned.length > 0) {
        activityGroups.push({ key, kind: "project", project, threads: unpinned });
      }
    }

    return [
      ...Arr.sort(orchestratorGroups, projectGroupActivityOrder(snoozeNowMs)),
      ...Arr.sort(
        pinnedGroups,
        Order.mapInput(Order.Number, (group: ProjectGroup) => pinnedTime(group.threads[0]!)),
      ),
      ...Arr.sort(activityGroups, projectGroupActivityOrder(snoozeNowMs)),
    ];
  }, [props.projects, props.orchestratorProjectKeys, listedThreads, snoozeNowMs]);

  /* Empty states */
  const hasAnyThreads = props.threads.length > 0;
  const hasResults =
    listedThreads.length > 0 || snoozedThreads.length > 0 || messageHits.length > 0;
  const signedOutLabels = props.catalogState.signedOutEnvironmentLabels;
  const emptyState = deriveEmptyState({
    catalogState: props.catalogState,
    projectCount: props.projects.length,
  });

  return (
    <ScrollView
      contentInsetAdjustmentBehavior="automatic"
      showsVerticalScrollIndicator={false}
      keyboardDismissMode="on-drag"
      keyboardShouldPersistTaps="handled"
      className="flex-1 bg-screen"
      contentContainerStyle={{
        paddingHorizontal: 16,
        paddingTop: 8,
        paddingBottom: 24,
        gap: 20,
      }}
    >
      {props.recentSearches && props.recentSearches.queries.length > 0 ? (
        <RecentSearches {...props.recentSearches} />
      ) : null}
      {signedOutLabels.length > 0 ? (
        <EmptyState
          title={`Signed out of ${signedOutLabels.join(", ")}`}
          detail="This phone's sign-in has expired or been revoked, so chats can't load. Pair it again from the desktop app."
          actionLabel="Pair again"
          onAction={props.onAddConnection}
        />
      ) : null}
      {!hasAnyThreads && signedOutLabels.length > 0 ? null : !hasAnyThreads ? (
        <View>
          <EmptyState
            title={emptyState.title}
            detail={emptyState.detail}
            actionLabel={!props.catalogState.hasReadyEnvironment ? "Add environment" : undefined}
            onAction={!props.catalogState.hasReadyEnvironment ? props.onAddConnection : undefined}
          />
          {emptyState.loading ? (
            <View className="absolute right-5 top-5">
              <ActivityIndicator color={accentColor} />
            </View>
          ) : null}
        </View>
      ) : !hasResults && !messageSearch.pending ? (
        <EmptyState
          title="No results"
          detail={
            messageSearch.failed
              ? `No thread titles match "${props.searchQuery.trim()}", and searching inside conversations failed. Check the connection and try again.`
              : `Nothing matches "${props.searchQuery.trim()}" in thread titles or messages.`
          }
        />
      ) : (
        projectGroups.map((group) => {
          const connection = props.savedConnectionsById[group.project.environmentId];
          const isExpanded = expandedProjects.has(group.key);
          const visibleThreads = isExpanded
            ? group.threads
            : group.threads.slice(0, collapsedLimit(group.kind));

          return (
            <View key={group.key}>
              <ProjectGroupLabel
                groupKey={group.key}
                project={group.project}
                kind={group.kind}
                totalThreadCount={group.threads.length}
                httpBaseUrl={connection?.httpBaseUrl ?? null}
                bearerToken={connection?.bearerToken ?? null}
                isExpanded={isExpanded}
                onToggleExpand={toggleExpanded}
              />
              <View
                className="overflow-hidden rounded-[20px] bg-card"
                style={{ borderCurve: "continuous" }}
              >
                {visibleThreads.map((thread, i) => (
                  <ThreadRow
                    key={`${thread.environmentId}:${thread.id}`}
                    thread={thread}
                    projectCwd={group.project.workspaceRoot}
                    onSelectThread={props.onSelectThread}
                    onLongPressThread={setSnoozeTarget}
                    isLast={i === visibleThreads.length - 1}
                  />
                ))}
              </View>
            </View>
          );
        })
      )}
      {hasAnyThreads ? (
        <SnoozedSection
          threads={snoozedThreads}
          nowMs={snoozeNowMs}
          projectTitleByKey={projectTitleByKey}
          onSelectThread={props.onSelectThread}
          onLongPressThread={setSnoozeTarget}
        />
      ) : null}
      {messageSearch.active && hasAnyThreads && (hasResults || messageSearch.pending) ? (
        <View>
          <View className="flex-row items-center gap-2.5 px-1 pb-2">
            <Text
              className="flex-1 text-[12px] font-t3-medium uppercase text-foreground-muted"
              style={{ letterSpacing: 0.5 }}
            >
              Found in messages
            </Text>
            {messageSearch.pending ? <ActivityIndicator size="small" color={accentColor} /> : null}
          </View>
          {messageHits.length > 0 ? (
            <View
              className="overflow-hidden rounded-[20px] bg-card"
              style={{ borderCurve: "continuous" }}
            >
              {messageHits.map((result, i) => (
                <MessageHitRow
                  key={threadKey(result.environmentId, result.threadId)}
                  result={result}
                  onSelectResult={props.onSelectSearchResult}
                  isLast={i === messageHits.length - 1}
                />
              ))}
            </View>
          ) : (
            <Text className="px-1 text-[13px] text-foreground-tertiary">
              {messageSearch.pending
                ? "Searching inside conversations…"
                : messageSearch.failed
                  ? "Couldn't search inside conversations."
                  : "No other conversations mention this."}
            </Text>
          )}
        </View>
      ) : null}
      <ThreadSnoozeSheet target={snoozeTarget} onClose={handleCloseSnoozeSheet} />
    </ScrollView>
  );
}
