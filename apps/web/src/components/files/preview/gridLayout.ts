/**
 * Geometry for the virtualised preview grid: per-row and per-column sizes
 * with user overrides, prefix-sum offsets, and the visible index range for a
 * scroll position. Pure, so it is unit-tested without a DOM.
 */

export const GRID_MIN_COLUMN_WIDTH = 32;
export const GRID_MAX_COLUMN_WIDTH = 1600;
export const GRID_MIN_ROW_HEIGHT = 18;
export const GRID_MAX_ROW_HEIGHT = 800;

export function clampColumnWidth(width: number): number {
  return Math.round(Math.min(GRID_MAX_COLUMN_WIDTH, Math.max(GRID_MIN_COLUMN_WIDTH, width)));
}

export function clampRowHeight(height: number): number {
  return Math.round(Math.min(GRID_MAX_ROW_HEIGHT, Math.max(GRID_MIN_ROW_HEIGHT, height)));
}

/**
 * `offsets[i]` is where item `i` starts; `offsets[count]` is the total size.
 * Overrides win over `base(i)`.
 */
export function buildOffsets(
  count: number,
  base: (index: number) => number,
  overrides: ReadonlyMap<number, number>,
): Float64Array {
  const offsets = new Float64Array(count + 1);
  let position = 0;
  for (let index = 0; index < count; index += 1) {
    offsets[index] = position;
    position += overrides.get(index) ?? base(index);
  }
  offsets[count] = position;
  return offsets;
}

/** Index of the item containing `position` (clamped to the valid range). */
export function indexAtOffset(offsets: Float64Array, position: number): number {
  const count = offsets.length - 1;
  if (count <= 0) return 0;
  let low = 0;
  let high = count - 1;
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if (offsets[middle]! <= position) low = middle;
    else high = middle - 1;
  }
  return low;
}

/** First and last (inclusive) indexes visible in a viewport, with overscan on each side. */
export function visibleRange(
  offsets: Float64Array,
  scroll: number,
  viewport: number,
  overscan: number,
): { readonly start: number; readonly end: number } {
  const count = offsets.length - 1;
  if (count <= 0) return { start: 0, end: -1 };
  const start = Math.max(0, indexAtOffset(offsets, scroll) - overscan);
  const end = Math.min(count - 1, indexAtOffset(offsets, scroll + viewport) + overscan);
  return { start, end };
}

/**
 * Width that fits a column's longest sample, given a text measurer. Samples
 * only the first lines of multi-line values; capped like a manual resize.
 */
export function fitColumnWidth(
  samples: Iterable<string>,
  measure: (text: string) => number,
  padding = 16,
): number {
  let widest = 0;
  for (const sample of samples) {
    const line = sample.split("\n", 1)[0] ?? "";
    if (line.length === 0) continue;
    widest = Math.max(widest, measure(line.length > 300 ? line.slice(0, 300) : line));
  }
  return clampColumnWidth(widest + padding);
}
