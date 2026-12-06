/**
 * A platform-neutral model of a text document — what Word, OpenDocument text,
 * RTF and EPUB previews all reduce to. The web renders it as DOM and the phone
 * as native views, so neither has to understand any of the file formats.
 */

export interface DocInline {
  readonly text: string;
  readonly bold?: true;
  readonly italic?: true;
  readonly underline?: true;
  readonly strike?: true;
  readonly code?: true;
  readonly superscript?: true;
  readonly subscript?: true;
  /** External links only (http, https, mailto); internal anchors are dropped. */
  readonly href?: string;
}

export interface DocImage {
  readonly mimeType: string;
  readonly data: Uint8Array;
  readonly alt?: string;
}

export interface DocTableCell {
  readonly blocks: ReadonlyArray<DocBlock>;
  readonly colSpan?: number;
  readonly header?: true;
}

export type DocBlock =
  | {
      readonly type: "paragraph";
      readonly inlines: ReadonlyArray<DocInline>;
      readonly align?: "center" | "right";
      readonly quote?: true;
      readonly list?: { readonly ordered: boolean; readonly depth: number };
    }
  | { readonly type: "heading"; readonly level: number; readonly inlines: ReadonlyArray<DocInline> }
  | { readonly type: "table"; readonly rows: ReadonlyArray<ReadonlyArray<DocTableCell>> }
  | { readonly type: "image"; readonly image: DocImage }
  | { readonly type: "code"; readonly text: string }
  | { readonly type: "rule" }
  | { readonly type: "pageBreak" };

export interface DocModel {
  readonly title: string | null;
  readonly blocks: ReadonlyArray<DocBlock>;
  /** True when the document was longer than the preview keeps. */
  readonly truncated: boolean;
}

/** Most blocks a document preview keeps; the views are virtualised past this anyway. */
export const DOC_MAX_BLOCKS = 50_000;

/** Images a platform image view can show; others (EMF, WMF) are skipped. */
const DISPLAYABLE_IMAGE_TYPES: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  bmp: "image/bmp",
  webp: "image/webp",
  svg: "image/svg+xml",
};

export function displayableImageMimeType(path: string): string | null {
  const extension = path.split(".").pop()?.toLowerCase() ?? "";
  return DISPLAYABLE_IMAGE_TYPES[extension] ?? null;
}

export function safeExternalHref(href: string | undefined): string | undefined {
  if (!href) return undefined;
  const trimmed = href.trim();
  return /^(?:https?:|mailto:)/i.test(trimmed) ? trimmed : undefined;
}

export function inlinesText(inlines: ReadonlyArray<DocInline>): string {
  let text = "";
  for (const inline of inlines) text += inline.text;
  return text;
}

/** Merge neighbouring runs with identical formatting and drop empty ones. */
export function normalizeInlines(inlines: ReadonlyArray<DocInline>): DocInline[] {
  const result: DocInline[] = [];
  for (const inline of inlines) {
    if (inline.text.length === 0) continue;
    const previous = result[result.length - 1];
    if (previous && sameFormatting(previous, inline)) {
      result[result.length - 1] = { ...previous, text: previous.text + inline.text };
    } else {
      result.push(inline);
    }
  }
  return result;
}

function sameFormatting(a: DocInline, b: DocInline): boolean {
  return (
    a.bold === b.bold &&
    a.italic === b.italic &&
    a.underline === b.underline &&
    a.strike === b.strike &&
    a.code === b.code &&
    a.superscript === b.superscript &&
    a.subscript === b.subscript &&
    a.href === b.href
  );
}

/** Collects blocks with the size cap applied in one place. */
export class DocBuilder {
  readonly blocks: DocBlock[] = [];
  truncated = false;

  get full(): boolean {
    return this.blocks.length >= DOC_MAX_BLOCKS;
  }

  push(block: DocBlock): void {
    if (this.full) {
      this.truncated = true;
      return;
    }
    this.blocks.push(block);
  }

  paragraph(
    inlines: ReadonlyArray<DocInline>,
    options?: {
      readonly align?: "center" | "right";
      readonly quote?: boolean;
      readonly list?: { readonly ordered: boolean; readonly depth: number };
      readonly heading?: number;
      readonly keepEmpty?: boolean;
    },
  ): void {
    const normalized = normalizeInlines(inlines);
    if (normalized.length === 0 && !options?.keepEmpty && !options?.list) return;
    if (options?.heading && options.heading > 0) {
      if (normalized.length === 0) return;
      this.push({ type: "heading", level: Math.min(6, options.heading), inlines: normalized });
      return;
    }
    this.push({
      type: "paragraph",
      inlines: normalized,
      ...(options?.align ? { align: options.align } : {}),
      ...(options?.quote ? { quote: true as const } : {}),
      ...(options?.list ? { list: options.list } : {}),
    });
  }

  result(title: string | null): DocModel {
    return { title, blocks: this.blocks, truncated: this.truncated };
  }
}
