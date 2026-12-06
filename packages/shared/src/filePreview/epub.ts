import {
  DocBuilder,
  type DocBlock,
  type DocInline,
  type DocModel,
  type DocTableCell,
  displayableImageMimeType,
  safeExternalHref,
} from "./documentModel.ts";
import {
  attribute,
  childElements,
  findDescendant,
  firstChild,
  localName,
  parseXml,
  textContent,
  type XmlElement,
} from "./xml.ts";
import { readZip, readZipFile, readZipText, resolveZipPath, type ZipArchive } from "./zip.ts";

/**
 * EPUB books: the spine's XHTML chapters converted to the shared document
 * model. HTML is never rendered as HTML, so book content cannot run script or
 * load anything from the network on either platform.
 */

type InlineFormat = Omit<DocInline, "text">;

interface HtmlContext {
  readonly archive: ZipArchive;
  /** Path of the chapter inside the archive, for resolving image references. */
  readonly basePath: string;
  readonly builder: DocBuilder;
}

const BLOCK_ELEMENTS = new Set([
  "p",
  "div",
  "section",
  "article",
  "aside",
  "header",
  "footer",
  "main",
  "nav",
  "figure",
  "figcaption",
  "body",
  "html",
  "address",
  "dl",
  "dt",
  "dd",
  "center",
  "hgroup",
  "details",
  "summary",
  "caption",
]);

function inlineFormatFor(name: string, element: XmlElement, inherited: InlineFormat): InlineFormat {
  switch (name) {
    case "b":
    case "strong":
      return { ...inherited, bold: true };
    case "i":
    case "em":
    case "cite":
    case "var":
    case "dfn":
      return { ...inherited, italic: true };
    case "u":
    case "ins":
      return { ...inherited, underline: true };
    case "s":
    case "strike":
    case "del":
      return { ...inherited, strike: true };
    case "code":
    case "kbd":
    case "samp":
    case "tt":
      return { ...inherited, code: true };
    case "sup":
      return { ...inherited, superscript: true };
    case "sub":
      return { ...inherited, subscript: true };
    case "a": {
      const href = safeExternalHref(attribute(element, "href"));
      return href ? { ...inherited, href } : inherited;
    }
    default:
      return inherited;
  }
}

class HtmlConverter {
  private inlines: DocInline[] = [];
  private readonly context: HtmlContext;

  constructor(context: HtmlContext) {
    this.context = context;
  }

  private flush(options?: Parameters<DocBuilder["paragraph"]>[1]) {
    if (this.inlines.some((inline) => inline.text.trim() !== "")) {
      this.context.builder.paragraph(collapseWhitespace(this.inlines), options);
    }
    this.inlines = [];
  }

  private image(element: XmlElement) {
    const source = attribute(element, "src") ?? attribute(element, "href");
    if (!source || /^[a-z]+:/i.test(source)) return;
    const path = resolveZipPath(this.context.basePath, decodeURIComponent(source.split("#")[0]!));
    const mimeType = displayableImageMimeType(path);
    if (!mimeType) return;
    try {
      const data = readZipFile(this.context.archive, path, 16 * 1024 * 1024);
      if (!data) return;
      const alt = attribute(element, "alt");
      this.flush();
      this.context.builder.push({
        type: "image",
        image: { mimeType, data, ...(alt ? { alt } : {}) },
      });
    } catch {
      // A missing or damaged picture is skipped, not fatal.
    }
  }

  private table(element: XmlElement) {
    this.flush();
    const rows: DocTableCell[][] = [];
    const visit = (container: XmlElement) => {
      for (const child of childElements(container)) {
        const name = localName(child.name).toLowerCase();
        if (name === "thead" || name === "tbody" || name === "tfoot") visit(child);
        else if (name === "tr") {
          const cells: DocTableCell[] = [];
          for (const cell of childElements(child)) {
            const cellName = localName(cell.name).toLowerCase();
            if (cellName !== "td" && cellName !== "th") continue;
            const builder = new DocBuilder();
            new HtmlConverter({ ...this.context, builder }).convertChildren(cell, {});
            const span = Number(attribute(cell, "colspan") ?? 1);
            cells.push({
              blocks: builder.blocks,
              ...(span > 1 ? { colSpan: span } : {}),
              ...(cellName === "th" ? { header: true as const } : {}),
            });
          }
          rows.push(cells);
        }
      }
    };
    visit(element);
    if (rows.length > 0) this.context.builder.push({ type: "table", rows });
  }

  private list(element: XmlElement, ordered: boolean, depth: number) {
    this.flush();
    for (const item of childElements(element)) {
      const name = localName(item.name).toLowerCase();
      if (name !== "li") {
        if (name === "ul" || name === "ol") this.list(item, name === "ol", depth + 1);
        continue;
      }
      for (const child of item.children) {
        if (typeof child !== "string") {
          const childName = localName(child.name).toLowerCase();
          if (childName === "ul" || childName === "ol") {
            this.flush({ list: { ordered, depth } });
            this.list(child, childName === "ol", depth + 1);
            continue;
          }
          if (childName === "p" || childName === "div") {
            this.convertChildren(child, {});
            continue;
          }
        }
        this.convertNode(child, {});
      }
      this.flush({ list: { ordered, depth } });
    }
  }

  convertNode(node: XmlElement | string, format: InlineFormat): void {
    if (this.context.builder.full) {
      this.context.builder.truncated = true;
      return;
    }
    if (typeof node === "string") {
      this.inlines.push({ text: node, ...format });
      return;
    }
    const name = localName(node.name).toLowerCase();
    switch (name) {
      case "script":
      case "style":
      case "head":
      case "title":
      case "template":
      case "noscript":
        return;
      case "br":
        this.inlines.push({ text: "\n", ...format });
        return;
      case "img":
      case "image":
        this.image(node);
        return;
      case "svg": {
        const image = findDescendant(node, "image");
        if (image) this.image(image);
        return;
      }
      case "hr":
        this.flush();
        this.context.builder.push({ type: "rule" });
        return;
      case "h1":
      case "h2":
      case "h3":
      case "h4":
      case "h5":
      case "h6":
        this.flush();
        this.convertChildren(node, format);
        this.flush({ heading: Number(name[1]) });
        return;
      case "pre": {
        this.flush();
        const text = textContent(node).replace(/\n$/, "");
        if (text.trim()) this.context.builder.push({ type: "code", text });
        return;
      }
      case "blockquote":
        this.flush();
        this.convertChildren(node, format);
        this.flush({ quote: true });
        return;
      case "ul":
      case "ol":
        this.list(node, name === "ol", 0);
        return;
      case "table":
        this.table(node);
        return;
      default:
        break;
    }
    if (BLOCK_ELEMENTS.has(name)) {
      this.flush();
      this.convertChildren(node, format);
      this.flush();
      return;
    }
    this.convertChildren(node, inlineFormatFor(name, node, format));
  }

  convertChildren(element: XmlElement, format: InlineFormat): void {
    for (const child of element.children) this.convertNode(child, format);
  }

  finish(): void {
    this.flush();
  }
}

/** HTML whitespace rules, roughly: runs of whitespace become one space; `<br>` newlines stay. */
function collapseWhitespace(inlines: ReadonlyArray<DocInline>): DocInline[] {
  const result: DocInline[] = [];
  let previousEndsWithSpace = true;
  for (const inline of inlines) {
    if (inline.text === "\n") {
      result.push(inline);
      previousEndsWithSpace = true;
      continue;
    }
    let text = inline.text.replace(/[ \t\r\n\f]+/g, " ");
    if (previousEndsWithSpace) text = text.replace(/^ /, "");
    if (text.length === 0) continue;
    previousEndsWithSpace = text.endsWith(" ");
    result.push({ ...inline, text });
  }
  const last = result[result.length - 1];
  if (last && last.text.endsWith(" "))
    result[result.length - 1] = { ...last, text: last.text.trimEnd() };
  return result;
}

/** Convert one (X)HTML document into blocks appended to `builder`. */
export function appendHtmlBlocks(
  html: string,
  context: {
    readonly archive: ZipArchive;
    readonly basePath: string;
    readonly builder: DocBuilder;
  },
): void {
  let root: XmlElement;
  try {
    root = parseXml(html, { html: true });
  } catch {
    return;
  }
  const body = findDescendant(root, "body") ?? root;
  const converter = new HtmlConverter(context);
  converter.convertChildren(body, {});
  converter.finish();
}

export function parseEpub(bytes: Uint8Array): DocModel {
  const archive = readZip(bytes);
  const container = readZipText(archive, "META-INF/container.xml");
  if (!container) throw new Error("This EPUB has no container file.");
  const rootfile = findDescendant(parseXml(container), "rootfile");
  const packagePath = rootfile ? attribute(rootfile, "full-path") : undefined;
  const packageSource = packagePath ? readZipText(archive, packagePath) : null;
  if (!packagePath || !packageSource) throw new Error("This EPUB has no package document.");
  const packageDocument = parseXml(packageSource);

  const manifest = new Map<string, { href: string; mediaType: string }>();
  const manifestElement = firstChild(packageDocument, "manifest");
  for (const item of manifestElement ? childElements(manifestElement, "item") : []) {
    const id = attribute(item, "id");
    const href = attribute(item, "href");
    if (id && href) {
      manifest.set(id, {
        href: resolveZipPath(packagePath, decodeURIComponent(href)),
        mediaType: attribute(item, "media-type") ?? "",
      });
    }
  }

  const builder = new DocBuilder();
  const spine = firstChild(packageDocument, "spine");
  let chapters = 0;
  for (const itemref of spine ? childElements(spine, "itemref") : []) {
    if (builder.full) {
      builder.truncated = true;
      break;
    }
    const item = manifest.get(attribute(itemref, "idref") ?? "");
    if (!item || !/html|xml/.test(item.mediaType)) continue;
    const source = readZipText(archive, item.href);
    if (!source) continue;
    if (chapters > 0) builder.push({ type: "pageBreak" });
    appendHtmlBlocks(source, { archive, basePath: item.href, builder });
    chapters += 1;
  }

  const metadata = firstChild(packageDocument, "metadata");
  const titleElement = metadata ? findDescendant(metadata, "title") : undefined;
  const title = titleElement ? textContent(titleElement).trim() || null : null;
  // Drop a page break left dangling by an empty last chapter.
  const blocks: DocBlock[] = builder.blocks;
  while (blocks.length > 0 && blocks[blocks.length - 1]!.type === "pageBreak") blocks.pop();
  return builder.result(title);
}
