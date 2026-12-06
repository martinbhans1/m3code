import type { EnvironmentId } from "@t3tools/contracts";
import { filePreviewKind, type FilePreviewKind } from "@t3tools/shared/filePreview";
import { base64ToBytes } from "@t3tools/shared/filePreview/bytes";
import { Stack, useLocalSearchParams } from "expo-router";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "../../components/AppText";
import { resolveAssetUrl } from "../../lib/assetUrls";
import { useThemeColor } from "../../lib/useThemeColor";
import { getEnvironmentClient } from "../../state/environment-session-registry";
import { useRemoteCatalog } from "../../state/use-remote-catalog";
import { useSelectedThreadWorktree } from "../../state/use-selected-thread-worktree";
import { useThreadSelection } from "../../state/use-thread-selection";
import { FilePreviewBody, type FilePreviewContent } from "./preview/FilePreviewBody";
import {
  joinWorkspacePath,
  previewOffersSourceToggle,
  previewReadsText,
} from "./preview/previewModel";
import { PreviewLoading, PreviewNotice } from "./preview/PreviewStates";
import {
  fileBasename,
  resolveThreadFileReadTarget,
  type ThreadFileReadTarget,
} from "./threadFileTarget";

type FileLoadState =
  | { readonly status: "loading" }
  | { readonly status: "ready"; readonly content: FilePreviewContent | null }
  | { readonly status: "error"; readonly message: string };

function firstRouteParam(value: string | string[] | undefined): string | null {
  return Array.isArray(value) ? (value[0] ?? null) : (value ?? null);
}

function errorDetail(error: unknown, fallback: string): string {
  return error && typeof error === "object" && "message" in error
    ? String((error as { message: unknown }).message)
    : fallback;
}

/**
 * Read what the preview needs: nothing for PDFs (they open in the browser),
 * the capped text read for text-like files, and the raw bytes for the rest.
 */
function useThreadFileContents(
  environmentId: EnvironmentId | null,
  target: ThreadFileReadTarget | null,
  kind: FilePreviewKind,
  reloadKey: number,
): FileLoadState {
  const [state, setState] = useState<FileLoadState>({ status: "loading" });
  const cwd = target?.cwd ?? null;
  const relativePath = target?.relativePath ?? null;

  useEffect(() => {
    if (!environmentId || !cwd || !relativePath) {
      setState({
        status: "error",
        message: "This link does not point at a file the app can find.",
      });
      return;
    }
    if (kind === "pdf") {
      setState({ status: "ready", content: null });
      return;
    }
    const client = getEnvironmentClient(environmentId);
    if (!client) {
      setState({ status: "error", message: "Not connected to this computer right now." });
      return;
    }

    let cancelled = false;
    setState({ status: "loading" });
    const read: Promise<FilePreviewContent> = previewReadsText(kind)
      ? client.projects
          .readFile({ cwd, relativePath })
          .then((file) => ({ type: "text", text: file.contents, truncated: file.truncated }))
      : client.projects
          .readFileBytes({ cwd, relativePath })
          .then((file) => ({ type: "bytes", bytes: base64ToBytes(file.base64) }));
    read.then(
      (content) => {
        if (!cancelled) setState({ status: "ready", content });
      },
      (error: unknown) => {
        if (!cancelled) {
          setState({ status: "error", message: errorDetail(error, "The file could not be read.") });
        }
      },
    );
    return () => {
      cancelled = true;
    };
  }, [cwd, environmentId, kind, relativePath, reloadKey]);

  return state;
}

/**
 * Shows a file a chat message linked to. The phone has no filesystem of its
 * own, so the contents come from the connected computer.
 */
export function ThreadFileRouteScreen() {
  const params = useLocalSearchParams<{ path?: string | string[] }>();
  const target = firstRouteParam(params.path);
  const { selectedThread, selectedThreadRef, selectedEnvironmentConnection } = useThreadSelection();
  const { selectedThreadCwd } = useSelectedThreadWorktree();
  const { projects, threads } = useRemoteCatalog();
  const environmentId = selectedThread?.environmentId ?? null;
  const threadId = selectedThreadRef?.threadId ?? null;
  const httpBaseUrl = selectedEnvironmentConnection?.httpBaseUrl ?? null;
  const [reloadKey, setReloadKey] = useState(0);
  const [showSource, setShowSource] = useState(false);
  const insets = useSafeAreaInsets();
  const iconColor = String(useThemeColor("--color-icon"));

  const readTarget = useMemo(() => {
    if (!target) return null;
    return resolveThreadFileReadTarget({
      target,
      threadCwd: selectedThreadCwd,
      knownRoots: [
        ...projects
          .filter((project) => project.environmentId === environmentId)
          .map((project) => project.workspaceRoot),
        ...threads
          .filter((thread) => thread.environmentId === environmentId)
          .map((thread) => thread.worktreePath),
      ],
    });
  }, [environmentId, projects, selectedThreadCwd, target, threads]);

  const kind = filePreviewKind(readTarget?.relativePath ?? target ?? "");
  const state = useThreadFileContents(environmentId, readTarget, kind, reloadKey);
  const title = target ? fileBasename(target) : "File";
  const hasSourceToggle = previewOffersSourceToggle(kind);

  const openExternal = useMemo(() => {
    if (kind !== "pdf" && kind !== "html") return null;
    if (!environmentId || !threadId || !httpBaseUrl || !readTarget) return null;
    return async () => {
      const { url } = await resolveAssetUrl({
        environmentId,
        httpBaseUrl,
        resource: {
          _tag: "workspace-file",
          threadId,
          path: joinWorkspacePath(readTarget.cwd, readTarget.relativePath),
        },
      });
      const WebBrowser = await import("expo-web-browser");
      await WebBrowser.openBrowserAsync(url);
    };
  }, [environmentId, httpBaseUrl, kind, readTarget, threadId]);

  const toggleSource = useCallback(() => setShowSource((value) => !value), []);

  return (
    <View className="flex-1 bg-sheet">
      <Stack.Screen
        options={{
          headerTitle: title,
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
        <PreviewLoading label={`Loading ${title}...`} />
      ) : state.status === "error" ? (
        <PreviewNotice
          title="Couldn't open this file"
          detail={state.message}
          actionLabel="Try again"
          onAction={() => setReloadKey((value) => value + 1)}
        />
      ) : (
        <FilePreviewBody
          kind={kind}
          name={title}
          content={state.content}
          showSource={showSource}
          line={readTarget?.line ?? null}
          openExternal={openExternal}
          bottomInset={insets.bottom}
        />
      )}
    </View>
  );
}
