import { Stack } from "expo-router";
import { ScrollView, View } from "react-native";
import { AppText as Text } from "../../components/AppText";
import { ControlPillMenu } from "../../components/ControlPill";
import { SettingsSection, SettingsSwitchRow } from "../../components/SettingsControls";
import {
  updateNavigationPreferences,
  useNavigationPreferences,
} from "../../state/use-navigation-preferences";

function Picker(props: {
  label: string;
  value: string;
  options: readonly { id: string; title: string }[];
  onChange: (value: string) => void;
}) {
  return (
    <ControlPillMenu
      title={props.label}
      actions={props.options.map((o) => ({ ...o, state: o.id === props.value ? "on" : "off" }))}
      onPressAction={({ nativeEvent }) => props.onChange(nativeEvent.event)}
    >
      <View className="flex-row items-center gap-3 p-4">
        <Text className="flex-1 text-[17px] text-foreground">{props.label}</Text>
        <Text className="text-[14px] text-foreground-muted">
          {props.options.find((o) => o.id === props.value)?.title} ▾
        </Text>
      </View>
    </ControlPillMenu>
  );
}
export default function PreferencesSettings() {
  const preferences = useNavigationPreferences();
  return (
    <View className="flex-1 bg-sheet">
      <Stack.Screen options={{ title: "Preferences" }} />
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={{ padding: 20, paddingBottom: 40, gap: 24 }}
      >
        <Text className="text-[14px] text-foreground-muted">
          Saved on this phone. New-chat defaults do not change existing conversations.
        </Text>
        <SettingsSection title="Appearance">
          <Picker
            label="Theme"
            value={preferences.appearance}
            options={[
              { id: "system", title: "System" },
              { id: "light", title: "Light" },
              { id: "dark", title: "Dark" },
            ]}
            onChange={(value) =>
              updateNavigationPreferences({ appearance: value as typeof preferences.appearance })
            }
          />
        </SettingsSection>
        <SettingsSection title="Messages & diffs">
          <SettingsSwitchRow
            icon="text.bubble"
            label="Stream assistant output"
            value={preferences.enableAssistantStreaming}
            onValueChange={(enableAssistantStreaming) =>
              updateNavigationPreferences({ enableAssistantStreaming })
            }
          />
          <SettingsSwitchRow
            icon="text.alignleft"
            label="Wrap diff lines"
            value={preferences.diffWordWrap}
            onValueChange={(diffWordWrap) => updateNavigationPreferences({ diffWordWrap })}
          />
          <SettingsSwitchRow
            icon="line.3.horizontal.decrease"
            label="Ignore whitespace changes"
            value={preferences.diffIgnoreWhitespace}
            onValueChange={(diffIgnoreWhitespace) =>
              updateNavigationPreferences({ diffIgnoreWhitespace })
            }
          />
        </SettingsSection>
        <SettingsSection title="List order">
          <Picker
            label="Chats"
            value={preferences.threadOrder}
            options={[
              { id: "updated_at", title: "Recent user activity" },
              { id: "created_at", title: "Newest created" },
            ]}
            onChange={(value) =>
              updateNavigationPreferences({ threadOrder: value as typeof preferences.threadOrder })
            }
          />
          <Picker
            label="Projects"
            value={preferences.projectOrder}
            options={[
              { id: "activity", title: "Recent activity" },
              { id: "name", title: "Alphabetical" },
            ]}
            onChange={(value) =>
              updateNavigationPreferences({
                projectOrder: value as typeof preferences.projectOrder,
              })
            }
          />
        </SettingsSection>
        <SettingsSection title="New conversations">
          <Picker
            label="Permissions"
            value={preferences.defaultRuntimeMode}
            options={[
              { id: "approval-required", title: "Ask for approval" },
              { id: "full-access", title: "Full access" },
            ]}
            onChange={(value) =>
              updateNavigationPreferences({
                defaultRuntimeMode: value as typeof preferences.defaultRuntimeMode,
              })
            }
          />
          <Picker
            label="Mode"
            value={preferences.defaultInteractionMode}
            options={[
              { id: "default", title: "Default" },
              { id: "plan", title: "Plan" },
            ]}
            onChange={(value) =>
              updateNavigationPreferences({
                defaultInteractionMode: value as typeof preferences.defaultInteractionMode,
              })
            }
          />
        </SettingsSection>
      </ScrollView>
    </View>
  );
}
