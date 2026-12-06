import { useState } from "react";
import { ActivityIndicator, Pressable, View } from "react-native";

import { AppText as Text } from "../../../components/AppText";

/**
 * PDFs and web pages: the app has no web view, so they open in the phone's
 * browser through a short-lived signed link instead of drawing inline.
 */
export function ExternalOpenCard(props: {
  readonly kind: "pdf" | "html";
  readonly openExternal: (() => Promise<void>) | null;
}) {
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const what = props.kind === "pdf" ? "PDFs" : "Web pages";

  const open = () => {
    if (!props.openExternal || opening) return;
    setOpening(true);
    setError(null);
    props.openExternal().then(
      () => setOpening(false),
      (cause: unknown) => {
        setOpening(false);
        setError(
          cause instanceof Error && cause.message
            ? cause.message
            : "The file could not be opened in the browser.",
        );
      },
    );
  };

  return (
    <View className="m-4 rounded-[22px] border border-border bg-card p-5">
      <Text className="font-t3-bold text-lg">
        {props.kind === "pdf" ? "Open this PDF" : "Open this page"}
      </Text>
      <Text className="mt-2 text-sm leading-[21px] text-foreground-muted">
        {props.openExternal
          ? `${what} open in your phone's browser rather than inside the app.`
          : `${what} open in the browser, but this one can't be: it isn't stored where the computer can share a link to it.`}
      </Text>
      {error ? <Text className="mt-2 text-sm text-danger-foreground">{error}</Text> : null}
      {props.openExternal ? (
        <Pressable
          accessibilityRole="button"
          disabled={opening}
          onPress={open}
          className="mt-4 flex-row items-center gap-2 self-start rounded-full bg-primary px-4 py-2.5 active:opacity-70"
        >
          {opening ? <ActivityIndicator size="small" color="#ffffff" /> : null}
          <Text className="text-[13px] font-t3-bold text-primary-foreground">Open in browser</Text>
        </Pressable>
      ) : null}
    </View>
  );
}
