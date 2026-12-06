import type { DocModel } from "./documentModel.ts";
import { parseDocx } from "./docx.ts";
import { parseEpub } from "./epub.ts";
import { readFontInfo, type FontInfo } from "./font.ts";
import type { FilePreviewKind } from "./kind.ts";
import { parseNotebookBytes, type NotebookModel } from "./notebook.ts";
import { parseOdp, parseOdt } from "./opendocument.ts";
import { parseRtfBytes } from "./rtf.ts";
import { parsePptx, type DeckModel } from "./slides.ts";
import { parseDelimitedBytes, parseOds, parseXlsx, type WorkbookModel } from "./spreadsheet.ts";

/**
 * One entry point that turns a file's bytes into the model its preview draws.
 * The web runs this in a worker; the phone calls it directly. Archives and
 * databases are browsed interactively instead (see `zip.ts`, `sqlite.ts`).
 */

export type ParsedPreview =
  | { readonly kind: "document"; readonly document: DocModel }
  | { readonly kind: "workbook"; readonly workbook: WorkbookModel }
  | { readonly kind: "deck"; readonly deck: DeckModel }
  | { readonly kind: "notebook"; readonly notebook: NotebookModel }
  | { readonly kind: "font"; readonly font: FontInfo };

export type ParsedPreviewKind = Extract<
  FilePreviewKind,
  | "docx"
  | "odt"
  | "rtf"
  | "epub"
  | "xlsx"
  | "ods"
  | "delimited"
  | "pptx"
  | "odp"
  | "notebook"
  | "font"
>;

export function isParsedPreviewKind(kind: FilePreviewKind): kind is ParsedPreviewKind {
  switch (kind) {
    case "docx":
    case "odt":
    case "rtf":
    case "epub":
    case "xlsx":
    case "ods":
    case "delimited":
    case "pptx":
    case "odp":
    case "notebook":
    case "font":
      return true;
    default:
      return false;
  }
}

export function parsePreview(
  kind: ParsedPreviewKind,
  bytes: Uint8Array,
  name: string,
): ParsedPreview {
  switch (kind) {
    case "docx":
      return { kind: "document", document: parseDocx(bytes) };
    case "odt":
      return { kind: "document", document: parseOdt(bytes) };
    case "rtf":
      return { kind: "document", document: parseRtfBytes(bytes) };
    case "epub":
      return { kind: "document", document: parseEpub(bytes) };
    case "xlsx":
      return { kind: "workbook", workbook: parseXlsx(bytes) };
    case "ods":
      return { kind: "workbook", workbook: parseOds(bytes) };
    case "delimited":
      return { kind: "workbook", workbook: parseDelimitedBytes(bytes, name) };
    case "pptx":
      return { kind: "deck", deck: parsePptx(bytes) };
    case "odp":
      return { kind: "deck", deck: parseOdp(bytes) };
    case "notebook":
      return { kind: "notebook", notebook: parseNotebookBytes(bytes) };
    case "font":
      return { kind: "font", font: readFontInfo(bytes) };
  }
}

/** A message fit to show a person when parsing fails. */
export function previewErrorMessage(cause: unknown): string {
  const message = cause instanceof Error ? cause.message : String(cause);
  if (!message || /^(?:undefined|null)$/.test(message)) return "This file could not be previewed.";
  // Range and type errors from malformed input are not useful to a reader.
  if (cause instanceof RangeError || cause instanceof TypeError) {
    return "This file is damaged or in a variant the preview cannot read.";
  }
  return message;
}

export type { DocModel } from "./documentModel.ts";
export type { FontInfo } from "./font.ts";
export type { NotebookModel } from "./notebook.ts";
export type { DeckModel } from "./slides.ts";
export type { WorkbookModel } from "./spreadsheet.ts";
