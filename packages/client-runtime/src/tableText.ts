/**
 * Lays a table out as monospaced text: columns padded with spaces so it lines
 * up once pasted into Slack, Discord or WhatsApp. Web and mobile each read
 * their rendered table into rows of plain cell text and share this layout.
 */

export type TableColumnAlign = "left" | "center" | "right";

export interface TableTextInput {
  /** The first row is the header. Rows may be ragged; missing cells are blank. */
  readonly rows: ReadonlyArray<ReadonlyArray<string>>;
  /** Per-column alignment, usually from the header cells. Missing means left. */
  readonly aligns?: ReadonlyArray<string | null | undefined>;
}

type CodePointRange = readonly [number, number];

function inRanges(value: number, ranges: ReadonlyArray<CodePointRange>): boolean {
  return ranges.some(([start, end]) => value >= start && value <= end);
}

/**
 * Unicode property classes where the engine has them. Built at runtime and
 * guarded: a JavaScript engine without them (some React Native builds) would
 * otherwise fail to load this module at all. The ranges below stand in.
 */
function propertyRegex(source: string): RegExp | null {
  try {
    return new RegExp(source, "u");
  } catch {
    return null;
  }
}

const PICTOGRAPHIC_PROPERTY = propertyRegex("\\p{Extended_Pictographic}");
const EMOJI_PRESENTATION_PROPERTY = propertyRegex("\\p{Emoji_Presentation}");
const MARK_PROPERTY = propertyRegex("\\p{M}");
const REGIONAL_INDICATORS: CodePointRange = [0x1f1e6, 0x1f1ff];
const EMOJI_PRESENTATION = 0xfe0f;
const PICTOGRAPHIC_RANGES: ReadonlyArray<CodePointRange> = [
  [0x2190, 0x21ff],
  [0x2300, 0x23ff],
  [0x25a0, 0x27bf],
  [0x2b00, 0x2bff],
  [0x1f000, 0x1faff],
];
/** Drawn as emoji even without a selector: the symbols assistants put in tables most. */
const EMOJI_PRESENTATION_RANGES: ReadonlyArray<CodePointRange> = [
  [0x231a, 0x231b],
  [0x23e9, 0x23ec],
  [0x23f0, 0x23f0],
  [0x23f3, 0x23f3],
  [0x25fd, 0x25fe],
  [0x2614, 0x2615],
  [0x2648, 0x2653],
  [0x267f, 0x267f],
  [0x2693, 0x2693],
  [0x26a1, 0x26a1],
  [0x26aa, 0x26ab],
  [0x26bd, 0x26be],
  [0x26c4, 0x26c5],
  [0x26ce, 0x26ce],
  [0x26d4, 0x26d4],
  [0x26ea, 0x26ea],
  [0x26f2, 0x26f3],
  [0x26f5, 0x26f5],
  [0x26fa, 0x26fa],
  [0x26fd, 0x26fd],
  [0x2705, 0x2705],
  [0x270a, 0x270b],
  [0x2728, 0x2728],
  [0x274c, 0x274c],
  [0x274e, 0x274e],
  [0x2753, 0x2755],
  [0x2757, 0x2757],
  [0x2795, 0x2797],
  [0x27b0, 0x27b0],
  [0x27bf, 0x27bf],
  [0x2b1b, 0x2b1c],
  [0x2b50, 0x2b50],
  [0x2b55, 0x2b55],
  [0x1f000, 0x1faff],
];

function isPictographic(codePoint: string, value: number): boolean {
  return PICTOGRAPHIC_PROPERTY
    ? PICTOGRAPHIC_PROPERTY.test(codePoint)
    : inRanges(value, PICTOGRAPHIC_RANGES);
}

function hasEmojiPresentation(codePoint: string, value: number): boolean {
  return EMOJI_PRESENTATION_PROPERTY
    ? EMOJI_PRESENTATION_PROPERTY.test(codePoint)
    : inRanges(value, EMOJI_PRESENTATION_RANGES);
}
const MARK_RANGES: ReadonlyArray<CodePointRange> = [
  [0x0300, 0x036f],
  [0x1ab0, 0x1aff],
  [0x1dc0, 0x1dff],
  [0x20d0, 0x20ff],
  [0xfe20, 0xfe2f],
];
/** East Asian wide blocks: Hangul Jamo, CJK, Hangul syllables, compatibility and fullwidth forms. */
const WIDE_RANGES: ReadonlyArray<CodePointRange> = [
  [0x1100, 0x115f],
  [0x2e80, 0xa4cf],
  [0xac00, 0xd7a3],
  [0xf900, 0xfaff],
  [0xfe30, 0xfe4f],
  [0xff00, 0xff60],
  [0xffe0, 0xffe6],
  [0x20000, 0x3fffd],
];
const ZERO_WIDTH_JOINER = 0x200d;
const COMBINING_KEYCAP = 0x20e3;

function isRegionalIndicator(codePoint: string): boolean {
  return inRanges(codePoint.codePointAt(0) ?? 0, [REGIONAL_INDICATORS]);
}

/**
 * CJK, emoji, flags and keycaps take two columns: close enough to East Asian
 * Width. A symbol like (c) or an arrow stays one column unless it is asked to
 * draw as an emoji.
 */
function isWideGrapheme(grapheme: string): boolean {
  const asEmoji = [...grapheme].some(
    (codePoint) => codePoint.codePointAt(0) === EMOJI_PRESENTATION,
  );
  for (const codePoint of grapheme) {
    const value = codePoint.codePointAt(0) ?? 0;
    if (value === COMBINING_KEYCAP) return true;
    if (inRanges(value, WIDE_RANGES) || isRegionalIndicator(codePoint)) return true;
    if (hasEmojiPresentation(codePoint, value)) return true;
    if (asEmoji && isPictographic(codePoint, value)) return true;
  }
  return false;
}

/** Code points that join the grapheme before them and add no width. */
function extendsGrapheme(codePoint: string): boolean {
  const value = codePoint.codePointAt(0) ?? 0;
  return (
    value === ZERO_WIDTH_JOINER ||
    value === 0xfe0e || // text presentation selector
    value === 0xfe0f || // emoji presentation selector
    value === COMBINING_KEYCAP ||
    (value >= 0x1f3fb && value <= 0x1f3ff) || // skin tone modifiers
    (value >= 0xe0020 && value <= 0xe007f) || // tag sequences (subdivision flags)
    (MARK_PROPERTY ? MARK_PROPERTY.test(codePoint) : inRanges(value, MARK_RANGES))
  );
}

let segmenter: Intl.Segmenter | null | undefined;

/** Splits text into user-perceived characters, without Intl.Segmenter where it is missing. */
export function splitGraphemes(text: string): string[] {
  if (segmenter === undefined) {
    segmenter =
      typeof Intl !== "undefined" && typeof Intl.Segmenter === "function"
        ? new Intl.Segmenter(undefined, { granularity: "grapheme" })
        : null;
  }
  if (segmenter) return Array.from(segmenter.segment(text), ({ segment }) => segment);
  return approximateGraphemes(text);
}

/** The fallback for runtimes without Intl.Segmenter: joiners, marks, modifiers and flag pairs. */
export function approximateGraphemes(text: string): string[] {
  const graphemes: string[] = [];
  let joinNext = false;
  for (const codePoint of text) {
    const previous = graphemes.at(-1);
    const pairsFlag =
      previous !== undefined &&
      isRegionalIndicator(codePoint) &&
      [...previous].length === 1 &&
      isRegionalIndicator(previous);
    if (previous !== undefined && (joinNext || extendsGrapheme(codePoint) || pairsFlag)) {
      graphemes[graphemes.length - 1] = previous + codePoint;
    } else {
      graphemes.push(codePoint);
    }
    joinNext = codePoint.codePointAt(0) === ZERO_WIDTH_JOINER;
  }
  return graphemes;
}

/** How many monospace columns `text` occupies. */
export function monospaceWidth(text: string): number {
  let width = 0;
  for (const grapheme of splitGraphemes(text)) width += isWideGrapheme(grapheme) ? 2 : 1;
  return width;
}

export function normalizeTableAlign(value: string | null | undefined): TableColumnAlign {
  return value === "right" || value === "center" ? value : "left";
}

function padToWidth(text: string, width: number, align: TableColumnAlign): string {
  const gap = Math.max(0, width - monospaceWidth(text));
  if (align === "right") return " ".repeat(gap) + text;
  if (align === "center") {
    const left = Math.floor(gap / 2);
    return " ".repeat(left) + text + " ".repeat(gap - left);
  }
  return text + " ".repeat(gap);
}

function normalizeCell(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/** Cells as a rectangular grid of single-line text, plus each column's width. */
export function measureTableColumns(input: TableTextInput): {
  readonly rows: ReadonlyArray<ReadonlyArray<string>>;
  readonly widths: ReadonlyArray<number>;
  readonly aligns: ReadonlyArray<TableColumnAlign>;
} {
  const columns = Math.max(0, ...input.rows.map((row) => row.length));
  const rows = input.rows.map((row) =>
    Array.from({ length: columns }, (_, column) => normalizeCell(row[column] ?? "")),
  );
  const widths = Array.from({ length: columns }, (_, column) =>
    Math.max(1, ...rows.map((row) => monospaceWidth(row[column] ?? ""))),
  );
  const aligns = widths.map((_, column) => normalizeTableAlign(input.aligns?.[column]));
  return { rows, widths, aligns };
}

/** The table as space-aligned lines: header, a dashed rule, then the body. */
export function formatAlignedTable(input: TableTextInput): string {
  const { rows, widths, aligns } = measureTableColumns(input);
  if (rows.length === 0 || widths.length === 0) return "";
  const line = (cells: ReadonlyArray<string>) =>
    widths
      .map((width, column) => padToWidth(cells[column] ?? "", width, aligns[column] ?? "left"))
      .join("  ")
      .trimEnd();
  const [header = [], ...body] = rows;
  return [
    line(header),
    widths.map((width) => "-".repeat(width)).join("  "),
    ...body.map(line),
  ].join("\n");
}

/** A fence longer than any backtick run inside, so the table cannot close it early. */
export function codeFenceFor(text: string): string {
  const longestRun = Math.max(0, ...(text.match(/`{3,}/g) ?? []).map((run) => run.length));
  return "`".repeat(Math.max(3, longestRun + 1));
}

/**
 * The aligned table inside a code block. Slack, Discord and WhatsApp show a
 * fenced block in a monospace font, which is what keeps the columns lined up.
 */
export function formatTableForChat(input: TableTextInput): string {
  const aligned = formatAlignedTable(input);
  if (!aligned) return "";
  const fence = codeFenceFor(aligned);
  return `${fence}\n${aligned}\n${fence}`;
}

/** Breaks text into lines at most `width` columns wide, at spaces where it can. */
export function wrapToWidth(text: string, width: number): string[] {
  const limit = Math.max(1, Math.floor(width));
  const words = normalizeCell(text).split(" ").filter(Boolean);
  const lines: string[] = [];
  let current = "";
  let currentWidth = 0;
  const pushLongWord = (word: string) => {
    for (const grapheme of splitGraphemes(word)) {
      const graphemeWidth = monospaceWidth(grapheme);
      if (currentWidth + graphemeWidth > limit && current) {
        lines.push(current);
        current = "";
        currentWidth = 0;
      }
      current += grapheme;
      currentWidth += graphemeWidth;
    }
  };
  for (const word of words) {
    const wordWidth = monospaceWidth(word);
    const needed = current ? currentWidth + 1 + wordWidth : wordWidth;
    if (needed <= limit) {
      current = current ? `${current} ${word}` : word;
      currentWidth = needed;
      continue;
    }
    if (current) {
      lines.push(current);
      current = "";
      currentWidth = 0;
    }
    if (wordWidth <= limit) {
      current = word;
      currentWidth = wordWidth;
    } else {
      pushLongWord(word);
    }
  }
  if (current || lines.length === 0) lines.push(current);
  return lines;
}
