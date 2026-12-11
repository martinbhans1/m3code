import { useEffect, useState } from "react";
import { Stack } from "expo-router";
import { ActivityIndicator, Alert, Linking, Pressable, ScrollView, View } from "react-native";
import * as Notifications from "expo-notifications";
import { AppText as Text } from "../../components/AppText";
import { SettingsSection, SettingsSwitchRow } from "../../components/SettingsControls";
import { loadPreferences, savePreferencesPatch, type MobilePreferences } from "../../lib/storage";
import { refreshAgentAwarenessRegistration } from "../../features/agent-awareness/remoteRegistration";
import { hasCloudPublicConfig } from "../../features/cloud/publicConfig";
import { mobileRuntime } from "../../lib/runtime";
export default function NotificationSettings() {
  const [preferences, setPreferences] = useState<MobilePreferences | null>(null);
  const [busy, setBusy] = useState(false);
  const [permission, setPermission] = useState(false);
  useEffect(() => {
    void loadPreferences().then(setPreferences);
    void Notifications.getPermissionsAsync().then((p) => setPermission(p.granted));
  }, []);
  const save = async (patch: Partial<MobilePreferences>) => {
    if (busy) return;
    setBusy(true);
    try {
      setPreferences(await savePreferencesPatch(patch));
      if (hasCloudPublicConfig())
        await mobileRuntime.runPromise(refreshAgentAwarenessRegistration());
    } catch (e) {
      Alert.alert("Could not save notifications", e instanceof Error ? e.message : "Try again.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <View collapsable={false} className="flex-1 bg-sheet">
      <Stack.Screen options={{ title: "Notifications" }} />
      <ScrollView
        style={{ flex: 1 }}
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={{ padding: 20, gap: 24 }}
      >
        <Text className="text-foreground-muted">
          {hasCloudPublicConfig()
            ? "Notification choices apply to this phone’s registered device."
            : "Background push delivery requires a managed relay connection. A direct Tailscale connection cannot deliver notifications while iOS suspends the app. Your preferences are saved for a future relay connection."}
        </Text>
        <Pressable
          accessibilityRole="button"
          className="rounded-2xl bg-card p-4"
          onPress={() => {
            if (permission) {
              void Linking.openSettings();
              return;
            }
            void Notifications.requestPermissionsAsync({
              ios: { allowAlert: true, allowBadge: true, allowSound: true },
            })
              .then((p) => {
                setPermission(p.granted);
                if (!p.granted && !p.canAskAgain) void Linking.openSettings();
              })
              .catch((e) => Alert.alert("Could not enable notifications", String(e)));
          }}
        >
          <Text className="text-foreground">
            {permission ? "Open iOS notification settings" : "Allow notifications on this phone"}
          </Text>
        </Pressable>
        {!preferences ? (
          <ActivityIndicator />
        ) : (
          <SettingsSection title="Notify me">
            {(
              [
                { key: "notificationsEnabled", label: "Notifications", icon: "bell" },
                { key: "notifyOnApproval", label: "Approval needed", icon: "hand.raised" },
                { key: "notifyOnInput", label: "Answer needed", icon: "questionmark.bubble" },
                { key: "notifyOnCompletion", label: "Work completed", icon: "checkmark.circle" },
                { key: "notifyOnFailure", label: "Work failed", icon: "exclamationmark.triangle" },
              ] as const
            ).map((row) => (
              <SettingsSwitchRow
                key={row.key}
                disabled={busy}
                icon={row.icon}
                label={row.label}
                value={preferences[row.key] !== false}
                onValueChange={(value) => {
                  void save({ [row.key]: value });
                }}
              />
            ))}
          </SettingsSection>
        )}
        {busy ? <ActivityIndicator /> : null}
      </ScrollView>
    </View>
  );
}
