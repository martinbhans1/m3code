/// <reference lib="webworker" />
import { decodeTiff, downscaleRgba, type RgbaImage } from "@t3tools/shared/filePreview/image";
import {
  parsePreview,
  previewErrorMessage,
  type ParsedPreview,
  type ParsedPreviewKind,
} from "@t3tools/shared/filePreview/parse";

/**
 * Parses office documents, spreadsheets, slides, notebooks and fonts, and
 * decodes TIFF images, off the main thread, so a large file never freezes the
 * app while it is read.
 */

export type PreviewWorkerRequest =
  | {
      readonly id: number;
      readonly op: "parse";
      readonly kind: ParsedPreviewKind;
      readonly name: string;
      readonly bytes: Uint8Array;
    }
  | { readonly id: number; readonly op: "tiff"; readonly bytes: Uint8Array };

export type PreviewWorkerResult =
  | { readonly op: "parse"; readonly preview: ParsedPreview }
  | { readonly op: "tiff"; readonly image: RgbaImage };

export type PreviewWorkerResponse =
  | { readonly id: number; readonly ok: true; readonly result: PreviewWorkerResult }
  | { readonly id: number; readonly ok: false; readonly error: string };

/** Largest side of a decoded TIFF handed back for display. */
const TIFF_MAX_DIMENSION = 8192;

self.addEventListener("message", (event: MessageEvent<PreviewWorkerRequest>) => {
  const request = event.data;
  let response: PreviewWorkerResponse;
  const transfer: Transferable[] = [];
  try {
    if (request.op === "parse") {
      response = {
        id: request.id,
        ok: true,
        result: { op: "parse", preview: parsePreview(request.kind, request.bytes, request.name) },
      };
    } else {
      const image = downscaleRgba(decodeTiff(request.bytes), TIFF_MAX_DIMENSION);
      transfer.push(image.rgba.buffer);
      response = { id: request.id, ok: true, result: { op: "tiff", image } };
    }
  } catch (cause) {
    response = { id: request.id, ok: false, error: previewErrorMessage(cause) };
  }
  self.postMessage(response, { transfer });
});
