import { toggleCall, useVoiceLabel } from "../../state/voice";
import { deriveGitCounts, describeGitCounts } from "@t3tools/client-runtime";
import type { VcsStatusResult } from "@t3tools/contracts";
import { SymbolView } from "expo-symbols";
import { Pressable, useWindowDimensions, View } from "react-native";
import { AppText as Text } from "../../components/AppText";
import { useThemeColor } from "../../lib/useThemeColor";

export function ThreadHeader(props: {
  readonly environmentId: string;
  readonly title: string;
  readonly branch: string | null;
  readonly followupCount: number;
  readonly onOpenFollowups: () => void;
  readonly status: VcsStatusResult | null;
  readonly onLongPress: () => void;
  readonly onOpenReview: () => void;
  readonly onOpenGit: () => void;
}) {
  const voice = useVoiceLabel();
  const { width } = useWindowDimensions();
  const color = useThemeColor("--color-icon-subtle");
  const counts = props.status?.isRepo ? deriveGitCounts(props.status) : null;
  return (
    <View style={{ width: Math.min(420, Math.max(140, width - 156)), alignItems: "center" }}>
      <View style={{ flexDirection: "row", alignItems: "center" }}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={voice ? "End call" : "Call orchestrator"}
          onPress={() => toggleCall([props.environmentId])}
          hitSlop={10}
        >
          <SymbolView name={voice ? "phone.down.fill" : "phone.fill"} size={16} tintColor={color} />
        </Pressable>
        <Pressable onLongPress={props.onLongPress} style={{ flexShrink: 1, marginLeft: 8 }}>
          <Text
            numberOfLines={1}
            className="text-center text-[18px] font-t3-bold tracking-[-0.4px]"
          >
            {props.title}
          </Text>
        </Pressable>
      </View>
      {counts || props.followupCount > 0 ? (
        <View className="flex-row items-center justify-center gap-1" style={{ width: "100%" }}>
          {counts ? (
            <>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`Git actions for ${props.status?.refName ?? props.branch ?? "detached HEAD"}`}
                onPress={props.onOpenGit}
                className="min-w-0 shrink py-1"
              >
                <Text numberOfLines={1} className="text-[11px] text-foreground-muted">
                  {props.status?.refName ?? props.branch ?? "Detached HEAD"}
                </Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`Review changes: ${counts.changedFiles} uncommitted files`}
                onPress={props.onOpenReview}
                className="flex-row items-center gap-1 px-1 py-1"
              >
                <SymbolView name="doc.text" size={12} tintColor={color} />
                <Text className="text-[11px] tabular-nums text-foreground-muted">
                  {counts.changedFiles}
                </Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`Git actions: ${describeGitCounts(counts)}`}
                onPress={props.onOpenGit}
                className="flex-row items-center gap-1 px-1 py-1"
              >
                <SymbolView name="arrow.up" size={12} tintColor={color} />
                <Text className="text-[11px] tabular-nums text-foreground-muted">
                  {counts.hasUpstream ? counts.ahead : "—"}
                </Text>
                {counts.behind > 0 ? (
                  <>
                    <SymbolView name="arrow.down" size={12} tintColor={color} />
                    <Text className="text-[11px] tabular-nums text-foreground-muted">
                      {counts.behind}
                    </Text>
                  </>
                ) : null}
              </Pressable>
            </>
          ) : null}
          {props.followupCount > 0 ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`${props.followupCount} pending follow-ups`}
              accessibilityHint="Opens suggested tasks, newest first"
              onPress={props.onOpenFollowups}
              className="flex-row items-center gap-1 px-1 py-1"
              hitSlop={4}
            >
              <SymbolView name="lightbulb.fill" size={13} tintColor="#eab308" />
              <Text className="text-[11px] font-t3-bold tabular-nums text-foreground-muted">
                {props.followupCount}
              </Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}
