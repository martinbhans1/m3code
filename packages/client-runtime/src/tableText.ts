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

// CJK, emoji, flags and keycaps take two columns: close enough to East Asian
// Width for the monospace fonts chat apps use.
const EMOJI_OR_FLAG = /\p{Extended_Pictographic}|\p{Regional_Indicator}/u;
/** East Asian wide blocks: Hangul Jamo, CJK, Hangul syllables, compatibility and fullwidth forms. */
const WIDE_RANGES: ReadonlyArray<readonly [number, number]> = [
  [0x1100, 0x115f],
  [0x2e80, 0xa4cf],
  [0xac00, 0xd7a3],
  [0xf900, 0xfaff],
  [0xfe30, 0xfe4f],
  [0xff00, 0xff60],
  [0xffe0, 0xffe6],
  [0x20000, 0x3fffd],
];

function isWideGrapheme(grapheme: string): boolean {
  if (EMOJI_OR_FLAG.test(grapheme)) return true;
  for (const codePoint of grapheme) {
    const value = codePoint.codePointAt(0) ?? 0;
    // A keycap (1️⃣) renders as an emoji.
    if (value === 0x20e3) return true;
    if (WIDE_RANGES.some(([start, end]) => value >= start && value <= end)) return true;
  }
  return false;
}
const COMBINING_MARK = /\p{M}/u;
const ZERO_WIDTH_JOINER = 0x200d;

/** Code points that join the grapheme before them and add no width. */
function extendsGrapheme(codePoint: string): boolean {
  const value = codePoint.codePointAt(0) ?? 0;
  return (
    value === ZERO_WIDTH_JOINER ||
    value === 0xfe0e || // text presentation selector
    value === 0xfe0f || // emoji presentation selector
    value === 0x20e3 || // combining keycap
    (value >= 0x1f3fb && value <= 0x1f3ff) || // skin tone modifiers
    (value >= 0xe0020 && value <= 0xe007f) || // tag sequences (subdivision flags)
    COMBINING_MARK.test(codePoint)
  );
}
const REGIONAL_INDICATOR = /\p{Regional_Indicator}/u;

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
      REGIONAL_INDICATOR.test(codePoint) &&
      [...previous].length === 1 &&
      REGIONAL_INDICATOR.test(previous);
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
