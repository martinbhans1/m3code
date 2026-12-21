import { useAtomValue } from "@effect/atom-react";
import {
  createArchivedThreadsManager,
  makeArchivedThreadsEnvironmentKey,
  readArchivedThreadsSnapshotState,
} from "@t3tools/client-runtime";
import { Stack } from "expo-router";
import { ActivityIndicator, FlatList, Pressable, View } from "react-native";
import { AppText as Text } from "../../components/AppText";
import { appAtomRegistry } from "../../state/atom-registry";
import { getEnvironmentClient } from "../../state/environment-session-registry";
import { useRemoteEnvironmentState } from "../../state/use-remote-environment-registry";
import { showChatActions } from "../../features/threads/chatActions";
const manager = createArchivedThreadsManager({
  getRegistry: () => appAtomRegistry,
  getClient: (id) => getEnvironmentClient(id)?.orchestration ?? null,
});
export default function ArchiveScreen() {
  const { savedConnectionsById } = useRemoteEnvironmentState();
  const ids = Object.values(savedConnectionsById).map((c) => c.environmentId);
  const state = readArchivedThreadsSnapshotState(
    useAtomValue(manager.getAtom(makeArchivedThreadsEnvironmentKey(ids))),
  );
  const threads = state.snapshots.flatMap((s) =>
    s.snapshot.threads.map((t) => ({ ...t, environmentId: s.environmentId })),
  );
  return (
    <View collapsable={false} className="flex-1 bg-sheet">
      <Stack.Screen options={{ title: "Archived conversations" }} />
      <FlatList
        style={{ flex: 1 }}
        data={threads}
        keyExtractor={(t) => `${t.environmentId}:${t.id}`}
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={{ padding: 20, gap: 8 }}
        refreshing={state.isLoading}
        onRefresh={() => manager.refresh(ids)}
        ListEmptyComponent={
          state.isLoading ? (
            <ActivityIndicator />
          ) : (
            <Text className="text-foreground-muted">
              {state.error ?? "No archived conversations."}
            </Text>
          )
        }
        ListHeaderComponent={
          threads.length && state.error ? (
            <Text className="text-foreground">{state.error}</Text>
          ) : null
        }
        renderItem={({ item }) => (
          <Pressable
            className="rounded-2xl bg-card p-4"
            onPress={() => showChatActions(item, () => manager.refresh(ids))}
            accessibilityRole="button"
            accessibilityHint="Restore, rename or delete"
          >
            <Text className="font-t3-bold text-foreground">{item.title}</Text>
            <Text className="text-foreground-muted">Tap for actions</Text>
          </Pressable>
        )}
      />
    </View>
  );
}
