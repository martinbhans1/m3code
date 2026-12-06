import type { AssetResource, EnvironmentId, ThreadId } from "@t3tools/contracts";
import { base64ToBytes } from "@t3tools/shared/filePreview/bytes";
import { useCallback, useEffect, useState } from "react";

import { resolveAssetUrl } from "~/assets/assetUrls";

import { joinWorkspacePath } from "./workspacePath";
import { ensureEnvironmentApi } from "~/environmentApi";

/** Where a previewed file's bytes come from. */
export type PreviewSource =
  | {
      readonly type: "workspace";
      readonly environmentId: EnvironmentId;
      readonly cwd: string;
      readonly relativePath: string;
      /** Needed to open HTML and PDF through a signed URL. */
      readonly threadId: ThreadId | null;
    }
  | {
      readonly type: "attachment";
      readonly environmentId: EnvironmentId;
      readonly attachmentId: string;
    };

export function previewSourceKey(source: PreviewSource): string {
  return source.type === "workspace"
    ? `workspace:${source.environmentId}:${source.cwd}:${source.relativePath}`
    : `attachment:${source.environmentId}:${source.attachmentId}`;
}

/** The signed-URL resource for a source, when the server will serve it. */
export function previewAssetResource(source: PreviewSource): AssetResource | null {
  if (source.type === "attachment")
    return { _tag: "attachment", attachmentId: source.attachmentId };
  if (!source.threadId) return null;
  // Absolute, so a file opened from another project's folder is refused rather
  // than resolved against the thread's own workspace (where a different file
  // could sit at the same relative path).
  return {
    _tag: "workspace-file",
    threadId: source.threadId,
    path: joinWorkspacePath(source.cwd, source.relativePath),
  };
}

async function fetchPreviewBytes(source: PreviewSource, signal: AbortSignal): Promise<Uint8Array> {
  if (source.type === "workspace") {
    const result = await ensureEnvironmentApi(source.environmentId).projects.readFileBytes({
      cwd: source.cwd,
      relativePath: source.relativePath,
    });
    return base64ToBytes(result.base64);
  }
  const asset = await resolveAssetUrl(source.environmentId, {
    _tag: "attachment",
    attachmentId: source.attachmentId,
  });
  const response = await fetch(asset.url, { signal, credentials: "omit" });
  if (!response.ok) throw new Error(`The attachment could not be loaded (${response.status}).`);
  return new Uint8Array(await response.arrayBuffer());
}

/**
 * Recently read files, so switching between a preview and its source (or back
 * to a file) does not read it again. Bounded by total bytes, oldest first out.
 */
const CACHE_LIMIT_BYTES = 64 * 1024 * 1024;
const bytesCache = new Map<string, Uint8Array>();

function remember(key: string, bytes: Uint8Array) {
  bytesCache.delete(key);
  bytesCache.set(key, bytes);
  let total = 0;
  for (const value of bytesCache.values()) total += value.byteLength;
  for (const [oldKey, value] of bytesCache) {
    if (total <= CACHE_LIMIT_BYTES || oldKey === key) break;
    bytesCache.delete(oldKey);
    total -= value.byteLength;
  }
}

export type PreviewBytesState =
  | { readonly status: "loading"; readonly bytes: null; readonly error: null }
  | { readonly status: "ready"; readonly bytes: Uint8Array; readonly error: null }
  | { readonly status: "error"; readonly bytes: null; readonly error: string };

function errorMessage(cause: unknown): string {
  if (cause && typeof cause === "object" && "message" in cause) {
    const message = String((cause as { message: unknown }).message);
    if (message) return message;
  }
  return "The file could not be read.";
}

/**
 * The bytes behind a preview. `reloadKey` forces a fresh read (the user asked
 * to reload, or the file changed on disk).
 */
export function usePreviewBytes(
  source: PreviewSource | null,
  reloadKey = 0,
): PreviewBytesState & { readonly reload: () => void } {
  const key = source ? previewSourceKey(source) : null;
  const [manualReload, setManualReload] = useState(0);
  const [state, setState] = useState<{ key: string | null; value: PreviewBytesState }>(() => {
    const cached = key ? bytesCache.get(key) : undefined;
    return {
      key,
      value: cached
        ? { status: "ready", bytes: cached, error: null }
        : { status: "loading", bytes: null, error: null },
    };
  });

  const sourceJson = source ? JSON.stringify(source) : null;
  useEffect(() => {
    if (!sourceJson || !key) return;
    const currentSource = JSON.parse(sourceJson) as PreviewSource;
    const forced = reloadKey > 0 || manualReload > 0;
    const cached = forced ? undefined : bytesCache.get(key);
    if (cached) {
      setState({ key, value: { status: "ready", bytes: cached, error: null } });
      return;
    }
    const controller = new AbortController();
    setState((current) =>
      current.key === key && current.value.status === "ready"
        ? current
        : { key, value: { status: "loading", bytes: null, error: null } },
    );
    fetchPreviewBytes(currentSource, controller.signal).then(
      (bytes) => {
        if (controller.signal.aborted) return;
        remember(key, bytes);
        setState({ key, value: { status: "ready", bytes, error: null } });
      },
      (cause: unknown) => {
        if (controller.signal.aborted) return;
        setState({ key, value: { status: "error", bytes: null, error: errorMessage(cause) } });
      },
    );
    return () => controller.abort();
  }, [key, manualReload, reloadKey, sourceJson]);

  const reload = useCallback(() => setManualReload((value) => value + 1), []);
  const value: PreviewBytesState =
    state.key === key ? state.value : { status: "loading", bytes: null, error: null };
  return { ...value, reload };
}
