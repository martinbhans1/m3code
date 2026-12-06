import { imageMimeType } from "@t3tools/shared/filePreview";
import { previewErrorMessage } from "@t3tools/shared/filePreview/parse";
import { useEffect, useState } from "react";

import { cn } from "~/lib/utils";

import { decodeTiffInWorker } from "./parsePreviewInWorker";
import { PreviewError, PreviewLoading } from "./PreviewChrome";

type ImageFormat = "native" | "svg" | "heic" | "tiff";

async function toDisplayBlob(bytes: Uint8Array, format: ImageFormat, name: string): Promise<Blob> {
  const data = bytes as Uint8Array<ArrayBuffer>;
  switch (format) {
    case "native":
      return new Blob([data], { type: imageMimeType(name) });
    case "svg":
      // Shown through <img>, where SVG scripts and external loads never run.
      return new Blob([data], { type: "image/svg+xml" });
    case "heic": {
      // The decoder (a WebAssembly build of libheif) is large: load it only now.
      const { heicTo } = await import("heic-to/next");
      return heicTo({ blob: new Blob([data]), type: "image/png" });
    }
    case "tiff": {
      const image = await decodeTiffInWorker(bytes);
      const canvas = new OffscreenCanvas(image.width, image.height);
      const context = canvas.getContext("2d");
      if (!context) throw new Error("This TIFF could not be drawn.");
      context.putImageData(
        new ImageData(image.rgba as Uint8ClampedArray<ArrayBuffer>, image.width, image.height),
        0,
        0,
      );
      return canvas.convertToBlob({ type: "image/png" });
    }
  }
}

/** Raster images, SVG, and HEIC/TIFF decoded in the app since browsers cannot show them. */
export default function ImageView({
  bytes,
  name,
  format,
}: {
  bytes: Uint8Array;
  name: string;
  format: ImageFormat;
}) {
  const [state, setState] = useState<
    { status: "loading" } | { status: "ready"; url: string } | { status: "error"; message: string }
  >({ status: "loading" });
  const [actualSize, setActualSize] = useState(false);
  const [dimensions, setDimensions] = useState<{ width: number; height: number } | null>(null);

  useEffect(() => {
    let cancelled = false;
    let url: string | null = null;
    setState({ status: "loading" });
    toDisplayBlob(bytes, format, name).then(
      (blob) => {
        if (cancelled) return;
        url = URL.createObjectURL(blob);
        setState({ status: "ready", url });
      },
      (cause: unknown) => {
        if (!cancelled) setState({ status: "error", message: previewErrorMessage(cause) });
      },
    );
    return () => {
      cancelled = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [bytes, format, name]);

  if (state.status === "loading") {
    return <PreviewLoading label={format === "heic" ? "Decoding HEIC photo…" : undefined} />;
  }
  if (state.status === "error") return <PreviewError message={state.message} />;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center gap-3 border-b border-border/60 px-3 py-1 text-[11px] text-muted-foreground">
        {dimensions ? (
          <span className="tabular-nums">
            {dimensions.width.toLocaleString()} × {dimensions.height.toLocaleString()} px
          </span>
        ) : null}
        <button
          type="button"
          className="ml-auto rounded px-1.5 py-0.5 hover:bg-accent hover:text-foreground"
          onClick={() => setActualSize((value) => !value)}
        >
          {actualSize ? "Fit to panel" : "Actual size"}
        </button>
      </div>
      <div
        className={cn(
          "min-h-0 flex-1 overflow-auto bg-[repeating-conic-gradient(var(--color-muted)_0%_25%,transparent_0%_50%)] bg-[length:16px_16px] p-4",
          !actualSize && "flex items-center justify-center",
        )}
      >
        <img
          src={state.url}
          alt={name}
          onLoad={(event) =>
            setDimensions({
              width: event.currentTarget.naturalWidth,
              height: event.currentTarget.naturalHeight,
            })
          }
          className={cn(actualSize ? "max-w-none" : "max-h-full max-w-full object-contain")}
        />
      </div>
    </div>
  );
}
