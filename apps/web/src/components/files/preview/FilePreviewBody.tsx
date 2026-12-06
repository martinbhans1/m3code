import type { FilePreviewKind } from "@t3tools/shared/filePreview";
import { isParsedPreviewKind } from "@t3tools/shared/filePreview/parse";
import { lazy, Suspense } from "react";

import { RenderErrorBoundary } from "~/components/RenderErrorBoundary";

import { PreviewError, PreviewLoading } from "./PreviewChrome";

// Every renderer is its own chunk, so opening one kind of file never loads the
// code (pdf.js, the HEIC decoder, the grid) behind the others.
const ParsedView = lazy(() => import("./ParsedView"));
const ImageView = lazy(() => import("./ImageView"));
const PdfView = lazy(() => import("./PdfView"));
const HtmlView = lazy(() => import("./HtmlView"));
const MermaidView = lazy(() => import("./MermaidView"));
const TextView = lazy(() => import("./TextView"));
const ZipView = lazy(() => import("./ZipView"));
const SqliteView = lazy(() => import("./SqliteView"));

export interface FilePreviewContext {
  /** Workspace root, so Markdown links and images resolve. */
  readonly cwd: string | undefined;
  /** Signed URL serving this exact file, when the server offers one (HTML pages use it). */
  readonly assetUrl: string | null;
}

/** Draws a file's bytes as the preview its kind calls for. */
export function FilePreviewBody({
  kind,
  name,
  bytes,
  resetKey,
  context,
}: {
  kind: FilePreviewKind;
  name: string;
  bytes: Uint8Array;
  resetKey: string;
  context: FilePreviewContext;
}) {
  return (
    <RenderErrorBoundary
      resetKeys={[resetKey, bytes]}
      fallback={<PreviewError message="This preview failed to draw." />}
    >
      <Suspense fallback={<PreviewLoading />}>
        <PreviewForKind
          kind={kind}
          name={name}
          bytes={bytes}
          resetKey={resetKey}
          context={context}
        />
      </Suspense>
    </RenderErrorBoundary>
  );
}

function PreviewForKind({
  kind,
  name,
  bytes,
  resetKey,
  context,
}: {
  kind: FilePreviewKind;
  name: string;
  bytes: Uint8Array;
  resetKey: string;
  context: FilePreviewContext;
}) {
  if (isParsedPreviewKind(kind)) {
    return (
      <ParsedView kind={kind} name={name} bytes={bytes} resetKey={resetKey} cwd={context.cwd} />
    );
  }
  switch (kind) {
    case "image":
      return <ImageView bytes={bytes} name={name} format="native" />;
    case "svg":
      return <ImageView bytes={bytes} name={name} format="svg" />;
    case "heic":
      return <ImageView bytes={bytes} name={name} format="heic" />;
    case "tiff":
      return <ImageView bytes={bytes} name={name} format="tiff" />;
    case "pdf":
      return <PdfView bytes={bytes} />;
    case "html":
      return <HtmlView bytes={bytes} name={name} assetUrl={context.assetUrl} />;
    case "mermaid":
      return <MermaidView bytes={bytes} />;
    case "zip":
      return <ZipView bytes={bytes} resetKey={resetKey} context={context} />;
    case "sqlite":
      return <SqliteView bytes={bytes} resetKey={resetKey} />;
    case "markdown":
      return <TextView bytes={bytes} markdown cwd={context.cwd} />;
    default:
      return <TextView bytes={bytes} markdown={false} cwd={context.cwd} />;
  }
}
