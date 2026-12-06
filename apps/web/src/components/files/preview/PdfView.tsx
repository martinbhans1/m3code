import { LegendList } from "@legendapp/list/react";
import { previewErrorMessage } from "@t3tools/shared/filePreview/parse";
import { MinusIcon, PlusIcon } from "lucide-react";
import { getDocument, GlobalWorkerOptions, type PDFDocumentProxy } from "pdfjs-dist";
import pdfWorkerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { useEffect, useRef, useState } from "react";

import { PreviewError, PreviewLoading } from "./PreviewChrome";

/**
 * PDFs drawn page by page with pdf.js. This whole module (and pdf.js with it)
 * loads only when a PDF is opened; only the pages near the scroll position
 * are rendered.
 */

GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

const PAGE_GAP = 12;
const ZOOM_STEPS = [0.5, 0.75, 1, 1.25, 1.5, 2, 3];

type LoadState =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; document: PDFDocumentProxy; aspect: number };

export default function PdfView({ bytes }: { bytes: Uint8Array }) {
  const [state, setState] = useState<LoadState>({ status: "loading" });
  const [zoom, setZoom] = useState(1);
  const [width, setWidth] = useState(0);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let cancelled = false;
    setState({ status: "loading" });
    // pdf.js takes ownership of the buffer it is given; hand it a copy.
    const task = getDocument({
      data: bytes.slice(),
      enableXfa: false,
    });
    task.promise
      .then(async (document) => {
        const first = await document.getPage(1);
        const viewport = first.getViewport({ scale: 1 });
        if (cancelled) return;
        setState({ status: "ready", document, aspect: viewport.height / viewport.width });
      })
      .catch((cause: unknown) => {
        if (!cancelled) setState({ status: "error", message: pdfErrorMessage(cause) });
      });
    return () => {
      cancelled = true;
      void task.destroy();
    };
  }, [bytes]);

  useEffect(() => {
    const element = containerRef.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setWidth(Math.floor(entry.contentRect.width));
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [state.status]);

  if (state.status === "loading") return <PreviewLoading label="Opening PDF…" />;
  if (state.status === "error") return <PreviewError message={state.message} />;

  const pageWidth = Math.max(120, Math.floor((width - 32) * zoom));
  const pageNumbers = Array.from({ length: state.document.numPages }, (_, index) => index + 1);
  const zoomIndex = ZOOM_STEPS.indexOf(zoom);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center gap-2 border-b border-border/60 px-3 py-1 text-[11px] text-muted-foreground">
        <span className="tabular-nums">
          {state.document.numPages.toLocaleString()}{" "}
          {state.document.numPages === 1 ? "page" : "pages"}
        </span>
        <div className="ml-auto flex items-center gap-1">
          <button
            type="button"
            aria-label="Zoom out"
            disabled={zoomIndex <= 0}
            className="rounded p-0.5 hover:bg-accent disabled:opacity-40"
            onClick={() => setZoom(ZOOM_STEPS[Math.max(0, zoomIndex - 1)]!)}
          >
            <MinusIcon className="size-3.5" />
          </button>
          <button
            type="button"
            className="w-10 rounded py-0.5 text-center tabular-nums hover:bg-accent"
            onClick={() => setZoom(1)}
          >
            {Math.round(zoom * 100)}%
          </button>
          <button
            type="button"
            aria-label="Zoom in"
            disabled={zoomIndex >= ZOOM_STEPS.length - 1}
            className="rounded p-0.5 hover:bg-accent disabled:opacity-40"
            onClick={() => setZoom(ZOOM_STEPS[Math.min(ZOOM_STEPS.length - 1, zoomIndex + 1)]!)}
          >
            <PlusIcon className="size-3.5" />
          </button>
        </div>
      </div>
      <div ref={containerRef} className="flex min-h-0 flex-1 flex-col bg-muted/40">
        {width > 0 ? (
          <LegendList<number>
            key={zoom}
            data={pageNumbers}
            keyExtractor={(page) => String(page)}
            estimatedItemSize={Math.round(pageWidth * state.aspect) + PAGE_GAP}
            drawDistance={1200}
            recycleItems={false}
            className="min-h-0 flex-1"
            style={{ flex: 1, minHeight: 0 }}
            horizontal={false}
            renderItem={({ item }) => (
              <PdfPage
                document={state.document}
                pageNumber={item}
                width={pageWidth}
                fallbackAspect={state.aspect}
              />
            )}
          />
        ) : null}
      </div>
    </div>
  );
}

function PdfPage({
  document,
  pageNumber,
  width,
  fallbackAspect,
}: {
  document: PDFDocumentProxy;
  pageNumber: number;
  width: number;
  fallbackAspect: number;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [aspect, setAspect] = useState(fallbackAspect);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    let renderTask: { cancel: () => void; promise: Promise<void> } | null = null;
    document
      .getPage(pageNumber)
      .then((page) => {
        if (cancelled) return;
        const base = page.getViewport({ scale: 1 });
        setAspect(base.height / base.width);
        const pixelRatio = Math.min(window.devicePixelRatio || 1, 3);
        const viewport = page.getViewport({ scale: (width / base.width) * pixelRatio });
        const canvas = canvasRef.current;
        if (!canvas) return;
        canvas.width = Math.floor(viewport.width);
        canvas.height = Math.floor(viewport.height);
        renderTask = page.render({ canvas, viewport });
        return renderTask.promise;
      })
      .catch((cause: unknown) => {
        if (cancelled || (cause instanceof Error && cause.name === "RenderingCancelledException")) {
          return;
        }
        setError(previewErrorMessage(cause));
      });
    return () => {
      cancelled = true;
      renderTask?.cancel();
    };
  }, [document, pageNumber, width]);

  return (
    <div className="flex justify-center px-4" style={{ paddingTop: PAGE_GAP }}>
      <div
        className="relative bg-white shadow-sm ring-1 ring-border/60"
        style={{ width, height: Math.round(width * aspect) }}
      >
        {error ? (
          <p className="p-4 text-xs text-destructive">
            Page {pageNumber} could not be drawn: {error}
          </p>
        ) : (
          <canvas ref={canvasRef} aria-label={`Page ${pageNumber}`} className="block size-full" />
        )}
      </div>
    </div>
  );
}

function pdfErrorMessage(cause: unknown): string {
  if (cause instanceof Error && cause.name === "PasswordException") {
    return "This PDF is password protected, so it cannot be previewed.";
  }
  if (cause instanceof Error && cause.name === "InvalidPDFException") {
    return "This file is not a valid PDF.";
  }
  return previewErrorMessage(cause);
}
