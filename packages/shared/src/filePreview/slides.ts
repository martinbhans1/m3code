import {
  DocBuilder,
  type DocBlock,
  type DocImage,
  type DocInline,
  type DocTableCell,
  safeExternalHref,
} from "./documentModel.ts";
import { readRelationshipImage, readRelationships, type PartRelationships } from "./docx.ts";
import {
  attribute,
  childElements,
  findDescendant,
  findDescendants,
  firstChild,
  isElement,
  localName,
  parseXml,
  prefixedAttribute,
  type XmlElement,
} from "./xml.ts";
import { readZip, readZipText, type ZipArchive } from "./zip.ts";

/**
 * Presentations (PowerPoint, OpenDocument) reduce to an outline per slide:
 * title, text boxes as paragraphs and lists, tables, pictures and speaker
 * notes. Pixel-faithful slide rendering would need a layout engine per
 * platform; the outline reads the same on a desktop panel and a phone.
 */

export interface SlideModel {
  readonly number: number;
  readonly title: string | null;
  readonly blocks: ReadonlyArray<DocBlock>;
  readonly notes: string | null;
  readonly hidden: boolean;
}

export interface DeckModel {
  readonly slides: ReadonlyArray<SlideModel>;
  /** Slide aspect ratio (width / height) when the file declares it. */
  readonly aspectRatio: number | null;
}

export const DECK_MAX_SLIDES = 1000;

interface PptxContext {
  readonly archive: ZipArchive;
  readonly relationships: PartRelationships;
}

function textRunFormat(properties: XmlElement | undefined): Omit<DocInline, "text"> {
  if (!properties) return {};
  const on = (name: string) => {
    const value = attribute(properties, name);
    return value === "1" || value === "true";
  };
  const underline = attribute(properties, "u");
  const strike = attribute(properties, "strike");
  const baseline = Number(attribute(properties, "baseline") ?? 0);
  return {
    ...(on("b") ? { bold: true as const } : {}),
    ...(on("i") ? { italic: true as const } : {}),
    ...(underline && underline !== "none" ? { underline: true as const } : {}),
    ...(strike && strike !== "noStrike" ? { strike: true as const } : {}),
    ...(baseline > 0 ? { superscript: true as const } : {}),
    ...(baseline < 0 ? { subscript: true as const } : {}),
  };
}

function drawingParagraphInlines(context: PptxContext, paragraph: XmlElement): DocInline[] {
  const inlines: DocInline[] = [];
  for (const child of paragraph.children) {
    if (!isElement(child)) continue;
    const local = localName(child.name);
    if (local === "r" || local === "fld") {
      const properties = firstChild(child, "rPr");
      const textElement = firstChild(child, "t");
      const text = textElement
        ? textElement.children.filter((node) => typeof node === "string").join("")
        : "";
      const link = properties ? firstChild(properties, "hlinkClick") : undefined;
      const relationship = link
        ? context.relationships.targets.get(prefixedAttribute(link, "id") ?? "")
        : undefined;
      const href = safeExternalHref(relationship?.external ? relationship.target : undefined);
      inlines.push({ text, ...textRunFormat(properties), ...(href ? { href } : {}) });
    } else if (local === "br") {
      inlines.push({ text: "\n" });
    }
  }
  return inlines;
}

/** Paragraphs of a DrawingML text body; bullets come from the paragraph or placeholder kind. */
function textBodyBlocks(
  context: PptxContext,
  body: XmlElement,
  builder: DocBuilder,
  options: { readonly bulleted: boolean; readonly heading?: number },
): string {
  let plain = "";
  for (const paragraph of childElements(body, "p")) {
    const properties = firstChild(paragraph, "pPr");
    const level = Number(properties ? (attribute(properties, "lvl") ?? 0) : 0);
    const inlines = drawingParagraphInlines(context, paragraph);
    const text = inlines.map((inline) => inline.text).join("");
    if (text.trim() === "") continue;
    plain += (plain ? "\n" : "") + text;
    const noBullet = properties ? firstChild(properties, "buNone") !== undefined : false;
    const numbered = properties ? firstChild(properties, "buAutoNum") !== undefined : false;
    const explicitBullet = properties ? firstChild(properties, "buChar") !== undefined : false;
    const bulleted = !noBullet && (numbered || explicitBullet || options.bulleted);
    builder.paragraph(inlines, {
      ...(options.heading ? { heading: options.heading } : {}),
      ...(bulleted && !options.heading ? { list: { ordered: numbered, depth: level } } : {}),
    });
  }
  return plain;
}

function tableBlock(context: PptxContext, table: XmlElement): DocBlock {
  const rows: DocTableCell[][] = [];
  for (const row of childElements(table, "tr")) {
    const cells: DocTableCell[] = [];
    for (const cell of childElements(row, "tc")) {
      if (attribute(cell, "hMerge") === "1" || attribute(cell, "vMerge") === "1") continue;
      const builder = new DocBuilder();
      const body = firstChild(cell, "txBody");
      if (body) textBodyBlocks(context, body, builder, { bulleted: false });
      const span = Number(attribute(cell, "gridSpan") ?? 1);
      cells.push({ blocks: builder.blocks, ...(span > 1 ? { colSpan: span } : {}) });
    }
    rows.push(cells);
  }
  return { type: "table", rows };
}

interface ShapeOutput {
  title: string | null;
}

function convertShapeTree(
  context: PptxContext,
  tree: XmlElement,
  builder: DocBuilder,
  output: ShapeOutput,
  images: DocImage[],
): void {
  for (const shape of tree.children) {
    if (!isElement(shape)) continue;
    switch (localName(shape.name)) {
      case "sp": {
        const placeholder = findDescendant(shape, "ph");
        const placeholderType = placeholder ? (attribute(placeholder, "type") ?? "body") : null;
        const body = firstChild(shape, "txBody");
        if (!body) break;
        if (placeholderType === "title" || placeholderType === "ctrTitle") {
          const titleBuilder = new DocBuilder();
          const text = textBodyBlocks(context, body, titleBuilder, { bulleted: false, heading: 2 });
          if (output.title === null && text.trim()) output.title = text.replace(/\s+/g, " ").trim();
          else for (const block of titleBuilder.blocks) builder.push(block);
          break;
        }
        // Slide numbers, dates and footers repeat on every slide.
        if (placeholderType === "sldNum" || placeholderType === "dt" || placeholderType === "ftr")
          break;
        textBodyBlocks(context, body, builder, {
          bulleted: placeholderType === "body" || placeholderType === "obj",
        });
        break;
      }
      case "grpSp":
        convertShapeTree(context, shape, builder, output, images);
        break;
      case "pic": {
        const blip = findDescendant(shape, "blip");
        const description = findDescendant(shape, "cNvPr");
        const image = readRelationshipImage(
          context.archive,
          context.relationships,
          blip ? attribute(blip, "embed") : undefined,
          description ? (attribute(description, "descr") ?? undefined) : undefined,
        );
        if (image) images.push(image);
        break;
      }
      case "graphicFrame": {
        const table = findDescendant(shape, "tbl");
        if (table) builder.push(tableBlock(context, table));
        break;
      }
      default:
        break;
    }
  }
}

function notesText(archive: ZipArchive, path: string): string | null {
  const source = readZipText(archive, path);
  if (!source) return null;
  const root = parseXml(source);
  const lines: string[] = [];
  for (const shape of findDescendants(root, "sp")) {
    const placeholder = findDescendant(shape, "ph");
    if (!placeholder || attribute(placeholder, "type") !== "body") continue;
    for (const paragraph of findDescendants(shape, "p")) {
      const text = findDescendants(paragraph, "t")
        .map((element) => element.children.filter((node) => typeof node === "string").join(""))
        .join("");
      if (text.trim()) lines.push(text);
    }
  }
  return lines.length > 0 ? lines.join("\n") : null;
}

export function parsePptx(bytes: Uint8Array): DeckModel {
  const archive = readZip(bytes);
  const presentationPath = "ppt/presentation.xml";
  const source = readZipText(archive, presentationPath);
  if (!source) throw new Error("This PowerPoint file has no presentation part.");
  const presentation = parseXml(source);
  const presentationRels = readRelationships(archive, presentationPath);
  const slideSize = firstChild(presentation, "sldSz");
  const width = Number(slideSize ? attribute(slideSize, "cx") : NaN);
  const height = Number(slideSize ? attribute(slideSize, "cy") : NaN);

  const slideIds = firstChild(presentation, "sldIdLst");
  const slides: SlideModel[] = [];
  for (const slideId of slideIds ? childElements(slideIds, "sldId") : []) {
    if (slides.length >= DECK_MAX_SLIDES) break;
    const relationship = presentationRels.targets.get(prefixedAttribute(slideId, "id") ?? "");
    if (!relationship || relationship.external) continue;
    const slideSource = readZipText(archive, relationship.target);
    if (!slideSource) continue;
    const slide = parseXml(slideSource);
    const relationships = readRelationships(archive, relationship.target);
    const context: PptxContext = { archive, relationships };
    const builder = new DocBuilder();
    const output: ShapeOutput = { title: null };
    const images: DocImage[] = [];
    const tree = findDescendant(slide, "spTree");
    if (tree) convertShapeTree(context, tree, builder, output, images);
    for (const image of images) builder.push({ type: "image", image });

    let notes: string | null = null;
    for (const target of relationships.targets.values()) {
      if (!target.external && /notesSlide\d*\.xml$/.test(target.target)) {
        notes = notesText(archive, target.target);
        break;
      }
    }
    slides.push({
      number: slides.length + 1,
      title: output.title,
      blocks: builder.blocks,
      notes,
      hidden: attribute(slide, "show") === "0",
    });
  }
  return {
    slides,
    aspectRatio:
      Number.isFinite(width) && Number.isFinite(height) && height > 0 ? width / height : null,
  };
}
