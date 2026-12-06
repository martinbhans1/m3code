import { filePreviewKind } from "@t3tools/shared/filePreview";
import { Stack, useLocalSearchParams } from "expo-router";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "../../components/AppText";
import { resolveAssetUrl } from "../../lib/assetUrls";
import { useThemeColor } from "../../lib/useThemeColor";
import { useThreadSelection } from "../../state/use-thread-selection";
import { FilePreviewBody, type FilePreviewContent } from "./preview/FilePreviewBody";
import { previewOffersSourceToggle } from "./preview/previewModel";
import { PreviewLoading, PreviewNotice } from "./preview/PreviewStates";

type AttachmentLoadState =
  | { readonly status: "loading" }
  | { readonly status: "ready"; readonly content: FilePreviewContent | null }
  | { readonly status: "error"; readonly message: string };

function firstRouteParam(value: string | string[] | undefined): string | null {
  return Array.isArray(value) ? (value[0] ?? null) : (value ?? null);
}

/**
 * A file someone attached to a chat message. The server keeps attachments;
 * the phone fetches the bytes through a short-lived signed link and previews
 * them with the same body as files linked in chat.
 */
export function AttachmentPreviewScreen() {
  const params = useLocalSearchParams<{
    id?: string | string[];
    name?: string | string[];
    mime?: string | string[];
  }>();
  const attachmentId = firstRouteParam(params.id);
  const name = firstRouteParam(params.name) ?? "Attachment";
  const mimeType = firstRouteParam(params.mime);
  const { selectedThreadRef, selectedEnvironmentConnection } = useThreadSelection();
  const environmentId = selectedThreadRef?.environmentId ?? null;
  const httpBaseUrl = selectedEnvironmentConnection?.httpBaseUrl ?? null;
  const kind = filePreviewKind(name, mimeType);
  const [reloadKey, setReloadKey] = useState(0);
  const [showSource, setShowSource] = useState(false);
  const [state, setState] = useState<AttachmentLoadState>({ status: "loading" });
  const insets = useSafeAreaInsets();
  const iconColor = String(useThemeColor("--color-icon"));

  const resolveUrl = useCallback(async () => {
    if (!environmentId || !httpBaseUrl || !attachmentId) {
      throw new Error("Not connected to this computer right now.");
    }
    const { url } = await resolveAssetUrl({
      environmentId,
      httpBaseUrl,
      resource: { _tag: "attachment", attachmentId },
    });
    return url;
  }, [attachmentId, environmentId, httpBaseUrl]);

  useEffect(() => {
    if (!attachmentId) {
      setState({ status: "error", message: "This attachment could not be found." });
      return;
    }
    // PDFs only ever open in the browser, so there is nothing to download.
    if (kind === "pdf") {
      setState({ status: "ready", content: null });
      return;
    }
    let cancelled = false;
    setState({ status: "loading" });
    resolveUrl()
      .then((url) => fetch(url))
      .then(async (response) => {
        if (!response.ok) {
          throw new Error(`The attachment could not be downloaded (${response.status}).`);
        }
        return new Uint8Array(await response.arrayBuffer());
      })
      .then(
        (bytes) => {
          if (!cancelled) setState({ status: "ready", content: { type: "bytes", bytes } });
        },
        (error: unknown) => {
          if (cancelled) return;
          setState({
            status: "error",
            message:
              error instanceof Error && error.message
                ? error.message
                : "The attachment could not be downloaded.",
          });
        },
      );
    return () => {
      cancelled = true;
    };
  }, [attachmentId, kind, reloadKey, resolveUrl]);

  const openExternal = useMemo(() => {
    if (kind !== "pdf" && kind !== "html") return null;
    if (!environmentId || !httpBaseUrl || !attachmentId) return null;
    return async () => {
      const url = await resolveUrl();
      const WebBrowser = await import("expo-web-browser");
      await WebBrowser.openBrowserAsync(url);
    };
  }, [attachmentId, environmentId, httpBaseUrl, kind, resolveUrl]);

  const hasSourceToggle = previewOffersSourceToggle(kind);
  const toggleSource = useCallback(() => setShowSource((value) => !value), []);

  return (
    <View className="flex-1 bg-sheet">
      <Stack.Screen
        options={{
          headerTitle: name,
          headerRight: hasSourceToggle
            ? () => (
                <Pressable hitSlop={8} onPress={toggleSource}>
                  <Text className="font-t3-medium text-[15px]" style={{ color: iconColor }}>
                    {showSource ? "Preview" : "Source"}
                  </Text>
                </Pressable>
              )
            : undefined,
        }}
      />
      {state.status === "loading" ? (
        <PreviewLoading label={`Downloading ${name}...`} />
      ) : state.status === "error" ? (
        <PreviewNotice
          title="Couldn't open this attachment"
          detail={state.message}
          actionLabel="Try again"
          onAction={() => setReloadKey((value) => value + 1)}
        />
      ) : (
        <FilePreviewBody
          kind={kind}
          name={name}
          content={state.content}
          showSource={showSource}
          openExternal={openExternal}
          bottomInset={insets.bottom}
        />
      )}
    </View>
  );
}
