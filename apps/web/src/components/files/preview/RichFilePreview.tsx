import type { FilePreviewKind } from "@t3tools/shared/filePreview";
import { useEffect, useState } from "react";

import { resolveAssetUrl } from "~/assets/assetUrls";

import { FilePreviewBody } from "./FilePreviewBody";
import { PreviewError, PreviewLoading } from "./PreviewChrome";
import {
  previewAssetResource,
  previewSourceKey,
  usePreviewBytes,
  type PreviewSource,
} from "./previewSource";

/**
 * A file previewed from where it lives (the workspace or a chat attachment):
 * reads its bytes, then draws them. Web pages also get a signed URL so they
 * can run in their own sandboxed origin.
 */
export function RichFilePreview({
  source,
  kind,
  name,
  cwd,
  reloadKey = 0,
}: {
  source: PreviewSource;
  kind: FilePreviewKind;
  name: string;
  cwd: string | undefined;
  reloadKey?: number;
}) {
  const bytes = usePreviewBytes(source, reloadKey);
  const assetUrl = usePreviewAssetUrl(kind === "html" ? source : null);
  const key = previewSourceKey(source);

  if (bytes.status === "loading" || assetUrl.status === "pending") return <PreviewLoading />;
  if (bytes.status === "error")
    return <PreviewError message={bytes.error} onRetry={bytes.reload} />;
  return (
    <FilePreviewBody
      kind={kind}
      name={name}
      bytes={bytes.bytes}
      resetKey={key}
      context={{ cwd, assetUrl: assetUrl.status === "ready" ? assetUrl.url : null }}
    />
  );
}

function usePreviewAssetUrl(
  source: PreviewSource | null,
): { status: "none" } | { status: "pending" } | { status: "ready"; url: string } {
  const resource = source ? previewAssetResource(source) : null;
  const environmentId = source?.environmentId ?? null;
  const resourceJson = resource ? JSON.stringify(resource) : null;
  const [state, setState] = useState<{ key: string | null; url: string | null }>({
    key: null,
    url: null,
  });
  const key = environmentId && resourceJson ? `${environmentId}:${resourceJson}` : null;

  useEffect(() => {
    if (!environmentId || !resourceJson || !key) return;
    let cancelled = false;
    resolveAssetUrl(environmentId, JSON.parse(resourceJson)).then(
      (result) => {
        if (!cancelled) setState({ key, url: result.url });
      },
      () => {
        if (!cancelled) setState({ key, url: null });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [environmentId, key, resourceJson]);

  if (!key) return { status: "none" };
  if (state.key !== key) return { status: "pending" };
  return state.url ? { status: "ready", url: state.url } : { status: "none" };
}
