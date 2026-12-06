import type { ParsedPreview, ParsedPreviewKind } from "@t3tools/shared/filePreview/parse";
import { previewErrorMessage } from "@t3tools/shared/filePreview/parse";
import { lazy, Suspense, useEffect, useState } from "react";

import { parsePreviewInWorker } from "./parsePreviewInWorker";
import { PreviewError, PreviewLoading } from "./PreviewChrome";

const DocumentView = lazy(() => import("./DocumentView"));
const WorkbookView = lazy(() => import("./WorkbookView"));
const DeckView = lazy(() => import("./DeckView"));
const NotebookView = lazy(() => import("./NotebookView"));
const FontView = lazy(() => import("./FontView"));

type ParseState =
  | { status: "loading" }
  | { status: "ready"; preview: ParsedPreview }
  | { status: "error"; message: string };

/** Office files, books, notebooks, tables and fonts: parsed in a worker, then drawn. */
export default function ParsedView({
  kind,
  name,
  bytes,
  resetKey,
  cwd,
}: {
  kind: ParsedPreviewKind;
  name: string;
  bytes: Uint8Array;
  resetKey: string;
  cwd: string | undefined;
}) {
  const [state, setState] = useState<ParseState>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setState({ status: "loading" });
    parsePreviewInWorker(kind, bytes, name).then(
      (preview) => {
        if (!cancelled) setState({ status: "ready", preview });
      },
      (cause: unknown) => {
        if (!cancelled) setState({ status: "error", message: previewErrorMessage(cause) });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [attempt, bytes, kind, name]);

  if (state.status === "loading") return <PreviewLoading label="Reading file…" />;
  if (state.status === "error") {
    return <PreviewError message={state.message} onRetry={() => setAttempt((n) => n + 1)} />;
  }
  const preview = state.preview;
  return (
    <Suspense fallback={<PreviewLoading />}>
      {preview.kind === "document" ? (
        <DocumentView document={preview.document} />
      ) : preview.kind === "workbook" ? (
        <WorkbookView
          workbook={preview.workbook}
          resetKey={resetKey}
          headerRow={kind === "delimited"}
        />
      ) : preview.kind === "deck" ? (
        <DeckView deck={preview.deck} />
      ) : preview.kind === "notebook" ? (
        <NotebookView notebook={preview.notebook} cwd={cwd} />
      ) : (
        <FontView bytes={bytes} font={preview.font} />
      )}
    </Suspense>
  );
}
