import { Stack } from "expo-router";
import { useMemo, useState } from "react";
import { FlatList, Pressable, Switch, View } from "react-native";
import { SymbolView } from "expo-symbols";
import { AppText as Text } from "../../components/AppText";
import { ControlPillMenu } from "../../components/ControlPill";
import { buildModelOptions } from "../../lib/modelOptions";
import { useThemeColor } from "../../lib/useThemeColor";
import { useRemoteCatalog } from "../../state/use-remote-catalog";
import { useRemoteEnvironmentState } from "../../state/use-remote-environment-registry";
import {
  toggleModelPreference,
  useNavigationPreferences,
} from "../../state/use-navigation-preferences";

export default function ModelsSettings() {
  const { serverConfigByEnvironmentId } = useRemoteCatalog();
  const { savedConnectionsById } = useRemoteEnvironmentState();
  const preferences = useNavigationPreferences();
  const [selected, setSelected] = useState<string | null>(null);
  const connections = Object.values(savedConnectionsById);
  const environment = connections.find((c) => c.environmentId === selected) ?? connections[0];
  const options = useMemo(
    () =>
      buildModelOptions(
        environment ? serverConfigByEnvironmentId[environment.environmentId] : null,
        null,
      ),
    [environment, serverConfigByEnvironmentId],
  );
  const hidden = preferences.hiddenModels[environment?.environmentId ?? ""] ?? [];
  const favorites = preferences.favoriteModels[environment?.environmentId ?? ""] ?? [];
  const icon = useThemeColor("--color-icon");
  return (
    <View className="flex-1 bg-sheet">
      <Stack.Screen options={{ title: "Models" }} />
      <FlatList
        data={options}
        keyExtractor={(option) => option.key}
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={{ padding: 20, paddingBottom: 40 }}
        ListHeaderComponent={
          <View className="gap-4 pb-5">
            <Text className="text-[14px] leading-5 text-foreground-muted">
              These preferences apply to this phone. Turn off models to hide them from the picker;
              star your favourites to put them first. Existing chats keep their selected model.
            </Text>
            <ControlPillMenu
              title="Environment"
              actions={connections.map((c) => ({
                id: c.environmentId,
                title: c.environmentLabel,
                state: c.environmentId === environment?.environmentId ? "on" : "off",
              }))}
              onPressAction={({ nativeEvent }) => setSelected(nativeEvent.event)}
            >
              <Text className="text-[17px] font-t3-bold text-foreground">
                {environment?.environmentLabel ?? "No environments"} ▾
              </Text>
            </ControlPillMenu>
          </View>
        }
        ListEmptyComponent={
          <Text className="text-foreground-muted">Connect to your desktop to load its models.</Text>
        }
        renderItem={({ item }) => (
          <View className="flex-row items-center gap-3 border-b border-border py-3">
            <View className="flex-1">
              <Text className="text-[16px] text-foreground">{item.label}</Text>
              <Text className="text-[12px] text-foreground-muted">{item.providerLabel}</Text>
            </View>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`${favorites.includes(item.key) ? "Unfavourite" : "Favourite"} ${item.label}`}
              hitSlop={8}
              onPress={() =>
                environment &&
                toggleModelPreference(environment.environmentId, item.key, "favoriteModels")
              }
              className="p-2"
            >
              <SymbolView
                name={favorites.includes(item.key) ? "star.fill" : "star"}
                tintColor={icon}
                size={20}
              />
            </Pressable>
            <Switch
              accessibilityLabel={`Show ${item.label}`}
              value={!hidden.includes(item.key)}
              onValueChange={() =>
                environment &&
                toggleModelPreference(environment.environmentId, item.key, "hiddenModels")
              }
            />
          </View>
        )}
      />
    </View>
  );
}
