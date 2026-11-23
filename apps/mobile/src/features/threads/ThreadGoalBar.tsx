import { THREAD_GOAL_MAX_LENGTH } from "@t3tools/shared/threadTags";
import { SymbolView } from "expo-symbols";
import { memo, useEffect, useState } from "react";
import { Pressable, TextInput, View, type LayoutChangeEvent } from "react-native";

import { AppText as Text } from "../../components/AppText";
import { useThemeColor } from "../../lib/useThemeColor";

/**
 * One line under the header: what finished looks like for this conversation,
 * and whether the user has called it finished. The phone twin of the desktop
 * goal line.
 *
 * The agent writes the goal once, from the opening message; after that it is
 * the user's. Tap the text to edit in place, Done (or tapping away) saves.
 * Editing inline rather than in a system prompt keeps it working on Android,
 * which has no text prompt.
 */
export const ThreadGoalBar = memo(function ThreadGoalBar(props: {
  readonly goal: string | null;
  readonly isCompleted: boolean;
  readonly top: number;
  readonly onSetGoal: (goal: string) => void;
  readonly onSetCompleted: (completed: boolean) => void;
  readonly onLayout?: (event: LayoutChangeEvent) => void;
}) {
  const { goal } = props;
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(goal ?? "");
  const iconColor = String(useThemeColor("--color-icon-subtle"));
  const placeholderColor = String(useThemeColor("--color-placeholder"));
  const foregroundColor = String(useThemeColor("--color-foreground"));

  useEffect(() => {
    if (!editing) setDraft(goal ?? "");
  }, [editing, goal]);

  const commit = () => {
    setEditing(false);
    // The command hook trims, caps and skips a no-op write.
    props.onSetGoal(draft);
  };

  return (
    <View
      onLayout={props.onLayout}
      pointerEvents="box-none"
      style={{ position: "absolute", top: props.top, left: 0, right: 0, zIndex: 10 }}
      className="px-3 pt-1"
    >
      <View className="flex-row items-start gap-2 rounded-2xl border border-neutral-200/80 bg-neutral-50/95 px-3 py-2 dark:border-white/[0.08] dark:bg-neutral-900/95">
        <View style={{ paddingTop: 2 }}>
          <SymbolView
            name="flag"
            size={12}
            tintColor={iconColor}
            type="monochrome"
            style={{ opacity: goal ? 1 : 0.5 }}
          />
        </View>
        {editing ? (
          <TextInput
            accessibilityLabel="Conversation goal"
            autoFocus
            multiline
            blurOnSubmit
            returnKeyType="done"
            value={draft}
            maxLength={THREAD_GOAL_MAX_LENGTH}
            placeholder="What does finished look like?"
            placeholderTextColor={placeholderColor}
            onChangeText={setDraft}
            onSubmitEditing={commit}
            onBlur={commit}
            style={{
              flex: 1,
              minWidth: 0,
              padding: 0,
              fontSize: 13,
              lineHeight: 18,
              maxHeight: 18 * 4,
              color: foregroundColor,
            }}
          />
        ) : (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={
              goal ? `Goal: ${goal}. Tap to edit.` : "Set a goal for this conversation"
            }
            className="min-w-0 flex-1"
            onPress={() => setEditing(true)}
          >
            <Text
              numberOfLines={2}
              className={
                goal
                  ? "text-[13px] leading-[18px] text-neutral-600 dark:text-neutral-400"
                  : "text-[13px] italic leading-[18px] text-neutral-400 dark:text-neutral-500"
              }
            >
              {goal ?? "No goal yet. Tap to set one."}
            </Text>
          </Pressable>
        )}
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ checked: props.isCompleted }}
          accessibilityLabel={props.isCompleted ? "Reopen conversation" : "Mark completed"}
          hitSlop={8}
          className="flex-row items-center gap-1"
          style={{ paddingTop: 1 }}
          onPress={() => props.onSetCompleted(!props.isCompleted)}
        >
          <SymbolView
            name={props.isCompleted ? "checkmark.circle.fill" : "circle"}
            size={13}
            tintColor={props.isCompleted ? "#059669" : iconColor}
            type="monochrome"
          />
          <Text
            className={
              props.isCompleted
                ? "font-t3-medium text-xs text-emerald-600 dark:text-emerald-400"
                : "font-t3-medium text-xs text-neutral-500 dark:text-neutral-400"
            }
          >
            {props.isCompleted ? "Completed" : "Mark completed"}
          </Text>
        </Pressable>
      </View>
    </View>
  );
});
