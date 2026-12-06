import { useEffect, useState } from "react";

/**
 * Native image and font loaders read from a URI, not from bytes in memory.
 * Previews write what they show to the app's cache folder and remove it when
 * the preview closes.
 */

const CACHE_DIRECTORY = "file-preview";
let sequence = 0;

export interface PreviewCacheFile {
  readonly uri: string;
  readonly dispose: () => void;
}

export async function writePreviewCacheFile(
  bytes: Uint8Array,
  extension: string,
): Promise<PreviewCacheFile> {
  const { Directory, File, Paths } = await import("expo-file-system");
  const directory = new Directory(Paths.cache, CACHE_DIRECTORY);
  directory.create({ idempotent: true, intermediates: true });
  sequence += 1;
  const file = new File(directory, `preview-${Date.now()}-${sequence}.${extension}`);
  file.create({ overwrite: true });
  file.write(bytes);
  return {
    uri: file.uri,
    dispose: () => {
      try {
        if (file.exists) file.delete();
      } catch {
        // Cache cleanup is best-effort; the OS clears this folder anyway.
      }
    },
  };
}

export type CacheFileState =
  | { readonly status: "loading" }
  | { readonly status: "ready"; readonly uri: string }
  | { readonly status: "error"; readonly message: string };

/** A cache file holding `bytes` for as long as the calling view is on screen. */
export function usePreviewCacheFile(bytes: Uint8Array | null, extension: string): CacheFileState {
  const [state, setState] = useState<CacheFileState>({ status: "loading" });

  useEffect(() => {
    if (!bytes) {
      setState({ status: "loading" });
      return;
    }
    let cancelled = false;
    let written: PreviewCacheFile | null = null;
    setState({ status: "loading" });
    writePreviewCacheFile(bytes, extension).then(
      (file) => {
        if (cancelled) {
          file.dispose();
          return;
        }
        written = file;
        setState({ status: "ready", uri: file.uri });
      },
      () => {
        if (!cancelled) {
          setState({ status: "error", message: "The phone could not prepare this file to show." });
        }
      },
    );
    return () => {
      cancelled = true;
      written?.dispose();
    };
  }, [bytes, extension]);

  return state;
}
