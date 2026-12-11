import { deriveGitCounts, describeGitCounts } from "@t3tools/client-runtime";
import type { VcsStatusResult } from "@t3tools/contracts";
import { SymbolView } from "expo-symbols";
import { Pressable, View } from "react-native";
import { AppText as Text } from "../../components/AppText";
import { useThemeColor } from "../../lib/useThemeColor";

export function ThreadWorkspaceFooter(props: {
  status: VcsStatusResult;
  bottomInset: number;
  onOpenReview: () => void;
}) {
  const counts = deriveGitCounts(props.status);
  const color = useThemeColor("--color-icon");
  return (
    <View
      className="flex-row items-center gap-3 bg-screen px-5 pt-1"
      style={{ paddingBottom: props.bottomInset }}
    >
      <Text numberOfLines={1} className="min-w-0 flex-1 text-[11px] text-foreground-muted">
        {props.status.refName ?? "Detached HEAD"}
      </Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Review changes: ${describeGitCounts(counts)}`}
        onPress={props.onOpenReview}
        hitSlop={6}
        className="flex-row items-center gap-1 py-2"
      >
        <SymbolView name="doc.text" size={12} tintColor={color} />
        <Text className="text-[12px] text-foreground-muted">{counts.changedFiles} files</Text>
      </Pressable>
      <View
        accessible
        accessibilityLabel={describeGitCounts(counts)}
        className="flex-row items-center gap-1"
      >
        <SymbolView name="arrow.up" size={12} tintColor={color} />
        <Text className="text-[12px] text-foreground-muted">
          {counts.hasUpstream ? `${counts.ahead} to push` : "No upstream"}
        </Text>
        {counts.behind > 0 ? (
          <>
            <SymbolView name="arrow.down" size={12} tintColor={color} />
            <Text className="text-[12px] text-foreground-muted">{counts.behind}</Text>
          </>
        ) : null}
      </View>
    </View>
  );
}
