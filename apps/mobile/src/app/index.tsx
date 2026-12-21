import { toggleCall, useVoiceLabel } from "../state/voice";
import { approvedThreadTags } from "@t3tools/shared/threadTags";
import type {
  EnvironmentScopedThreadShell,
  ScopedThreadSearchResult,
} from "@t3tools/client-runtime";
import { Stack, useRouter } from "expo-router";
import { useCallback, useMemo, useRef, useState } from "react";
import { Text as RNText, View } from "react-native";
import type { SearchBarCommands } from "react-native-screens";

import { buildThreadRoutePath } from "../lib/routes";
import { scopedProjectKey } from "../lib/scopedEntities";
import { useRemoteCatalog } from "../state/use-remote-catalog";
import { useRemoteEnvironmentState } from "../state/use-remote-environment-registry";
import { prefetchThreadDetail } from "../state/use-thread-detail";
import { HomeScreen } from "../features/home/HomeScreen";
import { searchHistoryStore, useSearchHistory } from "../features/home/searchHistory";
import { useThemeColor } from "../lib/useThemeColor";

/* ─── Route screen ───────────────────────────────────────────────────── */

export default function HomeRouteScreen() {
  const voice = useVoiceLabel();
  const {
    projects,
    state: catalogState,
    listedThreads,
    serverConfigByEnvironmentId,
  } = useRemoteCatalog();
  const { savedConnectionsById } = useRemoteEnvironmentState();
  const router = useRouter();
  const [searchQuery, setSearchQuery] = useState("");
  const searchQueryRef = useRef(searchQuery);
  searchQueryRef.current = searchQuery;
  const [searchFocused, setSearchFocused] = useState(false);
  const searchBarRef = useRef<SearchBarCommands>(null);
  const recentSearches = useSearchHistory();
  const rememberSearch = useCallback(() => searchHistoryStore.remember(searchQueryRef.current), []);
  const pickRecentSearch = useCallback((query: string) => {
    searchBarRef.current?.setText(query);
    setSearchQuery(query);
  }, []);
  const handleAddConnection = useCallback(() => router.push("/connections/new"), [router]);
  const handleSelectThread = useCallback(
    (thread: EnvironmentScopedThreadShell) => {
      rememberSearch();
      prefetchThreadDetail({
        environmentId: thread.environmentId,
        threadId: thread.id,
      });
      router.push(buildThreadRoutePath(thread));
    },
    [rememberSearch, router],
  );
  const handleSelectSearchResult = useCallback(
    (result: ScopedThreadSearchResult) => {
      rememberSearch();
      prefetchThreadDetail({
        environmentId: result.environmentId,
        threadId: result.threadId,
      });
      router.push(buildThreadRoutePath(result));
    },
    [rememberSearch, router],
  );
  const [hideCompleted, setHideCompleted] = useState(true);
  const [selectedTagsByProject, setSelectedTagsByProject] = useState<
    Readonly<Record<string, ReadonlyArray<string>>>
  >({});
  const taggedProjects = useMemo(
    () =>
      projects
        .map((project) => ({
          key: scopedProjectKey(project.environmentId, project.id),
          title: project.title,
          tags: approvedThreadTags(project.threadTags),
        }))
        .filter((project) => project.tags.length > 0),
    [projects],
  );
  const hasTagSelection = Object.values(selectedTagsByProject).some((tags) => tags.length > 0);
  const toggleTag = (projectKey: string, tag: string) =>
    setSelectedTagsByProject((current) => {
      const selected = current[projectKey] ?? [];
      return {
        ...current,
        [projectKey]: selected.includes(tag)
          ? selected.filter((entry) => entry !== tag)
          : [...selected, tag],
      };
    });

  const iconColor = useThemeColor("--color-icon");
  const mutedColor = useThemeColor("--color-foreground-muted");
  const subtleColor = useThemeColor("--color-subtle");

  return (
    <>
      <Stack.Screen
        options={{
          headerShown: true,
          headerTransparent: true,
          headerStyle: { backgroundColor: "transparent" },
          headerShadowVisible: false,
          headerTintColor: iconColor,
          headerTitle: "",
          headerSearchBarOptions: {
            ref: searchBarRef,
            placeholder: "Search threads and messages",
            onChangeText: (event) => {
              setSearchQuery(event.nativeEvent.text);
            },
            onFocus: () => setSearchFocused(true),
            onBlur: () => setSearchFocused(false),
            onSearchButtonPress: (event) => searchHistoryStore.remember(event.nativeEvent.text),
            onCancelButtonPress: () => {
              rememberSearch();
              setSearchQuery("");
            },
            allowToolbarIntegration: true,
          },
        }}
      />

      {/* Header left: plain text, no Liquid Glass button chrome */}
      <Stack.Toolbar placement="left">
        <Stack.Toolbar.View hidesSharedBackground>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <RNText
              style={{
                fontFamily: "DMSans_700Bold",
                fontSize: 17,
                color: iconColor,
                letterSpacing: -0.4,
              }}
            >
              M3 Code
            </RNText>
            <View
              style={{
                backgroundColor: subtleColor,
                borderRadius: 99,
                paddingHorizontal: 8,
                paddingVertical: 3,
              }}
            >
              <RNText
                style={{
                  fontFamily: "DMSans_700Bold",
                  fontSize: 10,
                  color: mutedColor,
                  letterSpacing: 1.1,
                  textTransform: "uppercase",
                }}
              >
                Alpha
              </RNText>
            </View>
          </View>
        </Stack.Toolbar.View>
      </Stack.Toolbar>

      <Stack.Toolbar placement="right">
        <Stack.Toolbar.Menu
          icon={
            hasTagSelection
              ? "line.3.horizontal.decrease.circle.fill"
              : "line.3.horizontal.decrease.circle"
          }
          title="Filter conversations"
          separateBackground
        >
          <Stack.Toolbar.MenuAction
            isOn={hideCompleted}
            onPress={() => setHideCompleted((current) => !current)}
            unstable_keepPresented
          >
            <Stack.Toolbar.Label>Hide completed</Stack.Toolbar.Label>
          </Stack.Toolbar.MenuAction>
          {taggedProjects.map((project) => (
            <Stack.Toolbar.Menu
              key={project.key}
              inline
              title={taggedProjects.length > 1 ? `Tags · ${project.title}` : "Tags"}
            >
              {project.tags.map((tag) => (
                <Stack.Toolbar.MenuAction
                  key={tag.name}
                  isOn={(selectedTagsByProject[project.key] ?? []).includes(tag.name)}
                  onPress={() => toggleTag(project.key, tag.name)}
                  subtitle={tag.description || undefined}
                  unstable_keepPresented
                >
                  <Stack.Toolbar.Label>{tag.name}</Stack.Toolbar.Label>
                </Stack.Toolbar.MenuAction>
              ))}
            </Stack.Toolbar.Menu>
          ))}
          {hasTagSelection ? (
            <Stack.Toolbar.MenuAction onPress={() => setSelectedTagsByProject({})}>
              <Stack.Toolbar.Label>Clear tag filters</Stack.Toolbar.Label>
            </Stack.Toolbar.MenuAction>
          ) : null}
        </Stack.Toolbar.Menu>
        <Stack.Toolbar.Button
          icon="gearshape"
          onPress={() => router.push("/settings")}
          separateBackground
        />
      </Stack.Toolbar>

      {/* Bottom toolbar: search + compose, visually split like iMessage */}
      <Stack.Toolbar placement="bottom">
        <Stack.Toolbar.SearchBarSlot />
        <Stack.Toolbar.Button
          icon={voice ? "phone.down.fill" : "phone.fill"}
          onPress={() =>
            toggleCall(
              Object.keys(serverConfigByEnvironmentId).filter(
                (id) => serverConfigByEnvironmentId[id]?.settings.orchestratorProjectId,
              ),
            )
          }
          separateBackground
        />
        <Stack.Toolbar.Spacer width={8} sharesBackground={false} />
        <Stack.Toolbar.Button
          icon="square.and.pencil"
          onPress={() => router.push("/new")}
          separateBackground
        />
      </Stack.Toolbar>

      <HomeScreen
        serverConfigByEnvironmentId={serverConfigByEnvironmentId}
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
        projects={projects}
        threads={listedThreads}
        catalogState={catalogState}
        savedConnectionsById={savedConnectionsById}
        searchQuery={searchQuery}
        hideCompleted={hideCompleted}
        selectedTagsByProject={selectedTagsByProject}
        onAddConnection={handleAddConnection}
        onSelectThread={handleSelectThread}
        onSelectSearchResult={handleSelectSearchResult}
        recentSearches={
          searchFocused && searchQuery.trim() === ""
            ? {
                queries: recentSearches,
                onPick: pickRecentSearch,
                onRemove: searchHistoryStore.forget,
                onClear: searchHistoryStore.clear,
              }
            : null
        }
      />
    </>
  );
}
