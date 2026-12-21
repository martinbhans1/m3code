import { showChatActions } from "../threads/chatActions";
import { retainTouchedThread } from "../../state/use-thread-detail";
import {
  formatSnoozeWake,
  withSnoozeWake,
  type EnvironmentScopedProjectShell,
  type EnvironmentScopedThreadShell,
  type ScopedThreadSearchResult,
} from "@t3tools/client-runtime";
import { SymbolView } from "expo-symbols";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, FlatList, Pressable, View } from "react-native";
import type { EnvironmentId, ServerConfig } from "@t3tools/contracts";
import { threadMatchesListFilter } from "@t3tools/shared/threadTags";
import { deriveThreadTags, resolveThreadTag } from "@t3tools/shared/threadTitleTags";
import { ThreadStatusDot } from "../../components/ThreadStatusDot";
import {
  useNavigationPreferences,
  toggleNavigationTag,
} from "../../state/use-navigation-preferences";
import { getThreadSortTimestamp } from "@t3tools/shared/threadSort";
import { sortNavigationThreads, THREAD_PAGE_SIZE, visibleThreadPage } from "./navigationLogic";
import { useThemeColor } from "../../lib/useThemeColor";

import { AppText as Text } from "../../components/AppText";
import { EmptyState } from "../../components/EmptyState";
import { ProjectFavicon } from "../../components/ProjectFavicon";
import type { SavedRemoteConnection } from "../../lib/connection";
import { scopedProjectKey } from "../../lib/scopedEntities";
import { relativeTime } from "../../lib/time";
import type { RemoteCatalogState } from "../../state/use-remote-catalog";
import { useThreadMessageSearch } from "../../state/use-thread-message-search";
import { splitHomeThreads } from "../../lib/threadSnooze";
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
  readonly selectedThreadKey?: string | null;
  readonly serverConfigByEnvironmentId: Readonly<Record<string, ServerConfig | null>>;
  readonly onNewThread: (project: EnvironmentScopedProjectShell) => void;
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

interface ProjectGroup {
  readonly key: string;
  readonly project: EnvironmentScopedProjectShell;
  readonly threads: ReadonlyArray<EnvironmentScopedThreadShell>;
  readonly activityAt: number;
}

const COLLAPSED_THREAD_LIMIT = THREAD_PAGE_SIZE;

function collapsedThreadLimit(
  group: ProjectGroup,
  configs: HomeScreenProps["serverConfigByEnvironmentId"],
): number {
  return configs[group.project.environmentId]?.settings.orchestratorProjectId === group.project.id
    ? 1
    : COLLAPSED_THREAD_LIMIT;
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
  readonly project: EnvironmentScopedProjectShell;
  readonly totalThreadCount: number;
  readonly httpBaseUrl: string | null;
  readonly bearerToken: string | null;
  readonly visibleThreadCount: number;
  readonly onToggleExpand: () => void;
  readonly onNewThread: () => void;
}) {
  const hiddenCount = props.totalThreadCount - props.visibleThreadCount;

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
        className="shrink text-[12px] font-t3-medium uppercase text-foreground-muted"
        style={{ letterSpacing: 0.5 }}
        numberOfLines={1}
      >
        {props.project.title}
      </Text>

      <Pressable
        onPress={props.onNewThread}
        accessibilityRole="button"
        accessibilityLabel={`New chat in ${props.project.title}`}
        style={{ width: 44, height: 44, alignItems: "center", justifyContent: "center" }}
      >
        <Text className="text-[24px] text-foreground">+</Text>
      </Pressable>
      <View className="flex-1" />
      {hiddenCount > 0 ? (
        <Pressable onPress={props.onToggleExpand} hitSlop={8}>
          <Text
            className="text-[12px] font-t3-medium text-foreground-muted"
            style={{ letterSpacing: 0.4 }}
          >
            {`+${Math.min(COLLAPSED_THREAD_LIMIT, hiddenCount)} more`}
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
});

const ThreadRow = memo(function ThreadRow(props: {
  readonly thread: EnvironmentScopedThreadShell;
  readonly onPress: () => void;
  readonly onSnooze: () => void;
  readonly isLast: boolean;
  readonly selected?: boolean;
  readonly now: number;
  readonly lastVisitedAt?: string;
}) {
  const prefetchRelease = useRef<(() => void) | null>(null);
  useEffect(() => () => prefetchRelease.current?.(), []);
  const separatorColor = useThemeColor("--color-separator");
  return (
    <Pressable
      onPressIn={() => {
        prefetchRelease.current?.();
        prefetchRelease.current = retainTouchedThread({
          environmentId: props.thread.environmentId,
          threadId: props.thread.id,
        });
      }}
      onPressOut={() => {
        prefetchRelease.current?.();
        prefetchRelease.current = null;
      }}
      onPress={props.onPress}
      onLongPress={() => showChatActions(props.thread, undefined, props.onSnooze)}
      accessibilityState={{ selected: props.selected }}
      className={props.selected ? "bg-subtle" : undefined}
      accessibilityHint="Hold for conversation actions"
      style={({ pressed }) => ({ opacity: pressed ? 0.7 : 1 })}
    >
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          paddingHorizontal: 16,
          paddingVertical: 14,
          gap: 12,
          borderBottomWidth: props.isLast ? 0 : 1,
          borderBottomColor: separatorColor,
        }}
      >
        <ThreadStatusDot
          thread={props.thread}
          now={props.now}
          lastVisitedAt={props.lastVisitedAt}
        />
        <Text
          className="flex-1 text-[15px] font-t3-bold leading-[20px] text-foreground"
          numberOfLines={1}
        >
          {props.thread.title}
        </Text>
        <Text
          className="text-[12px] text-foreground-tertiary"
          style={{ fontVariant: ["tabular-nums"] }}
        >
          {relativeTime(props.thread.updatedAt ?? props.thread.createdAt)}
        </Text>
      </View>
    </Pressable>
  );
});

/* ─── Message search hit ─────────────────────────────────────────────── */

const MessageHitRow = memo(function MessageHitRow(props: {
  readonly result: ScopedThreadSearchResult;
  readonly onPress: () => void;
  readonly isLast: boolean;
}) {
  const separatorColor = useThemeColor("--color-separator");
  const { result } = props;
  const context = [result.projectTitle, ...(result.archivedAt ? ["Archived"] : [])].join(" · ");
  const snippet = result.snippet
    ? `${result.matchedRole === "user" ? "You: " : ""}${result.snippet}`
    : null;

  return (
    <Pressable onPress={props.onPress} style={({ pressed }) => ({ opacity: pressed ? 0.7 : 1 })}>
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
  const [visibleCounts, setVisibleCounts] = useState<Record<string, number>>({});
  const preferences = useNavigationPreferences();
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);
  const accentColor = useThemeColor("--color-icon-muted");

  const showMore = useCallback((key: string, initialCount = COLLAPSED_THREAD_LIMIT) => {
    setVisibleCounts((prev) => ({
      ...prev,
      [key]: (prev[key] ?? initialCount) + COLLAPSED_THREAD_LIMIT,
    }));
  }, []);

  /* Build project title lookup for search */
  const projectTitleByKey = useMemo(() => {
    const map = new Map<string, string>();
    for (const p of props.projects) {
      map.set(scopedProjectKey(p.environmentId, p.id), p.title);
    }
    return map;
  }, [props.projects]);

  /* Filter threads by search query, hidden-completed and selected tags */
  const filteredThreads = useMemo(() => {
    const q = props.searchQuery.trim().toLowerCase();
    const listed = props.threads.filter(
      (thread) =>
        thread.archivedAt === null &&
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
  const searching = props.searchQuery.trim().length > 0;
  const { listedThreads, snoozedThreads } = useMemo(() => {
    const { listed, snoozed } = splitHomeThreads(filteredThreads, {
      nowMs: snoozeNowMs,
      searching,
    });
    return { listedThreads: listed, snoozedThreads: snoozed };
  }, [filteredThreads, snoozeNowMs, searching]);
  const snoozeWakeAdjuster = useCallback(
    (timestamp: number, thread: EnvironmentScopedThreadShell) =>
      withSnoozeWake(timestamp, thread, snoozeNowMs),
    [snoozeNowMs],
  );

  /* Search inside conversations on the server, alongside the instant title filter */
  const environmentIdsKey = useMemo(
    () => [...new Set(props.threads.map((thread) => thread.environmentId))].sort().join("|"),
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

  /* Group listed threads by project */
  const projectGroups = useMemo<ReadonlyArray<ProjectGroup>>(() => {
    const byProject = new Map<string, EnvironmentScopedThreadShell[]>();
    for (const thread of listedThreads) {
      const key = scopedProjectKey(thread.environmentId, thread.projectId);
      const existing = byProject.get(key);
      if (existing) existing.push(thread);
      else byProject.set(key, [thread]);
    }

    const groups: ProjectGroup[] = [];
    for (const project of props.projects) {
      const key = scopedProjectKey(project.environmentId, project.id);
      const threads = sortNavigationThreads(
        (byProject.get(key) ?? []).filter(
          (thread) =>
            props.serverConfigByEnvironmentId[project.environmentId]?.settings
              .orchestratorProjectId === project.id || !thread.pinnedAt,
        ),
        preferences.threadOrder,
        snoozeWakeAdjuster,
      );
      if (!props.searchQuery.trim() || threads.length > 0)
        groups.push({
          key,
          project,
          threads,
          activityAt: threads.reduce(
            (latest, thread) =>
              Math.max(latest, getThreadSortTimestamp(thread, "updated_at", snoozeWakeAdjuster)),
            Date.parse(project.updatedAt) || 0,
          ),
        });
    }

    return groups.sort((a, b) => {
      const isOrchestrator = (group: ProjectGroup) =>
        props.serverConfigByEnvironmentId[group.project.environmentId]?.settings
          .orchestratorProjectId === group.project.id;
      const special = Number(isOrchestrator(b)) - Number(isOrchestrator(a));
      if (special) return special;
      if (preferences.projectOrder === "name")
        return a.project.title.localeCompare(b.project.title);
      return b.activityAt - a.activityAt || a.project.title.localeCompare(b.project.title);
    });
  }, [
    props.projects,
    props.searchQuery,
    props.serverConfigByEnvironmentId,
    listedThreads,
    snoozeWakeAdjuster,
    preferences.threadOrder,
    preferences.projectOrder,
  ]);
  const pinnedThreads = useMemo(
    () =>
      listedThreads
        .filter(
          (thread) =>
            thread.pinnedAt &&
            props.serverConfigByEnvironmentId[thread.environmentId]?.settings
              .orchestratorProjectId !== thread.projectId,
        )
        .sort((a, b) => (a.pinnedAt ?? "").localeCompare(b.pinnedAt ?? "")),
    [listedThreads, props.serverConfigByEnvironmentId],
  );
  const filteredGroups = useMemo(
    () =>
      projectGroups.map((group) => {
        const tags = deriveThreadTags(group.threads.map((thread) => thread.title));
        const hiddenTags = preferences.hiddenTags[group.key] ?? [];
        return {
          ...group,
          tags,
          hiddenTags,
          threads: group.threads.filter(
            (thread) => !hiddenTags.includes(resolveThreadTag(thread.title, tags)),
          ),
        };
      }),
    [projectGroups, preferences.hiddenTags],
  );
  type Group = (typeof filteredGroups)[number];
  type Row =
    | { key: string; kind: "project"; group: Group; visible: number }
    | {
        key: string;
        kind: "thread";
        thread: EnvironmentScopedThreadShell;
        first: boolean;
        last: boolean;
      }
    | { key: string; kind: "more"; group: Group; remaining: number }
    | { key: string; kind: "pinned" };
  const rows = useMemo(() => {
    const result: Row[] = [];
    const addThreads = (threads: readonly EnvironmentScopedThreadShell[], prefix: string) => {
      threads.forEach((thread, i) =>
        result.push({
          kind: "thread",
          key: `${prefix}:${thread.environmentId}:${thread.id}`,
          thread,
          first: i === 0,
          last: i === threads.length - 1,
        }),
      );
    };
    const addGroup = (group: Group) => {
      const count =
        visibleCounts[group.key] ?? collapsedThreadLimit(group, props.serverConfigByEnvironmentId);
      const visible = visibleThreadPage(
        group.threads,
        count,
        collapsedThreadLimit(group, props.serverConfigByEnvironmentId),
      );
      result.push({ kind: "project", key: group.key, group, visible: visible.length });
      addThreads(visible, group.key);
      if (group.threads.length > collapsedThreadLimit(group, props.serverConfigByEnvironmentId))
        result.push({
          kind: "more",
          key: `${group.key}:more`,
          group,
          remaining: Math.max(0, group.threads.length - count),
        });
    };
    const special = (group: Group) =>
      props.serverConfigByEnvironmentId[group.project.environmentId]?.settings
        .orchestratorProjectId === group.project.id;
    filteredGroups.filter(special).forEach(addGroup);
    if (pinnedThreads.length) {
      result.push({ kind: "pinned", key: "pinned" });
      addThreads(pinnedThreads, "pinned");
    }
    filteredGroups.filter((group) => !special(group)).forEach(addGroup);
    return result;
  }, [filteredGroups, visibleCounts, pinnedThreads, props.serverConfigByEnvironmentId]);

  /* Empty states */
  const hasAnyThreads = props.projects.length > 0;
  const hasResults =
    !searching ||
    listedThreads.length > 0 ||
    snoozedThreads.length > 0 ||
    messageHits.length > 0 ||
    messageSearch.pending;
  const signedOutLabels = props.catalogState.signedOutEnvironmentLabels;
  const emptyState = deriveEmptyState({
    catalogState: props.catalogState,
    projectCount: props.projects.length,
  });

  const renderProjectHeader = (group: Group, visible: number) => {
    const connection = props.savedConnectionsById[group.project.environmentId];
    return (
      <View style={{ paddingTop: 20 }}>
        <ProjectGroupLabel
          project={group.project}
          totalThreadCount={group.threads.length}
          visibleThreadCount={visible}
          httpBaseUrl={connection?.httpBaseUrl ?? null}
          bearerToken={connection?.bearerToken ?? null}
          onToggleExpand={() =>
            showMore(group.key, collapsedThreadLimit(group, props.serverConfigByEnvironmentId))
          }
          onNewThread={() => props.onNewThread(group.project)}
        />
        {group.tags.length ? (
          <View className="flex-row flex-wrap gap-2 pb-3">
            {group.tags.map((tag) => (
              <Pressable
                key={tag.key}
                accessibilityRole="button"
                accessibilityState={{ selected: !group.hiddenTags.includes(tag.key) }}
                onPress={() => toggleNavigationTag(group.key, tag.key)}
                className="rounded-full bg-subtle px-3 py-2"
                style={{ opacity: group.hiddenTags.includes(tag.key) ? 0.4 : 1 }}
              >
                <Text className="text-[12px] text-foreground">
                  {tag.label} · {tag.count}
                </Text>
              </Pressable>
            ))}
          </View>
        ) : null}
      </View>
    );
  };

  return (
    <>
      <FlatList<Row>
        data={rows}
        keyExtractor={(row) => row.key}
        initialNumToRender={12}
        maxToRenderPerBatch={8}
        windowSize={5}
        extraData={[now, preferences.visitedAt, props.selectedThreadKey]}
        renderItem={({ item }) => {
          if (item.kind === "project") return renderProjectHeader(item.group, item.visible);
          if (item.kind === "pinned")
            return (
              <Text className="px-1 pb-3 pt-5 text-[12px] font-t3-bold text-foreground-muted">
                PINNED
              </Text>
            );
          if (item.kind === "more")
            return (
              <View className="flex-row items-center justify-between px-2 py-3">
                {item.remaining > 0 ? (
                  <Pressable
                    onPress={() =>
                      showMore(
                        item.group.key,
                        collapsedThreadLimit(item.group, props.serverConfigByEnvironmentId),
                      )
                    }
                    hitSlop={8}
                  >
                    <Text className="text-[13px] text-foreground-muted">
                      Show {Math.min(COLLAPSED_THREAD_LIMIT, item.remaining)} more ·{" "}
                      {item.remaining} remaining
                    </Text>
                  </Pressable>
                ) : (
                  <View />
                )}
                {(visibleCounts[item.group.key] ??
                  collapsedThreadLimit(item.group, props.serverConfigByEnvironmentId)) >
                collapsedThreadLimit(item.group, props.serverConfigByEnvironmentId) ? (
                  <Pressable
                    hitSlop={8}
                    onPress={() =>
                      setVisibleCounts((prev) => ({
                        ...prev,
                        [item.group.key]: collapsedThreadLimit(
                          item.group,
                          props.serverConfigByEnvironmentId,
                        ),
                      }))
                    }
                  >
                    <Text className="text-[13px] text-foreground-muted">Show less</Text>
                  </Pressable>
                ) : null}
              </View>
            );
          const key = `${item.thread.environmentId}:${item.thread.id}`;
          return (
            <View
              className="overflow-hidden bg-card"
              style={{
                borderTopLeftRadius: item.first ? 20 : 0,
                borderTopRightRadius: item.first ? 20 : 0,
                borderBottomLeftRadius: item.last ? 20 : 0,
                borderBottomRightRadius: item.last ? 20 : 0,
                borderCurve: "continuous",
              }}
            >
              <ThreadRow
                thread={item.thread}
                selected={props.selectedThreadKey === key}
                now={now}
                lastVisitedAt={preferences.visitedAt[key]}
                onPress={() => props.onSelectThread(item.thread)}
                onSnooze={() => setSnoozeTarget(item.thread)}
                isLast={item.last}
              />
            </View>
          );
        }}
        contentInsetAdjustmentBehavior="automatic"
        showsVerticalScrollIndicator={false}
        keyboardDismissMode="on-drag"
        keyboardShouldPersistTaps="handled"
        className="flex-1 bg-screen"
        contentContainerStyle={{
          paddingHorizontal: 16,
          paddingTop: 8,
          paddingBottom: 24,
        }}
        ListHeaderComponent={
          <View style={{ gap: 20 }}>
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
          </View>
        }
        ListFooterComponent={
          <View style={{ gap: 20, paddingTop: 20 }}>
            {hasAnyThreads ? (
              <SnoozedSection
                threads={snoozedThreads}
                nowMs={snoozeNowMs}
                projectTitleByKey={projectTitleByKey}
                onSelectThread={props.onSelectThread}
                onLongPressThread={setSnoozeTarget}
              />
            ) : null}
            {messageSearch.active && hasAnyThreads && hasResults ? (
              <View>
                <View className="flex-row items-center gap-2.5 px-1 pb-2">
                  <Text
                    className="flex-1 text-[12px] font-t3-medium uppercase text-foreground-muted"
                    style={{ letterSpacing: 0.5 }}
                  >
                    Found in messages
                  </Text>
                  {messageSearch.pending ? (
                    <ActivityIndicator size="small" color={accentColor} />
                  ) : null}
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
                        onPress={() => props.onSelectSearchResult(result)}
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
          </View>
        }
        ListEmptyComponent={
          !hasAnyThreads && signedOutLabels.length > 0 ? null : !hasAnyThreads ? (
            <View>
              <EmptyState
                title={emptyState.title}
                detail={emptyState.detail}
                actionLabel={
                  !props.catalogState.hasReadyEnvironment ? "Add environment" : undefined
                }
                onAction={
                  !props.catalogState.hasReadyEnvironment ? props.onAddConnection : undefined
                }
              />
              {emptyState.loading ? (
                <View className="absolute right-5 top-5">
                  <ActivityIndicator color={accentColor} />
                </View>
              ) : null}
            </View>
          ) : !hasResults ? (
            <EmptyState
              title="No results"
              detail={
                messageSearch.failed
                  ? `No thread titles match "${props.searchQuery.trim()}", and searching inside conversations failed. Check the connection and try again.`
                  : `Nothing matches "${props.searchQuery.trim()}" in thread titles or messages.`
              }
            />
          ) : null
        }
      />
      <ThreadSnoozeSheet target={snoozeTarget} onClose={() => setSnoozeTarget(null)} />
    </>
  );
}
