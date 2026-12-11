import { useState } from "react";
import { Stack } from "expo-router";
import { ActivityIndicator, Alert, Pressable, ScrollView, TextInput, View } from "react-native";
import {
  ClaudeSettings,
  CodexSettings,
  CursorSettings,
  GrokSettings,
  OpenCodeSettings,
  type EnvironmentId,
  ProviderInstanceId,
  type ServerProvider,
} from "@t3tools/contracts";
import {
  deriveProviderSettingsFields,
  nextProviderConfigWithFieldValue,
  readProviderConfigString,
  readProviderConfigBoolean,
} from "@t3tools/shared/providerSettings";
import { AppText as Text } from "../../components/AppText";
import { ControlPillMenu } from "../../components/ControlPill";
import { SettingsSection, SettingsSwitchRow } from "../../components/SettingsControls";
import { getEnvironmentClient } from "../../state/environment-session-registry";
import { useRemoteEnvironmentState } from "../../state/use-remote-environment-registry";
import { useServerSettings } from "../../state/use-server-settings";
import { useRemoteCatalog } from "../../state/use-remote-catalog";
import { environmentRuntimeManager } from "../../state/use-environment-runtime";
import { buildModelOptions } from "../../lib/modelOptions";
import { useThemeColor } from "../../lib/useThemeColor";

const schemas = {
  codex: CodexSettings,
  claudeAgent: ClaudeSettings,
  cursor: CursorSettings,
  grok: GrokSettings,
  opencode: OpenCodeSettings,
};
function Select(props: {
  label: string;
  value: string;
  options: readonly { id: string; title: string }[];
  disabled?: boolean;
  onSelect: (id: string) => void;
}) {
  return (
    <ControlPillMenu
      title={props.label}
      actions={props.options.map((o) => ({
        ...o,
        state: props.value === o.id ? "on" : "off",
        disabled: props.disabled,
      }))}
      onPressAction={({ nativeEvent }) => props.onSelect(nativeEvent.event)}
    >
      <View className="flex-row gap-3 p-4">
        <Text className="flex-1 text-foreground">{props.label}</Text>
        <Text className="max-w-[190px] text-foreground-muted">
          {props.options.find((o) => o.id === props.value)?.title ?? props.value} ▾
        </Text>
      </View>
    </ControlPillMenu>
  );
}
export default function ServerSettingsScreen() {
  const { savedConnectionsById } = useRemoteEnvironmentState();
  const connections = Object.values(savedConnectionsById);
  const [chosen, setChosen] = useState<EnvironmentId | null>(null);
  const environmentId = chosen ?? connections[0]?.environmentId ?? null;
  const { config, settings, update, busy, error } = useServerSettings(environmentId);
  const { projects } = useRemoteCatalog();
  const [providerBusy, setProviderBusy] = useState<string | null>(null);
  const fg = useThemeColor("--color-foreground");
  const patchInstance = async (provider: ServerProvider, changes: Record<string, unknown>) => {
    if (!settings || busy) return;
    // Refresh before replacing the map so another client's account changes are preserved.
    await update((latest) => {
      const current = latest.providerInstances[provider.instanceId] ?? {
        driver: provider.driver,
        config: latest.providers[provider.driver as keyof typeof latest.providers] ?? {},
      };
      return {
        providerInstances: {
          ...latest.providerInstances,
          [provider.instanceId]: { ...current, ...changes },
        },
      };
    });
  };
  const providerAction = async (
    provider: ServerProvider,
    kind: "refresh" | "authenticate" | "update",
  ) => {
    if (!environmentId || providerBusy) return;
    setProviderBusy(provider.instanceId);
    try {
      const client = getEnvironmentClient(environmentId);
      if (!client) throw new Error("Reconnect to your desktop.");
      const result =
        kind === "authenticate"
          ? await client.server.authenticateProvider({ instanceId: provider.instanceId })
          : kind === "update"
            ? await client.server.updateProvider({
                provider: provider.driver,
                instanceId: provider.instanceId,
              })
            : await client.server.refreshProviders({ instanceId: provider.instanceId });
      environmentRuntimeManager.patch({ environmentId }, (s) => ({
        ...s,
        serverConfig: s.serverConfig ? { ...s.serverConfig, providers: result.providers } : null,
      }));
    } catch (e) {
      Alert.alert("Provider action failed", e instanceof Error ? e.message : "Try again.");
    } finally {
      setProviderBusy(null);
    }
  };
  const models = config ? buildModelOptions(config, null) : [];
  return (
    <View collapsable={false} className="flex-1 bg-sheet">
      <Stack.Screen options={{ title: "Providers & Orchestrator" }} />
      <ScrollView
        style={{ flex: 1 }}
        contentInsetAdjustmentBehavior="automatic"
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ padding: 20, paddingBottom: 40, gap: 24 }}
      >
        <Text className="text-foreground-muted">
          These settings are saved on the selected desktop and shared with its clients.
        </Text>
        <SettingsSection title="Environment">
          <Select
            label="Desktop"
            value={environmentId ?? ""}
            options={connections.map((c) => ({ id: c.environmentId, title: c.environmentLabel }))}
            onSelect={(id) => setChosen(id as EnvironmentId)}
          />
        </SettingsSection>
        {busy ? <ActivityIndicator /> : null}
        {error ? (
          <Text accessibilityRole="alert" className="text-foreground">
            {error}
          </Text>
        ) : null}
        {!settings ? (
          <Text className="text-foreground-muted">Connect to your desktop to load settings.</Text>
        ) : (
          <>
            <SettingsSection title="New conversation model">
              <SettingsSwitchRow
                icon="cpu"
                label="Use default model"
                disabled={busy}
                value={settings.defaultModelEnabled}
                onValueChange={(defaultModelEnabled) => {
                  void update({ defaultModelEnabled });
                }}
              />
              <Select
                label="Default model"
                disabled={busy}
                value={
                  settings.defaultModelSelection
                    ? `${settings.defaultModelSelection.instanceId}:${settings.defaultModelSelection.model}`
                    : "none"
                }
                options={[
                  { id: "none", title: "Project default" },
                  ...models.map((m) => ({ id: m.key, title: `${m.label} · ${m.providerLabel}` })),
                ]}
                onSelect={(id) => {
                  void update({
                    defaultModelSelection: models.find((m) => m.key === id)?.selection ?? null,
                  });
                }}
              />
            </SettingsSection>
            <SettingsSection title="Orchestrator">
              <Select
                label="Project"
                value={settings.orchestratorProjectId ?? "none"}
                disabled={busy}
                options={[
                  { id: "none", title: "Disabled" },
                  ...projects
                    .filter((p) => p.environmentId === environmentId)
                    .map((p) => ({ id: p.id, title: p.title })),
                ]}
                onSelect={(id) => {
                  void update({
                    orchestratorProjectId:
                      id === "none" ? null : (projects.find((p) => p.id === id)?.id ?? null),
                  });
                }}
              />
              <Select
                label="Default chat access"
                value={settings.defaultOrchestratorThreadAccess}
                disabled={busy}
                options={[
                  { id: "none", title: "Private" },
                  { id: "watch", title: "Read only" },
                  { id: "control", title: "Read & steer" },
                ]}
                onSelect={(id) => {
                  void update({
                    defaultOrchestratorThreadAccess:
                      id as typeof settings.defaultOrchestratorThreadAccess,
                  });
                }}
              />
              <Select
                label="Access override"
                value={settings.orchestratorAccessOverride}
                disabled={busy}
                options={[
                  { id: "per-conversation", title: "Per conversation" },
                  { id: "read-shared", title: "Read shared chats" },
                  { id: "read-all", title: "Read all chats" },
                  { id: "control-all", title: "Read & steer all" },
                ]}
                onSelect={(id) => {
                  void update({
                    orchestratorAccessOverride: id as typeof settings.orchestratorAccessOverride,
                  });
                }}
              />
            </SettingsSection>
            <Text className="text-[13px] text-foreground-muted">
              Read & steer lets the Orchestrator send messages and interrupt work. Per-conversation
              access can be changed from each chat’s actions.
            </Text>
            <SettingsSection title="Models the Orchestrator may choose">
              {models.map((model) => (
                <SettingsSwitchRow
                  key={model.key}
                  icon="cpu"
                  label={`${model.label} · ${model.providerLabel}`}
                  disabled={busy}
                  value={settings.orchestratorModelChoices.some(
                    (m) =>
                      m.instanceId === model.selection.instanceId &&
                      m.model === model.selection.model,
                  )}
                  onValueChange={(enabled) => {
                    void update({
                      orchestratorModelChoices: enabled
                        ? [...settings.orchestratorModelChoices, model.selection]
                        : settings.orchestratorModelChoices.filter(
                            (m) =>
                              m.instanceId !== model.selection.instanceId ||
                              m.model !== model.selection.model,
                          ),
                    });
                  }}
                />
              ))}
            </SettingsSection>
            <SettingsSection title="Title & commit generation">
              <Select
                label="Model"
                disabled={busy}
                value={`${settings.textGenerationModelSelection.instanceId}:${settings.textGenerationModelSelection.model}`}
                options={models.map((m) => ({
                  id: m.key,
                  title: `${m.label} · ${m.providerLabel}`,
                }))}
                onSelect={(id) => {
                  const m = models.find((m) => m.key === id);
                  if (m) void update({ textGenerationModelSelection: m.selection });
                }}
              />
            </SettingsSection>
            <SettingsSection title="Add account">
              <Select
                label="Provider"
                value="choose"
                disabled={busy}
                options={[
                  { id: "choose", title: "Choose…" },
                  ...Object.keys(schemas).map((id) => ({
                    id,
                    title: id === "claudeAgent" ? "Claude" : id,
                  })),
                ]}
                onSelect={(driver) => {
                  if (driver === "choose") return;
                  Alert.prompt(
                    "Account ID",
                    "Letters, digits, underscores or dashes; start with a letter. For example: codex_work.",
                    [
                      { text: "Cancel", style: "cancel" },
                      {
                        text: "Add",
                        onPress: (value?: string) => {
                          const id = value?.trim();
                          if (!id || !/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/.test(id)) {
                            Alert.alert(
                              "Invalid account ID",
                              "Use a letter followed by up to 63 letters, digits, underscores or dashes.",
                            );
                            return;
                          }
                          void update((latest) => {
                            if (
                              latest.providerInstances[id as ProviderInstanceId] ||
                              config?.providers.some((p) => p.instanceId === id)
                            )
                              throw new Error("That account ID already exists.");
                            return {
                              providerInstances: {
                                ...latest.providerInstances,
                                [id]: {
                                  driver:
                                    config?.providers.find((p) => p.driver === driver)?.driver ??
                                    (driver as ServerProvider["driver"]),
                                  displayName: id,
                                  enabled: true,
                                  config: {},
                                },
                              },
                            };
                          });
                        },
                      },
                    ],
                  );
                }}
              />
            </SettingsSection>
            {config?.providers.map((provider) => {
              const instance = settings.providerInstances[provider.instanceId];
              const schema = schemas[provider.driver as keyof typeof schemas];
              const fields = schema ? deriveProviderSettingsFields({ settingsSchema: schema }) : [];
              const values =
                instance?.config ??
                settings.providers[provider.driver as keyof typeof settings.providers] ??
                {};
              return (
                <View key={provider.instanceId} className="gap-3">
                  <Text className="font-t3-bold text-[18px] text-foreground">
                    {provider.displayName || provider.instanceId}
                  </Text>
                  <Text className="text-[13px] text-foreground-muted">
                    {provider.auth.email || provider.auth.label || provider.auth.status} ·{" "}
                    {provider.version || "Version unavailable"}
                    {provider.message ? `\n${provider.message}` : ""}
                  </Text>
                  <View className="flex-row gap-2">
                    <Pressable
                      accessibilityRole="button"
                      disabled={busy}
                      className="rounded-xl bg-card px-3 py-3"
                      onPress={() =>
                        Alert.prompt(
                          "Account name",
                          undefined,
                          [
                            { text: "Cancel", style: "cancel" },
                            {
                              text: "Save",
                              onPress: (value?: string) => {
                                if (value?.trim())
                                  void patchInstance(provider, { displayName: value.trim() });
                              },
                            },
                          ],
                          "plain-text",
                          provider.displayName || provider.instanceId,
                        )
                      }
                    >
                      <Text className="text-foreground">Rename account</Text>
                    </Pressable>
                    {instance && String(provider.instanceId) !== String(provider.driver) ? (
                      <Pressable
                        accessibilityRole="button"
                        disabled={busy}
                        className="rounded-xl bg-card px-3 py-3"
                        onPress={() =>
                          Alert.alert(
                            "Remove account?",
                            "Existing chats keep their history. They need another available account to continue.",
                            [
                              { text: "Cancel", style: "cancel" },
                              {
                                text: "Remove",
                                style: "destructive",
                                onPress: () => {
                                  void update((latest) => {
                                    const next = { ...latest.providerInstances };
                                    delete next[provider.instanceId];
                                    return { providerInstances: next };
                                  });
                                },
                              },
                            ],
                          )
                        }
                      >
                        <Text className="text-foreground">Remove account</Text>
                      </Pressable>
                    ) : null}
                  </View>
                  <SettingsSection title="Provider configuration">
                    <SettingsSwitchRow
                      icon="power"
                      label="Enabled"
                      value={provider.enabled}
                      disabled={busy}
                      onValueChange={(enabled) => {
                        void patchInstance(provider, { enabled }).catch((e) =>
                          Alert.alert("Could not save", String(e)),
                        );
                      }}
                    />
                    {fields.map((field) =>
                      field.control === "switch" ? (
                        <SettingsSwitchRow
                          key={field.key}
                          icon="slider.horizontal.3"
                          label={field.label}
                          disabled={busy}
                          value={readProviderConfigBoolean(
                            values,
                            field.key,
                            field.defaultBooleanValue,
                          )}
                          onValueChange={(value) => {
                            void patchInstance(provider, {
                              config: nextProviderConfigWithFieldValue(values, field, value),
                            }).catch((e) => Alert.alert("Could not save", String(e)));
                          }}
                        />
                      ) : (
                        <View key={field.key} className="gap-1 p-4">
                          <Text className="text-foreground">{field.label}</Text>
                          <Text className="text-[12px] text-foreground-muted">
                            {field.description}
                          </Text>
                          <TextInput
                            key={`${provider.instanceId}:${field.key}:${readProviderConfigString(values, field.key)}`}
                            accessibilityLabel={field.label}
                            editable={!busy}
                            defaultValue={readProviderConfigString(values, field.key)}
                            autoCapitalize="none"
                            autoCorrect={false}
                            placeholder={field.placeholder}
                            placeholderTextColor={fg}
                            style={{ color: fg, paddingVertical: 12, fontSize: 16 }}
                            onEndEditing={(e) => {
                              if (
                                e.nativeEvent.text !== readProviderConfigString(values, field.key)
                              )
                                void patchInstance(provider, {
                                  config: nextProviderConfigWithFieldValue(
                                    values,
                                    field,
                                    e.nativeEvent.text,
                                  ),
                                }).catch((error) => Alert.alert("Could not save", String(error)));
                            }}
                          />
                        </View>
                      ),
                    )}
                  </SettingsSection>
                  <View className="flex-row flex-wrap gap-2">
                    {providerBusy === provider.instanceId ? (
                      <ActivityIndicator />
                    ) : (
                      ["refresh", "authenticate", "update"].map((kind) => (
                        <Pressable
                          key={kind}
                          disabled={!!providerBusy || busy}
                          accessibilityRole="button"
                          className="rounded-xl bg-card px-3 py-3"
                          onPress={() =>
                            kind === "authenticate"
                              ? Alert.alert(
                                  "Sign in on desktop",
                                  "The provider opens its sign-in flow on your desktop. Keep it available to finish authentication.",
                                  [
                                    { text: "Cancel", style: "cancel" },
                                    {
                                      text: "Start sign-in",
                                      onPress: () => void providerAction(provider, "authenticate"),
                                    },
                                  ],
                                )
                              : void providerAction(provider, kind as "refresh" | "update")
                          }
                        >
                          <Text className="text-foreground">
                            {kind === "authenticate"
                              ? "Sign in"
                              : kind === "update"
                                ? "Update CLI"
                                : "Refresh"}
                          </Text>
                        </Pressable>
                      ))
                    )}
                  </View>
                </View>
              );
            })}
          </>
        )}
      </ScrollView>
    </View>
  );
}
