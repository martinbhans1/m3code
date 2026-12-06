import { ActivityIndicator, View } from "react-native";

import { AppText as Text } from "../../../components/AppText";
import { EmptyState } from "../../../components/EmptyState";
import { useThemeColor } from "../../../lib/useThemeColor";

export function PreviewLoading(props: { readonly label: string }) {
  const iconColor = String(useThemeColor("--color-icon-subtle"));
  return (
    <View className="flex-1 items-center justify-center gap-3 p-6">
      <ActivityIndicator color={iconColor} />
      <Text className="text-center text-sm text-foreground-muted">{props.label}</Text>
    </View>
  );
}

/** A full-area message for files that cannot be shown, or failed to. */
export function PreviewNotice(props: {
  readonly title: string;
  readonly detail: string;
  readonly actionLabel?: string;
  readonly onAction?: () => void;
}) {
  return (
    <View className="p-4">
      <EmptyState
        title={props.title}
        detail={props.detail}
        {...(props.actionLabel && props.onAction
          ? { actionLabel: props.actionLabel, onAction: props.onAction }
          : {})}
      />
    </View>
  );
}

/** A one-line note above a preview ("Showing the first 2 million cells"). */
export function PreviewBanner(props: { readonly text: string }) {
  return <Text className="px-4 pb-1 pt-3 text-xs text-foreground-muted">{props.text}</Text>;
}
