import {
  DocBuilder,
  type DocBlock,
  type DocImage,
  type DocInline,
  type DocModel,
  type DocTableCell,
  displayableImageMimeType,
  safeExternalHref,
} from "./documentModel.ts";
import type { DeckModel, SlideModel } from "./slides.ts";
import { DECK_MAX_SLIDES } from "./slides.ts";
import { elementText, odfText, readOdfContent } from "./spreadsheet.ts";
import {
  attribute,
  childElements,
  findDescendant,
  findDescendants,
  firstChild,
  isElement,
  localName,
  parseXml,
  type XmlElement,
} from "./xml.ts";
import { readZip, readZipFile, readZipText, type ZipArchive } from "./zip.ts";

/** OpenDocument text (.odt) and presentations (.odp), reduced to the shared document model. */

interface OdfStyle {
  readonly parent: string | undefined;
  readonly format: Omit<DocInline, "text">;
  readonly align: "center" | "right" | undefined;
}

interface OdfContext {
  readonly archive: ZipArchive;
  readonly styles: ReadonlyMap<string, OdfStyle>;
  /** List style name → per-level "numbered?" flags. */
  readonly listStyles: ReadonlyMap<string, ReadonlyMap<number, boolean>>;
}

function readStyleElements(
  root: XmlElement | null,
  into: Map<string, OdfStyle>,
  lists: Map<string, Map<number, boolean>>,
) {
  if (!root) return;
  for (const container of [
    findDescendant(root, "automatic-styles"),
    findDescendant(root, "styles"),
  ]) {
    if (!container) continue;
    for (const style of childElements(container, "style")) {
      const name = attribute(style, "name");
      if (!name) continue;
      const text = firstChild(style, "text-properties");
      const paragraph = firstChild(style, "paragraph-properties");
      const weight = text ? attribute(text, "font-weight") : undefined;
      const fontStyle = text ? attribute(text, "font-style") : undefined;
      const underline = text ? attribute(text, "text-underline-style") : undefined;
      const strike = text ? attribute(text, "text-line-through-style") : undefined;
      const position = text ? (attribute(text, "text-position") ?? "") : "";
      const fontName = text ? (attribute(text, "font-name") ?? "") : "";
      const align = paragraph ? attribute(paragraph, "text-align") : undefined;
      into.set(name, {
        parent: attribute(style, "parent-style-name"),
        format: {
          ...(weight === "bold" || Number(weight) >= 600 ? { bold: true as const } : {}),
          ...(fontStyle === "italic" || fontStyle === "oblique" ? { italic: true as const } : {}),
          ...(underline && underline !== "none" ? { underline: true as const } : {}),
          ...(strike && strike !== "none" ? { strike: true as const } : {}),
          ...(position.startsWith("super") ? { superscript: true as const } : {}),
          ...(position.startsWith("sub") ? { subscript: true as const } : {}),
          ...(/mono|courier|consol/i.test(fontName) ? { code: true as const } : {}),
        },
        align:
          align === "center"
            ? "center"
            : align === "end" || align === "right"
              ? "right"
              : undefined,
      });
    }
    for (const listStyle of childElements(container, "list-style")) {
      const name = attribute(listStyle, "name");
      if (!name) continue;
      const levels = new Map<number, boolean>();
      for (const level of listStyle.children) {
        if (!isElement(level)) continue;
        const local = localName(level.name);
        const depth = Number(attribute(level, "level") ?? 1) - 1;
        if (local === "list-level-style-number") levels.set(depth, true);
        else if (local === "list-level-style-bullet") levels.set(depth, false);
      }
      lists.set(name, levels);
    }
  }
}

function readContext(archive: ZipArchive, content: XmlElement): OdfContext {
  const styles = new Map<string, OdfStyle>();
  const listStyles = new Map<string, Map<number, boolean>>();
  const stylesSource = readZipText(archive, "styles.xml");
  readStyleElements(stylesSource ? parseXml(stylesSource) : null, styles, listStyles);
  readStyleElements(content, styles, listStyles);
  return { archive, styles, listStyles };
}

function resolveFormat(
  context: OdfContext,
  styleName: string | undefined,
): Omit<DocInline, "text"> {
  const format: { -readonly [K in keyof Omit<DocInline, "text">]: Omit<DocInline, "text">[K] } = {};
  const seen = new Set<string>();
  let current = styleName;
  const chain: OdfStyle[] = [];
  while (current && !seen.has(current)) {
    seen.add(current);
    const style = context.styles.get(current);
    if (!style) break;
    chain.unshift(style);
    current = style.parent;
  }
  for (const style of chain) Object.assign(format, style.format);
  return format;
}

function resolveAlign(context: OdfContext, styleName: string | undefined) {
  const seen = new Set<string>();
  let current = styleName;
  while (current && !seen.has(current)) {
    seen.add(current);
    const style = context.styles.get(current);
    if (!style) return undefined;
    if (style.align) return style.align;
    current = style.parent;
  }
  return undefined;
}

function frameImage(context: OdfContext, frame: XmlElement): DocImage | null {
  const image = findDescendant(frame, "image");
  const href = image ? attribute(image, "href") : undefined;
  if (!href || /^[a-z]+:/i.test(href)) return null;
  const path = href.replace(/^\.\//, "");
  const mimeType = displayableImageMimeType(path);
  if (!mimeType) return null;
  try {
    const data = readZipFile(context.archive, path, 16 * 1024 * 1024);
    const title = findDescendant(frame, "title") ?? findDescendant(frame, "desc");
    const alt = title ? odfText(title).trim() : "";
    return data ? { mimeType, data, ...(alt ? { alt } : {}) } : null;
  } catch {
    return null;
  }
}

/** Inline content of a paragraph or heading, plus any pictures anchored inside it. */
function paragraphInlines(
  context: OdfContext,
  element: XmlElement,
  inherited: Omit<DocInline, "text">,
  images: DocImage[],
  into: DocInline[] = [],
): DocInline[] {
  for (const child of element.children) {
    if (typeof child === "string") {
      into.push({ text: child, ...inherited });
      continue;
    }
    switch (localName(child.name)) {
      case "span":
        paragraphInlines(
          context,
          child,
          { ...inherited, ...resolveFormat(context, attribute(child, "style-name")) },
          images,
          into,
        );
        break;
      case "a": {
        const href = safeExternalHref(attribute(child, "href"));
        paragraphInlines(context, child, { ...inherited, ...(href ? { href } : {}) }, images, into);
        break;
      }
      case "s":
        into.push({
          text: " ".repeat(Math.max(1, Number(attribute(child, "c") ?? 1))),
          ...inherited,
        });
        break;
      case "tab":
        into.push({ text: "\t", ...inherited });
        break;
      case "line-break":
        into.push({ text: "\n", ...inherited });
        break;
      case "frame": {
        const image = frameImage(context, child);
        if (image) images.push(image);
        else {
          const textBox = firstChild(child, "text-box");
          if (textBox) {
            for (const paragraph of findDescendants(textBox, "p")) {
              paragraphInlines(context, paragraph, inherited, images, into);
            }
          }
        }
        break;
      }
      case "note":
      case "annotation":
      case "bookmark":
      case "bookmark-start":
      case "bookmark-end":
      case "soft-page-break":
        break;
      default:
        paragraphInlines(context, child, inherited, images, into);
    }
  }
  return into;
}

function headingLevelFromStyle(styleName: string | undefined): number {
  if (!styleName) return 0;
  const decoded = styleName.replace(/_20_/g, " ");
  if (/^title$/i.test(decoded)) return 1;
  const match = /^heading\s*(\d)/i.exec(decoded);
  return match ? Number(match[1]) : 0;
}

function convertTextContent(
  context: OdfContext,
  container: XmlElement,
  builder: DocBuilder,
  list?: { readonly styleName: string | undefined; readonly depth: number },
): void {
  for (const child of container.children) {
    if (!isElement(child)) continue;
    if (builder.full) {
      builder.truncated = true;
      return;
    }
    const local = localName(child.name);
    switch (local) {
      case "h":
      case "p": {
        const styleName = attribute(child, "style-name");
        const images: DocImage[] = [];
        const inlines = paragraphInlines(context, child, resolveFormat(context, styleName), images);
        const level =
          local === "h"
            ? Number(attribute(child, "outline-level") ?? 1)
            : headingLevelFromStyle(context.styles.get(styleName ?? "")?.parent ?? styleName) ||
              headingLevelFromStyle(styleName);
        const align = resolveAlign(context, styleName);
        const ordered = list
          ? (context.listStyles.get(list.styleName ?? "")?.get(list.depth) ?? false)
          : false;
        builder.paragraph(inlines, {
          ...(level > 0 && !list ? { heading: level } : {}),
          ...(align ? { align } : {}),
          ...(list ? { list: { ordered, depth: list.depth } } : {}),
          ...(/quot/i.test(styleName ?? "") ? { quote: true } : {}),
        });
        for (const image of images) builder.push({ type: "image", image });
        break;
      }
      case "list": {
        const styleName = attribute(child, "style-name") ?? list?.styleName;
        const depth = list ? list.depth + 1 : 0;
        for (const item of child.children) {
          if (!isElement(item)) continue;
          const itemLocal = localName(item.name);
          if (itemLocal === "list-item" || itemLocal === "list-header") {
            convertTextContent(context, item, builder, { styleName, depth });
          }
        }
        break;
      }
      case "table":
        builder.push(convertTable(context, child));
        break;
      case "section":
      case "index-body":
      case "table-of-content":
      case "alphabetical-index":
      case "illustration-index":
      case "bibliography":
        convertTextContent(context, child, builder, list);
        break;
      case "frame": {
        const image = frameImage(context, child);
        if (image) builder.push({ type: "image", image });
        break;
      }
      default:
        break;
    }
  }
}

function convertTable(context: OdfContext, table: XmlElement): DocBlock {
  const rows: DocTableCell[][] = [];
  const visit = (container: XmlElement, header: boolean) => {
    for (const child of container.children) {
      if (!isElement(child)) continue;
      const local = localName(child.name);
      if (local === "table-header-rows") visit(child, true);
      else if (local === "table-rows" || local === "table-row-group") visit(child, header);
      else if (local === "table-row") {
        const cells: DocTableCell[] = [];
        for (const cell of childElements(child, "table-cell")) {
          const builder = new DocBuilder();
          convertTextContent(context, cell, builder);
          const span = Number(attribute(cell, "number-columns-spanned") ?? 1);
          const repeat = Math.min(64, Number(attribute(cell, "number-columns-repeated") ?? 1));
          for (let index = 0; index < repeat; index += 1) {
            cells.push({
              blocks: builder.blocks,
              ...(span > 1 ? { colSpan: span } : {}),
              ...(header ? { header: true as const } : {}),
            });
          }
        }
        rows.push(cells);
      }
    }
  };
  visit(table, false);
  // Trim columns that are empty in every row (repeated filler cells).
  let width = 0;
  for (const row of rows) {
    for (let index = row.length - 1; index >= 0; index -= 1) {
      if (row[index]!.blocks.length > 0) {
        width = Math.max(width, index + 1);
        break;
      }
    }
  }
  return { type: "table", rows: rows.map((row) => row.slice(0, Math.max(width, 1))) };
}

export function parseOdt(bytes: Uint8Array): DocModel {
  const archive = readZip(bytes);
  const content = readOdfContent(archive);
  const context = readContext(archive, content);
  const builder = new DocBuilder();
  const text = findDescendant(content, "text");
  if (text) convertTextContent(context, text, builder);
  const metaSource = readZipText(archive, "meta.xml");
  const title = metaSource ? elementText(parseXml(metaSource), "title") : null;
  return builder.result(title);
}

export function parseOdp(bytes: Uint8Array): DeckModel {
  const archive = readZip(bytes);
  const content = readOdfContent(archive);
  const context = readContext(archive, content);
  const presentation = findDescendant(content, "presentation");
  const slides: SlideModel[] = [];
  for (const page of presentation ? childElements(presentation, "page") : []) {
    if (slides.length >= DECK_MAX_SLIDES) break;
    const builder = new DocBuilder();
    let title: string | null = null;
    let notes: string | null = null;
    for (const shape of page.children) {
      if (!isElement(shape)) continue;
      const local = localName(shape.name);
      if (local === "notes") {
        const lines = findDescendants(shape, "p")
          .map((paragraph) => odfText(paragraph))
          .filter((line) => line.trim());
        notes = lines.length > 0 ? lines.join("\n") : null;
        continue;
      }
      if (local !== "frame" && local !== "custom-shape" && local !== "g") continue;
      const presentationClass = attribute(shape, "class");
      if (
        presentationClass === "page-number" ||
        presentationClass === "footer" ||
        presentationClass === "date-time"
      ) {
        continue;
      }
      const image = local === "frame" ? frameImage(context, shape) : null;
      if (image) {
        builder.push({ type: "image", image });
        continue;
      }
      const table = local === "frame" ? findDescendant(shape, "table") : undefined;
      if (table) {
        builder.push(convertTable(context, table));
        continue;
      }
      const container = firstChild(shape, "text-box") ?? shape;
      if (presentationClass === "title" && title === null) {
        const text = findDescendants(container, "p")
          .map((paragraph) => odfText(paragraph))
          .join(" ")
          .trim();
        if (text) {
          title = text;
          continue;
        }
      }
      convertTextContent(context, container, builder);
    }
    const pageName = attribute(page, "name");
    slides.push({
      number: slides.length + 1,
      // Unnamed pages are called "page1", "page2"…, which says nothing.
      title: title ?? (pageName && !/^page\d+$/i.test(pageName) ? pageName : null),
      blocks: builder.blocks,
      notes,
      hidden: attribute(page, "visibility") === "hidden",
    });
  }
  return { slides, aspectRatio: null };
}
