import { ContextWindowCard } from "./ContextWindowCard";
import { useSelectedThreadDetail } from "../../state/use-thread-detail";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, Pressable, ScrollView, View } from "react-native";
import { Stack } from "expo-router";
import type { EnvironmentId } from "@t3tools/contracts";
import { AppText as Text } from "../../components/AppText";
import { useRemoteEnvironmentState } from "../../state/use-remote-environment-registry";
import { getEnvironmentClient } from "../../state/environment-session-registry";
import { environmentRuntimeManager } from "../../state/use-environment-runtime";
import { useThemeColor } from "../../lib/useThemeColor";

export function ProviderUsageScreen(props: {
  environmentId?: EnvironmentId;
  showContext?: boolean;
}) {
  const thread = useSelectedThreadDetail();
  const { savedConnectionsById, environmentStateById } = useRemoteEnvironmentState();
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const requestInFlight = useRef(false);
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  const color = useThemeColor("--color-icon");
  const foreground = useThemeColor("--color-foreground");
  const background = useThemeColor("--color-sheet");
  const environments = useMemo(
    () =>
      Object.values(savedConnectionsById).filter(
        (c) => !props.environmentId || c.environmentId === props.environmentId,
      ),
    [savedConnectionsById, props.environmentId],
  );
  const refresh = useCallback(async () => {
    if (requestInFlight.current || environments.length === 0) return;
    requestInFlight.current = true;
    setRefreshing(true);
    setError(null);
    try {
      await Promise.all(
        environments.map(async (connection) => {
          const client = getEnvironmentClient(connection.environmentId);
          if (!client) throw new Error("Connect to your desktop to refresh usage.");
          const serverConfig = await client.server.getConfig();
          if (getEnvironmentClient(connection.environmentId) !== client) return;
          environmentRuntimeManager.patch({ environmentId: connection.environmentId }, (state) => ({
            ...state,
            serverConfig,
          }));
        }),
      );
    } catch (e) {
      if (active.current) setError(e instanceof Error ? e.message : "Could not refresh usage.");
    } finally {
      requestInFlight.current = false;
      if (active.current) setRefreshing(false);
    }
  }, [environments]);
  useEffect(() => {
    void refresh();
  }, [refresh]);
  return (
    <View collapsable={false} style={{ flex: 1, backgroundColor: background }}>
      <Stack.Screen
        options={{
          title: "Plan usage",
          headerTintColor: foreground,
          headerTitleStyle: { color: foreground, fontFamily: "DMSans_700Bold" },
          headerStyle: { backgroundColor: background },
          headerShadowVisible: false,
        }}
      />
      <ScrollView
        style={{ flex: 1 }}
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={{ padding: 20, paddingBottom: 40, gap: 16 }}
      >
        {props.showContext ? <ContextWindowCard thread={thread} /> : null}
        <View className="flex-row items-center justify-between">
          <Text className="flex-1 text-[14px] text-foreground-muted">
            Live limits reported by your desktop providers.
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Refresh plan usage"
            disabled={refreshing}
            onPress={() => void refresh()}
            className="p-3"
          >
            {refreshing ? (
              <ActivityIndicator color={color} />
            ) : (
              <Text className="font-t3-bold text-foreground">Refresh</Text>
            )}
          </Pressable>
        </View>
        {error ? (
          <Text accessibilityRole="alert" className="text-[14px] text-foreground">
            {error}
          </Text>
        ) : null}
        {!environments.length ? (
          <Text className="text-foreground-muted">No connected environments.</Text>
        ) : null}
        {environments.map((connection) => (
          <View key={connection.environmentId} className="gap-3">
            <Text className="text-[13px] text-foreground-muted">{connection.environmentLabel}</Text>
            {!environmentStateById[connection.environmentId]?.serverConfig ? (
              <Text className="text-foreground-muted">
                Waiting for provider information. Connect to your desktop to refresh.
              </Text>
            ) : null}
            {environmentStateById[connection.environmentId]?.serverConfig &&
            !environmentStateById[connection.environmentId]?.serverConfig?.providers.some(
              (provider) => provider.enabled,
            ) ? (
              <Text className="text-foreground-muted">
                No enabled providers in this environment.
              </Text>
            ) : null}
            {environmentStateById[connection.environmentId]?.serverConfig?.providers
              .filter((p) => p.enabled)
              .map((provider) => {
                const usage = provider.usage;
                return (
                  <View key={provider.instanceId} className="gap-3 rounded-2xl bg-card p-4">
                    <View className="flex-row items-center gap-2">
                      <Text className="flex-1 text-[17px] font-t3-bold text-foreground">
                        {provider.displayName || provider.instanceId}
                      </Text>
                      {usage?.planLabel ? (
                        <Text className="text-[13px] text-foreground-muted">{usage.planLabel}</Text>
                      ) : null}
                    </View>
                    {!usage ? (
                      <Text className="text-[14px] text-foreground-muted">
                        Usage has not been reported yet.
                      </Text>
                    ) : !usage.available ? (
                      <Text className="text-[14px] text-foreground-muted">
                        {usage.message || "Plan limits are unavailable for this account."}
                      </Text>
                    ) : !usage.windows.length ? (
                      <Text className="text-[14px] text-foreground-muted">
                        No usage windows have been reported yet.
                      </Text>
                    ) : (
                      usage.windows.map((window) => (
                        <View key={window.id} className="gap-2">
                          <View className="flex-row flex-wrap justify-between gap-2">
                            <Text className="text-[15px] text-foreground">{window.label}</Text>
                            <Text className="text-[14px] text-foreground">
                              {window.percent === null
                                ? "Not reported"
                                : `${Math.round(window.percent)}% used · ${Math.round(100 - window.percent)}% left`}
                            </Text>
                          </View>
                          {window.percent !== null ? (
                            <View
                              accessibilityRole="progressbar"
                              accessibilityLabel={`${window.label} usage`}
                              accessibilityValue={{ min: 0, max: 100, now: window.percent }}
                              className="h-2 overflow-hidden rounded-full bg-subtle"
                            >
                              <View
                                style={{
                                  width: `${window.percent}%`,
                                  height: "100%",
                                  backgroundColor: window.percent >= 90 ? "#d97706" : String(color),
                                  borderRadius: 4,
                                }}
                              />
                            </View>
                          ) : null}
                          <Text className="text-[12px] text-foreground-muted">
                            {window.resetsAt
                              ? `Resets ${new Date(window.resetsAt).toLocaleString()}`
                              : "Reset time not reported"}
                          </Text>
                        </View>
                      ))
                    )}
                    {usage ? (
                      <Text className="text-[12px] text-foreground-muted">
                        {Date.now() - Date.parse(usage.capturedAt) > 5 * 60_000
                          ? "Last reported"
                          : "Updated"}{" "}
                        {new Date(usage.capturedAt).toLocaleString()}
                      </Text>
                    ) : null}
                  </View>
                );
              })}
          </View>
        ))}
      </ScrollView>
    </View>
  );
}
