import { DocBuilder, type DocInline, type DocModel, type DocTableCell } from "./documentModel.ts";

/**
 * Rich Text Format → the shared document model. Handles character formatting,
 * paragraphs, tables, headings by outline level, Unicode and code-page escapes
 * and embedded PNG/JPEG pictures; skips font tables, stylesheets and other
 * destinations that carry no visible text.
 */

const CP1252_HIGH: Record<number, number> = {
  0x80: 0x20ac,
  0x82: 0x201a,
  0x83: 0x0192,
  0x84: 0x201e,
  0x85: 0x2026,
  0x86: 0x2020,
  0x87: 0x2021,
  0x88: 0x02c6,
  0x89: 0x2030,
  0x8a: 0x0160,
  0x8b: 0x2039,
  0x8c: 0x0152,
  0x8e: 0x017d,
  0x91: 0x2018,
  0x92: 0x2019,
  0x93: 0x201c,
  0x94: 0x201d,
  0x95: 0x2022,
  0x96: 0x2013,
  0x97: 0x2014,
  0x98: 0x02dc,
  0x99: 0x2122,
  0x9a: 0x0161,
  0x9b: 0x203a,
  0x9c: 0x0153,
  0x9e: 0x017e,
  0x9f: 0x0178,
};

const SKIPPED_DESTINATIONS = new Set([
  "fonttbl",
  "colortbl",
  "stylesheet",
  "info",
  "header",
  "footer",
  "headerl",
  "headerr",
  "headerf",
  "footerl",
  "footerr",
  "footerf",
  "footnote",
  "annotation",
  "listtable",
  "listoverridetable",
  "revtbl",
  "rsidtbl",
  "generator",
  "xmlnstbl",
  "themedata",
  "colorschememapping",
  "latentstyles",
  "datastore",
  "fldinst",
  "object",
  "nonshppict",
  "pntext",
  "pntxta",
  "pntxtb",
  "bkmkstart",
  "bkmkend",
  "field",
  "shpinst",
  "sp",
  "filetbl",
  "mmathPr",
  "operator",
  "company",
  "author",
  "title",
  "doccomm",
]);

interface CharacterState {
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strike: boolean;
  superscript: boolean;
  subscript: boolean;
  /** Bytes of fallback text to skip after a `\uN` escape. */
  unicodeSkip: number;
  skip: boolean;
  picture: { type: string | null; hex: string[] } | null;
}

const initialState = (): CharacterState => ({
  bold: false,
  italic: false,
  underline: false,
  strike: false,
  superscript: false,
  subscript: false,
  unicodeSkip: 1,
  skip: false,
  picture: null,
});

function hexToBytes(hex: string): Uint8Array {
  const clean = hex.replace(/[^0-9a-f]/gi, "");
  const bytes = new Uint8Array(clean.length >> 1);
  for (let index = 0; index < bytes.length; index += 1) {
    bytes[index] = Number.parseInt(clean.slice(index * 2, index * 2 + 2), 16);
  }
  return bytes;
}

function childState(parent: CharacterState): CharacterState {
  return { ...parent, picture: null };
}

export function parseRtf(source: string): DocModel {
  if (!source.trimStart().startsWith("{\\rtf")) throw new Error("This is not an RTF document.");
  const builder = new DocBuilder();
  const stack: CharacterState[] = [];
  let state = initialState();
  let inlines: DocInline[] = [];
  let pendingSkip = 0;
  let outlineLevel = -1;
  let align: "center" | "right" | undefined;
  let inTable = false;
  let cellBlocks: DocTableCell["blocks"][number][] = [];
  let row: DocTableCell[] = [];
  let rows: DocTableCell[][] = [];

  const emitText = (text: string) => {
    if (state.skip || text.length === 0) return;
    if (pendingSkip > 0) {
      const dropped = Math.min(pendingSkip, text.length);
      pendingSkip -= dropped;
      text = text.slice(dropped);
      if (text.length === 0) return;
    }
    inlines.push({
      text,
      ...(state.bold ? { bold: true as const } : {}),
      ...(state.italic ? { italic: true as const } : {}),
      ...(state.underline ? { underline: true as const } : {}),
      ...(state.strike ? { strike: true as const } : {}),
      ...(state.superscript ? { superscript: true as const } : {}),
      ...(state.subscript ? { subscript: true as const } : {}),
    });
  };

  const endParagraph = () => {
    if (inTable) {
      const paragraph = new DocBuilder();
      paragraph.paragraph(inlines);
      cellBlocks.push(...paragraph.blocks);
      inlines = [];
      return;
    }
    if (rows.length > 0 || row.length > 0) flushTable();
    builder.paragraph(inlines, {
      ...(outlineLevel >= 0 ? { heading: outlineLevel + 1 } : {}),
      ...(align ? { align } : {}),
    });
    inlines = [];
  };

  const flushTable = () => {
    if (row.length > 0) rows.push(row);
    if (rows.length > 0) builder.push({ type: "table", rows });
    rows = [];
    row = [];
    inTable = false;
  };

  let index = 0;
  const length = source.length;
  while (index < length) {
    if (builder.full) {
      builder.truncated = true;
      break;
    }
    const character = source[index]!;
    if (character === "{") {
      stack.push(state);
      // A group starts with a copy of its parent's state; the parent's is
      // restored from the stack when the group closes.
      state = childState(state);
      index += 1;
      // `{\*\dest ...}` — an ignorable destination we do not understand.
      if (source.startsWith("\\*", index)) state.skip = true;
      continue;
    }
    if (character === "}") {
      if (state.picture && !stack[stack.length - 1]?.picture) {
        const picture = state.picture;
        if (picture.type) {
          builder.push({
            type: "image",
            image: { mimeType: picture.type, data: hexToBytes(picture.hex.join("")) },
          });
        }
      }
      state = stack.pop() ?? initialState();
      index += 1;
      continue;
    }
    if (character === "\\") {
      const next = source[index + 1];
      if (next === undefined) break;
      if (next === "'") {
        const code = Number.parseInt(source.slice(index + 2, index + 4), 16);
        if (pendingSkip > 0) pendingSkip -= 1;
        else if (Number.isFinite(code)) emitText(String.fromCharCode(CP1252_HIGH[code] ?? code));
        index += 4;
        continue;
      }
      if (!/[a-z]/i.test(next)) {
        // Control symbol.
        index += 2;
        switch (next) {
          case "\\":
          case "{":
          case "}":
            emitText(next);
            break;
          case "~":
            emitText("\u00a0");
            break;
          case "_":
            emitText("‑");
            break;
          case "\n":
          case "\r":
            endParagraph();
            break;
          default:
            break;
        }
        continue;
      }
      const match = /^([a-z]+)(-?\d+)? ?/i.exec(source.slice(index + 1, index + 40));
      if (!match) {
        index += 1;
        continue;
      }
      index += 1 + match[0].length;
      const word = match[1]!;
      const parameter = match[2] === undefined ? null : Number(match[2]);
      const on = parameter === null || parameter !== 0;

      if (state.picture) {
        if (word === "pngblip") state.picture.type = "image/png";
        else if (word === "jpegblip") state.picture.type = "image/jpeg";
        continue;
      }
      if (SKIPPED_DESTINATIONS.has(word)) {
        state.skip = true;
        continue;
      }
      switch (word) {
        case "pict":
          state.picture = { type: null, hex: [] };
          state.skip = true;
          break;
        case "par":
        case "sect":
          endParagraph();
          break;
        case "page":
          endParagraph();
          builder.push({ type: "pageBreak" });
          break;
        case "line":
          emitText("\n");
          break;
        case "tab":
          emitText("\t");
          break;
        case "bullet":
          emitText("•");
          break;
        case "emdash":
          emitText("—");
          break;
        case "endash":
          emitText("–");
          break;
        case "lquote":
          emitText("‘");
          break;
        case "rquote":
          emitText("’");
          break;
        case "ldblquote":
          emitText("“");
          break;
        case "rdblquote":
          emitText("”");
          break;
        case "u": {
          if (parameter !== null) {
            const code = parameter < 0 ? parameter + 65536 : parameter;
            emitText(String.fromCharCode(code));
            pendingSkip = state.unicodeSkip;
          }
          break;
        }
        case "uc":
          state.unicodeSkip = parameter ?? 1;
          break;
        case "b":
          state.bold = on;
          break;
        case "i":
          state.italic = on;
          break;
        case "ul":
          state.underline = on;
          break;
        case "ulnone":
          state.underline = false;
          break;
        case "strike":
          state.strike = on;
          break;
        case "super":
          state.superscript = on;
          break;
        case "sub":
          state.subscript = on;
          break;
        case "nosupersub":
          state.superscript = false;
          state.subscript = false;
          break;
        case "plain":
          state = { ...initialState(), unicodeSkip: state.unicodeSkip, skip: state.skip };
          break;
        case "pard":
          // Paragraph properties reset, "in table" included; each paragraph
          // of a table row restates \intbl.
          inTable = false;
          outlineLevel = -1;
          align = undefined;
          break;
        case "outlinelevel":
          outlineLevel = parameter ?? -1;
          break;
        case "qc":
          align = "center";
          break;
        case "qr":
          align = "right";
          break;
        case "ql":
        case "qj":
          align = undefined;
          break;
        case "intbl":
          inTable = true;
          break;
        case "cell":
          endParagraph();
          row.push({ blocks: cellBlocks });
          cellBlocks = [];
          break;
        case "row":
          rows.push(row);
          row = [];
          break;
        case "trowd":
          inTable = true;
          break;
        default:
          break;
      }
      continue;
    }
    if (character === "\r" || character === "\n") {
      index += 1;
      continue;
    }
    // Plain text run.
    let end = index + 1;
    while (end < length) {
      const next = source[end];
      if (next === "\\" || next === "{" || next === "}" || next === "\r" || next === "\n") break;
      end += 1;
    }
    const text = source.slice(index, end);
    if (state.picture) state.picture.hex.push(text);
    else emitText(text);
    index = end;
  }
  if (inlines.length > 0) endParagraph();
  if (rows.length > 0 || row.length > 0) flushTable();
  return builder.result(null);
}

/** RTF is 7-bit text with escapes; read raw bytes one-to-one so stray 8-bit bytes survive. */
export function parseRtfBytes(bytes: Uint8Array): DocModel {
  const parts: string[] = [];
  for (let offset = 0; offset < bytes.length; offset += 8192) {
    parts.push(String.fromCharCode(...bytes.subarray(offset, offset + 8192)));
  }
  return parseRtf(parts.join(""));
}
