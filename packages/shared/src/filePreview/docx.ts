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
import {
  attribute,
  childElements,
  findDescendant,
  firstChild,
  isElement,
  localName,
  parseXml,
  prefixedAttribute,
  textContent,
  type XmlElement,
} from "./xml.ts";
import { readZip, readZipFile, readZipText, resolveZipPath, type ZipArchive } from "./zip.ts";

/** Relationship id → target path (or URL, for external links). */
export interface PartRelationships {
  readonly targets: ReadonlyMap<string, { readonly target: string; readonly external: boolean }>;
}

export function readRelationships(archive: ZipArchive, partPath: string): PartRelationships {
  const slash = partPath.lastIndexOf("/");
  const relsPath = `${partPath.slice(0, slash + 1)}_rels/${partPath.slice(slash + 1)}.rels`;
  const targets = new Map<string, { target: string; external: boolean }>();
  const source = readZipText(archive, relsPath);
  if (source) {
    for (const relationship of childElements(parseXml(source), "Relationship")) {
      const id = relationship.attributes.Id;
      const target = relationship.attributes.Target;
      if (!id || !target) continue;
      const external = relationship.attributes.TargetMode === "External";
      targets.set(id, {
        target: external ? target : resolveZipPath(partPath, decodeURIComponent(target)),
        external,
      });
    }
  }
  return { targets };
}

export function readRelationshipImage(
  archive: ZipArchive,
  relationships: PartRelationships,
  id: string | undefined,
  alt?: string,
): DocImage | null {
  if (!id) return null;
  const relationship = relationships.targets.get(id);
  if (!relationship || relationship.external) return null;
  const mimeType = displayableImageMimeType(relationship.target);
  if (!mimeType) return null;
  try {
    const data = readZipFile(archive, relationship.target, 16 * 1024 * 1024);
    if (!data) return null;
    return { mimeType, data, ...(alt ? { alt } : {}) };
  } catch {
    return null;
  }
}

interface DocxContext {
  readonly archive: ZipArchive;
  readonly relationships: PartRelationships;
  /** styleId → lowercase style name. */
  readonly styleNames: ReadonlyMap<string, string>;
  /** styleId → outline level (0-based) declared by the style. */
  readonly styleOutline: ReadonlyMap<string, number>;
  /** `${numId}:${ilvl}` → whether that list level is numbered. */
  readonly numberedLevels: ReadonlyMap<string, boolean>;
  readonly builder: DocBuilder;
}

interface RunFormat {
  bold?: true;
  italic?: true;
  underline?: true;
  strike?: true;
  superscript?: true;
  subscript?: true;
  code?: true;
}

function isOn(element: XmlElement | undefined): boolean {
  if (!element) return false;
  const value = attribute(element, "val");
  return value === undefined || !(value === "0" || value === "false" || value === "none");
}

function runFormat(runProperties: XmlElement | undefined): RunFormat {
  if (!runProperties) return {};
  const format: RunFormat = {};
  if (isOn(firstChild(runProperties, "b"))) format.bold = true;
  if (isOn(firstChild(runProperties, "i"))) format.italic = true;
  if (isOn(firstChild(runProperties, "u"))) format.underline = true;
  if (isOn(firstChild(runProperties, "strike")) || isOn(firstChild(runProperties, "dstrike"))) {
    format.strike = true;
  }
  const vertical = firstChild(runProperties, "vertAlign");
  const verticalValue = vertical ? attribute(vertical, "val") : undefined;
  if (verticalValue === "superscript") format.superscript = true;
  if (verticalValue === "subscript") format.subscript = true;
  const fonts = firstChild(runProperties, "rFonts");
  const font = fonts ? (attribute(fonts, "ascii") ?? attribute(fonts, "hAnsi") ?? "") : "";
  if (/consol|courier|mono|menlo/i.test(font)) format.code = true;
  return format;
}

interface ParagraphCollector {
  readonly inlines: DocInline[];
  readonly images: DocImage[];
  pageBreak: boolean;
}

function collectRunContent(
  context: DocxContext,
  run: XmlElement,
  format: RunFormat,
  href: string | undefined,
  collector: ParagraphCollector,
): void {
  const push = (text: string) => {
    collector.inlines.push({ text, ...format, ...(href ? { href } : {}) });
  };
  for (const child of run.children) {
    if (!isElement(child)) continue;
    switch (localName(child.name)) {
      case "t":
        push(textContent(child));
        break;
      case "tab":
        push("\t");
        break;
      case "br":
      case "cr":
        if (attribute(child, "type") === "page") collector.pageBreak = true;
        else push("\n");
        break;
      case "noBreakHyphen":
        push("‑");
        break;
      case "sym": {
        const char = attribute(child, "char");
        if (char) {
          const code = Number.parseInt(char, 16);
          // Symbol-font code points live in the private-use area; map the common bullet.
          push(code >= 0xf000 ? "•" : String.fromCharCode(code));
        }
        break;
      }
      case "drawing": {
        const blip = findDescendant(child, "blip");
        const docPr = findDescendant(child, "docPr");
        const image = readRelationshipImage(
          context.archive,
          context.relationships,
          blip ? attribute(blip, "embed") : undefined,
          docPr ? (attribute(docPr, "descr") ?? attribute(docPr, "title")) : undefined,
        );
        if (image) collector.images.push(image);
        break;
      }
      case "pict":
      case "object": {
        const imageData = findDescendant(child, "imagedata");
        const image = readRelationshipImage(
          context.archive,
          context.relationships,
          imageData ? prefixedAttribute(imageData, "id") : undefined,
        );
        if (image) collector.images.push(image);
        break;
      }
      default:
        break;
    }
  }
}

function collectParagraphContent(
  context: DocxContext,
  container: XmlElement,
  href: string | undefined,
  collector: ParagraphCollector,
): void {
  for (const child of container.children) {
    if (!isElement(child)) continue;
    switch (localName(child.name)) {
      case "r":
        collectRunContent(context, child, runFormat(firstChild(child, "rPr")), href, collector);
        break;
      case "hyperlink": {
        const id = prefixedAttribute(child, "id");
        const relationship = id ? context.relationships.targets.get(id) : undefined;
        const target = safeExternalHref(relationship?.external ? relationship.target : undefined);
        collectParagraphContent(context, child, target ?? href, collector);
        break;
      }
      case "ins":
      case "smartTag":
      case "fldSimple":
      case "customXml":
      case "bdo":
      case "dir":
        collectParagraphContent(context, child, href, collector);
        break;
      case "sdt": {
        const content = firstChild(child, "sdtContent");
        if (content) collectParagraphContent(context, content, href, collector);
        break;
      }
      // Deleted text, comments and bookmarks carry nothing to show.
      default:
        break;
    }
  }
}

function headingLevel(context: DocxContext, properties: XmlElement | undefined): number {
  if (!properties) return 0;
  const outline = firstChild(properties, "outlineLvl");
  const styleId = (() => {
    const style = firstChild(properties, "pStyle");
    return style ? attribute(style, "val") : undefined;
  })();
  if (styleId) {
    const name = context.styleNames.get(styleId) ?? styleId.toLowerCase();
    if (name === "title") return 1;
    const match = /^heading\s*(\d)$/.exec(name);
    if (match) return Number(match[1]);
    const styleLevel = context.styleOutline.get(styleId);
    if (styleLevel !== undefined && styleLevel < 9) return styleLevel + 1;
  }
  if (outline) {
    const level = Number(attribute(outline, "val"));
    if (Number.isFinite(level) && level < 9) return level + 1;
  }
  return 0;
}

function convertParagraph(
  context: DocxContext,
  paragraph: XmlElement,
  into: (block: DocBlock) => void,
) {
  const properties = firstChild(paragraph, "pPr");
  const collector: ParagraphCollector = { inlines: [], images: [], pageBreak: false };
  collectParagraphContent(context, paragraph, undefined, collector);

  const builder = new DocBuilder();
  const justification = properties ? firstChild(properties, "jc") : undefined;
  const align = justification ? attribute(justification, "val") : undefined;
  const styleElement = properties ? firstChild(properties, "pStyle") : undefined;
  const styleName = styleElement
    ? (context.styleNames.get(attribute(styleElement, "val") ?? "") ?? "")
    : "";
  const numbering = properties ? firstChild(properties, "numPr") : undefined;
  let list: { ordered: boolean; depth: number } | undefined;
  if (numbering) {
    const numId = (() => {
      const element = firstChild(numbering, "numId");
      return element ? attribute(element, "val") : undefined;
    })();
    const level = (() => {
      const element = firstChild(numbering, "ilvl");
      return element ? Number(attribute(element, "val") ?? 0) : 0;
    })();
    if (numId && numId !== "0") {
      list = { ordered: context.numberedLevels.get(`${numId}:${level}`) ?? false, depth: level };
    }
  }
  builder.paragraph(collector.inlines, {
    heading: headingLevel(context, properties),
    ...(align === "center" ? { align: "center" as const } : {}),
    ...(align === "right" || align === "end" ? { align: "right" as const } : {}),
    ...(/quote/.test(styleName) ? { quote: true } : {}),
    ...(list ? { list } : {}),
    keepEmpty: false,
  });
  for (const image of collector.images) builder.push({ type: "image", image });
  if (collector.pageBreak) builder.push({ type: "pageBreak" });
  for (const block of builder.blocks) into(block);
}

function convertTable(context: DocxContext, table: XmlElement): DocBlock {
  const rows: DocTableCell[][] = [];
  for (const row of childElements(table, "tr")) {
    const cells: DocTableCell[] = [];
    const header = (() => {
      const properties = firstChild(row, "trPr");
      return properties ? isOn(firstChild(properties, "tblHeader")) : false;
    })();
    for (const cell of childElements(row, "tc")) {
      const properties = firstChild(cell, "tcPr");
      const span = properties ? firstChild(properties, "gridSpan") : undefined;
      const colSpan = span ? Number(attribute(span, "val") ?? 1) : 1;
      const blocks: DocBlock[] = [];
      convertBodyContent(context, cell, (block) => blocks.push(block));
      cells.push({
        blocks,
        ...(colSpan > 1 ? { colSpan } : {}),
        ...(header ? { header: true as const } : {}),
      });
    }
    rows.push(cells);
  }
  return { type: "table", rows };
}

function convertBodyContent(
  context: DocxContext,
  container: XmlElement,
  into: (block: DocBlock) => void,
): void {
  for (const child of container.children) {
    if (!isElement(child)) continue;
    if (context.builder.full) return;
    switch (localName(child.name)) {
      case "p":
        convertParagraph(context, child, into);
        break;
      case "tbl":
        into(convertTable(context, child));
        break;
      case "sdt": {
        const content = firstChild(child, "sdtContent");
        if (content) convertBodyContent(context, content, into);
        break;
      }
      case "customXml":
      case "ins":
        convertBodyContent(context, child, into);
        break;
      default:
        break;
    }
  }
}

function readStyles(archive: ZipArchive) {
  const styleNames = new Map<string, string>();
  const styleOutline = new Map<string, number>();
  const source = readZipText(archive, "word/styles.xml");
  if (source) {
    for (const style of childElements(parseXml(source), "style")) {
      const id = attribute(style, "styleId");
      if (!id) continue;
      const name = firstChild(style, "name");
      if (name) styleNames.set(id, (attribute(name, "val") ?? "").toLowerCase());
      const properties = firstChild(style, "pPr");
      const outline = properties ? firstChild(properties, "outlineLvl") : undefined;
      if (outline) styleOutline.set(id, Number(attribute(outline, "val")));
    }
  }
  return { styleNames, styleOutline };
}

function readNumbering(archive: ZipArchive): Map<string, boolean> {
  const numbered = new Map<string, boolean>();
  const source = readZipText(archive, "word/numbering.xml");
  if (!source) return numbered;
  const root = parseXml(source);
  const abstractLevels = new Map<string, Map<number, boolean>>();
  for (const abstract of childElements(root, "abstractNum")) {
    const id = attribute(abstract, "abstractNumId");
    if (!id) continue;
    const levels = new Map<number, boolean>();
    for (const level of childElements(abstract, "lvl")) {
      const format = firstChild(level, "numFmt");
      const value = format ? attribute(format, "val") : "decimal";
      levels.set(Number(attribute(level, "ilvl") ?? 0), value !== "bullet" && value !== "none");
    }
    abstractLevels.set(id, levels);
  }
  for (const num of childElements(root, "num")) {
    const numId = attribute(num, "numId");
    const abstractRef = firstChild(num, "abstractNumId");
    const levels = abstractRef
      ? abstractLevels.get(attribute(abstractRef, "val") ?? "")
      : undefined;
    if (!numId || !levels) continue;
    for (const [level, ordered] of levels) numbered.set(`${numId}:${level}`, ordered);
  }
  return numbered;
}

/** Find the main document part through the package relationships (it is not always word/document.xml). */
function mainDocumentPath(archive: ZipArchive): string {
  const rootRels = readZipText(archive, "_rels/.rels");
  if (rootRels) {
    for (const relationship of childElements(parseXml(rootRels), "Relationship")) {
      if ((relationship.attributes.Type ?? "").endsWith("/officeDocument")) {
        const target = relationship.attributes.Target ?? "";
        return target.replace(/^\//, "");
      }
    }
  }
  return "word/document.xml";
}

export function parseDocx(bytes: Uint8Array): DocModel {
  const archive = readZip(bytes);
  const documentPath = mainDocumentPath(archive);
  const source = readZipText(archive, documentPath);
  if (!source) throw new Error("This Word document has no main document part.");
  const root = parseXml(source);
  const body = findDescendant(root, "body");
  const builder = new DocBuilder();
  const { styleNames, styleOutline } = readStyles(archive);
  const context: DocxContext = {
    archive,
    relationships: readRelationships(archive, documentPath),
    styleNames,
    styleOutline,
    numberedLevels: readNumbering(archive),
    builder,
  };
  if (body) convertBodyContent(context, body, (block) => builder.push(block));

  let title: string | null = null;
  const core = readZipText(archive, "docProps/core.xml");
  if (core) {
    const titleElement = findDescendant(parseXml(core), "title");
    title = titleElement ? textContent(titleElement).trim() || null : null;
  }
  return builder.result(title);
}
