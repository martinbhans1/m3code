import type { OrchestrationThreadShell, ThreadId } from "@t3tools/contracts";
import { SymbolView } from "expo-symbols";
import { memo } from "react";
import { Pressable, ScrollView, View, type LayoutChangeEvent } from "react-native";

import { AppText as Text } from "../../components/AppText";
import { useThemeColor } from "../../lib/useThemeColor";

const CHIP_CLASS =
  "flex-row items-center gap-1.5 rounded-full border border-neutral-200/80 bg-neutral-50/90 px-3 py-1.5 dark:border-white/[0.08] dark:bg-white/[0.04]";

export const SIDE_CHATS_ROW_HEIGHT = 40;

/**
 * Above the composer of a conversation that has side chats: one chip per side
 * chat to open it, and one to start another. Side chats never show in the
 * conversation list, so this is where they are found again.
 */
export const ThreadSideChatsRow = memo(function ThreadSideChatsRow(props: {
  readonly sideChats: ReadonlyArray<OrchestrationThreadShell>;
  readonly onOpenSideChat: (threadId: ThreadId) => void;
  readonly onNewSideChat: () => void;
}) {
  const iconColor = String(useThemeColor("--color-icon-subtle"));
  if (props.sideChats.length === 0) return null;
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      keyboardShouldPersistTaps="always"
      style={{ flexGrow: 0, flexShrink: 0 }}
      contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 8, gap: 6 }}
    >
      {props.sideChats.map((sideChat) => {
        const working =
          sideChat.session?.status === "running" || sideChat.session?.status === "starting";
        const needsYou = sideChat.hasPendingApprovals || sideChat.hasPendingUserInput;
        return (
          <Pressable
            key={sideChat.id}
            accessibilityRole="button"
            accessibilityLabel={`Open side chat ${sideChat.title}${needsYou ? ", needs your answer" : ""}`}
            className={CHIP_CLASS}
            style={{ maxWidth: 200 }}
            onPress={() => props.onOpenSideChat(sideChat.id)}
          >
            {needsYou || working ? (
              <View
                className={
                  needsYou ? "h-1.5 w-1.5 rounded-full bg-amber-500" : "h-1.5 w-1.5 rounded-full"
                }
                style={needsYou ? undefined : { backgroundColor: iconColor }}
              />
            ) : (
              <SymbolView
                name="bubble.left.and.bubble.right"
                size={12}
                tintColor={iconColor}
                type="monochrome"
              />
            )}
            <Text
              numberOfLines={1}
              className="shrink font-t3-medium text-xs text-neutral-600 dark:text-neutral-400"
            >
              {sideChat.title}
            </Text>
          </Pressable>
        );
      })}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="New side chat"
        className={CHIP_CLASS}
        onPress={props.onNewSideChat}
      >
        <SymbolView name="plus" size={11} tintColor={iconColor} type="monochrome" />
        <Text className="font-t3-medium text-xs text-neutral-600 dark:text-neutral-400">New</Text>
      </Pressable>
    </ScrollView>
  );
});

/**
 * Under the header of a side chat, in place of the goal line: which
 * conversation it belongs to (tap to go back there), and "Add to chat", which
 * puts a link to this side chat into that conversation's message box and goes
 * back, so its agent gets this answer with the next message.
 */
export const ThreadSideChatBar = memo(function ThreadSideChatBar(props: {
  readonly parentTitle: string;
  readonly canAddToChat: boolean;
  readonly top: number;
  readonly onOpenParent: () => void;
  readonly onAddToChat: () => void;
  readonly onLayout?: (event: LayoutChangeEvent) => void;
}) {
  const iconColor = String(useThemeColor("--color-icon-subtle"));
  return (
    <View
      onLayout={props.onLayout}
      pointerEvents="box-none"
      style={{ position: "absolute", top: props.top, left: 0, right: 0, zIndex: 10 }}
      className="px-3 pt-1"
    >
      <View className="flex-row items-center gap-2 rounded-2xl border border-neutral-200/80 bg-neutral-50/95 px-3 py-2 dark:border-white/[0.08] dark:bg-neutral-900/95">
        <SymbolView
          name="bubble.left.and.bubble.right"
          size={12}
          tintColor={iconColor}
          type="monochrome"
        />
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Side chat of ${props.parentTitle}. Go back to it.`}
          className="min-w-0 flex-1"
          onPress={props.onOpenParent}
        >
          <Text
            numberOfLines={1}
            className="text-[13px] leading-[18px] text-neutral-600 dark:text-neutral-400"
          >
            Side chat of <Text className="font-t3-medium">{props.parentTitle}</Text>
          </Text>
        </Pressable>
        {props.canAddToChat ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Add this side chat to ${props.parentTitle}`}
            hitSlop={8}
            className="flex-row items-center gap-1"
            onPress={props.onAddToChat}
          >
            <SymbolView name="arrowshape.turn.up.left" size={12} tintColor={iconColor} />
            <Text className="font-t3-medium text-xs text-neutral-600 dark:text-neutral-400">
              Add to chat
            </Text>
          </Pressable>
        ) : null}
      </View>
    </View>
  );
});
