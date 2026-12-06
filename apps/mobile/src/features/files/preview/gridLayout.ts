/**
 * Size math for the spreadsheet-style grid: resizable columns and rows,
 * offsets for virtualisation, and which columns are on screen. Pure so it can
 * be tested without a device and stays cheap for 100k+ rows.
 */

export const DEFAULT_COLUMN_WIDTH = 112;
export const MIN_COLUMN_WIDTH = 36;
export const MAX_COLUMN_WIDTH = 640;
export const DEFAULT_ROW_HEIGHT = 30;
export const MIN_ROW_HEIGHT = 22;
export const MAX_ROW_HEIGHT = 360;

export function clampSize(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, Math.round(value)));
}

/** The new size of a column or row after dragging its edge by `delta` points. */
export function resizedLength(start: number, delta: number, min: number, max: number): number {
  return clampSize(start + delta, min, max);
}

/**
 * Starting column widths: the file's own widths where it gives them (clamped
 * so a 2 px or 3000 px column stays usable on a phone), else the default.
 */
export function initialColumnWidths(
  columnCount: number,
  fileWidths: ReadonlyArray<number | null> | null | undefined,
  fallback: number = DEFAULT_COLUMN_WIDTH,
): number[] {
  const widths: number[] = [];
  for (let index = 0; index < columnCount; index += 1) {
    const fromFile = fileWidths?.[index];
    widths.push(
      typeof fromFile === "number" && fromFile > 0
        ? clampSize(fromFile, MIN_COLUMN_WIDTH, MAX_COLUMN_WIDTH)
        : fallback,
    );
  }
  return widths;
}

/** Running start positions: `offsets[i]` is where item `i` begins; the last entry is the total. */
export function prefixOffsets(sizes: ArrayLike<number>): Float64Array {
  const offsets = new Float64Array(sizes.length + 1);
  for (let index = 0; index < sizes.length; index += 1) {
    offsets[index + 1] = offsets[index]! + sizes[index]!;
  }
  return offsets;
}

/**
 * Row offsets where most rows share one height and only resized rows differ.
 * Kept as a sparse map so 100k rows cost one typed array, not 100k objects.
 */
export function rowOffsets(
  rowCount: number,
  defaultHeight: number,
  overrides: ReadonlyMap<number, number>,
): Float64Array {
  const offsets = new Float64Array(rowCount + 1);
  for (let index = 0; index < rowCount; index += 1) {
    offsets[index + 1] = offsets[index]! + (overrides.get(index) ?? defaultHeight);
  }
  return offsets;
}

/** Index of the item containing `position` (binary search over prefix offsets). */
export function indexAtOffset(offsets: Float64Array, position: number): number {
  const count = offsets.length - 1;
  if (count <= 0) return 0;
  if (position <= 0) return 0;
  let low = 0;
  let high = count - 1;
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if (offsets[middle]! <= position) low = middle;
    else high = middle - 1;
  }
  return low;
}

export interface IndexRange {
  readonly first: number;
  readonly last: number;
}

/**
 * Columns to render for a horizontal scroll position: the ones on screen plus
 * `overscan` either side, so a quick swipe does not show blank cells.
 */
export function visibleRange(
  offsets: Float64Array,
  scrollStart: number,
  viewportLength: number,
  overscan: number,
): IndexRange {
  const count = offsets.length - 1;
  if (count <= 0) return { first: 0, last: -1 };
  const first = indexAtOffset(offsets, scrollStart);
  const last = indexAtOffset(offsets, scrollStart + Math.max(0, viewportLength));
  return {
    first: Math.max(0, first - overscan),
    last: Math.min(count - 1, last + overscan),
  };
}

export function sameRange(a: IndexRange, b: IndexRange): boolean {
  return a.first === b.first && a.last === b.last;
}

/** How many text lines fit in a row of a given height. */
export function linesForRowHeight(height: number, lineHeight: number): number {
  return Math.max(1, Math.floor((height - 8) / lineHeight));
}

/** Width of the row-number gutter for a given number of rows. */
export function gutterWidth(rowCount: number): number {
  return Math.max(36, String(Math.max(1, rowCount)).length * 8 + 18);
}
