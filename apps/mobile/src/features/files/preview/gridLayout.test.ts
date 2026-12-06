import { describe, expect, it } from "vite-plus/test";

import {
  clampSize,
  DEFAULT_COLUMN_WIDTH,
  gutterWidth,
  indexAtOffset,
  initialColumnWidths,
  linesForRowHeight,
  MAX_COLUMN_WIDTH,
  MIN_COLUMN_WIDTH,
  prefixOffsets,
  resizedLength,
  rowOffsets,
  visibleRange,
} from "./gridLayout";

describe("column and row resizing", () => {
  it("applies the finger's travel to the starting size, within limits", () => {
    expect(resizedLength(100, 35, 36, 640)).toBe(135);
    expect(resizedLength(100, -90, 36, 640)).toBe(36);
    expect(resizedLength(600, 200, 36, 640)).toBe(640);
    expect(resizedLength(100, 10.6, 36, 640)).toBe(111);
  });

  it("never returns a nonsense size", () => {
    expect(clampSize(Number.NaN, 20, 50)).toBe(20);
    expect(clampSize(Number.POSITIVE_INFINITY, 20, 50)).toBe(20);
  });

  it("starts from the file's widths, clamped, and the default elsewhere", () => {
    expect(initialColumnWidths(4, [2, 3000, null, 80])).toEqual([
      MIN_COLUMN_WIDTH,
      MAX_COLUMN_WIDTH,
      DEFAULT_COLUMN_WIDTH,
      80,
    ]);
    expect(initialColumnWidths(2, null)).toEqual([DEFAULT_COLUMN_WIDTH, DEFAULT_COLUMN_WIDTH]);
  });
});

describe("offsets", () => {
  it("accumulates sizes into start positions with the total last", () => {
    expect(Array.from(prefixOffsets([10, 20, 30]))).toEqual([0, 10, 30, 60]);
  });

  it("keeps resized rows sparse", () => {
    const offsets = rowOffsets(4, 30, new Map([[1, 60]]));
    expect(Array.from(offsets)).toEqual([0, 30, 90, 120, 150]);
  });

  it("handles a 100k-row sheet in one typed array", () => {
    const offsets = rowOffsets(100_000, 30, new Map());
    expect(offsets.length).toBe(100_001);
    expect(offsets[100_000]).toBe(3_000_000);
  });

  it("finds the item under a position", () => {
    const offsets = prefixOffsets([10, 20, 30]);
    expect(indexAtOffset(offsets, -5)).toBe(0);
    expect(indexAtOffset(offsets, 0)).toBe(0);
    expect(indexAtOffset(offsets, 9.9)).toBe(0);
    expect(indexAtOffset(offsets, 10)).toBe(1);
    expect(indexAtOffset(offsets, 59)).toBe(2);
    expect(indexAtOffset(offsets, 500)).toBe(2);
  });
});

describe("visibleRange", () => {
  const offsets = prefixOffsets(Array.from({ length: 50 }, () => 100));

  it("covers the viewport plus overscan, inside the column count", () => {
    expect(visibleRange(offsets, 0, 350, 2)).toEqual({ first: 0, last: 5 });
    expect(visibleRange(offsets, 1000, 350, 2)).toEqual({ first: 8, last: 15 });
    expect(visibleRange(offsets, 4900, 350, 2)).toEqual({ first: 47, last: 49 });
  });

  it("is empty for a grid without columns", () => {
    expect(visibleRange(new Float64Array([0]), 0, 300, 2)).toEqual({ first: 0, last: -1 });
  });
});

describe("row text", () => {
  it("shows more lines as a row grows", () => {
    expect(linesForRowHeight(30, 17)).toBe(1);
    expect(linesForRowHeight(60, 17)).toBe(3);
  });

  it("widens the gutter for long row numbers", () => {
    expect(gutterWidth(9)).toBe(36);
    expect(gutterWidth(1_000_000)).toBeGreaterThan(gutterWidth(1000));
  });
});
