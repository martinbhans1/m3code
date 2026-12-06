import { previewErrorMessage } from "@t3tools/shared/filePreview/parse";
import { Component, type ReactNode } from "react";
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

/**
 * Catches a renderer that throws on a strange file (a malformed SVG, an
 * unexpected model) so the screen shows a message instead of crashing.
 */
export class PreviewErrorBoundary extends Component<
  { readonly resetKey: string; readonly children: ReactNode },
  { readonly error: string | null; readonly resetKey: string }
> {
  override state = { error: null as string | null, resetKey: this.props.resetKey };

  static getDerivedStateFromError(cause: unknown) {
    return { error: previewErrorMessage(cause) };
  }

  static getDerivedStateFromProps(
    props: { readonly resetKey: string },
    state: { readonly error: string | null; readonly resetKey: string },
  ) {
    return props.resetKey === state.resetKey ? null : { error: null, resetKey: props.resetKey };
  }

  override render() {
    if (this.state.error !== null) {
      return <PreviewNotice title="Couldn't preview this file" detail={this.state.error} />;
    }
    return this.props.children;
  }
}

/** A one-line note above a preview ("Showing the first 2 million cells"). */
export function PreviewBanner(props: { readonly text: string }) {
  return <Text className="px-4 pb-1 pt-3 text-xs text-foreground-muted">{props.text}</Text>;
}
