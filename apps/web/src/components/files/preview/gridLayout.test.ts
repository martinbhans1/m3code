import { describe, expect, it } from "vite-plus/test";

import {
  buildOffsets,
  clampColumnWidth,
  clampRowHeight,
  fitColumnWidth,
  GRID_MAX_COLUMN_WIDTH,
  GRID_MIN_COLUMN_WIDTH,
  GRID_MIN_ROW_HEIGHT,
  indexAtOffset,
  visibleRange,
} from "./gridLayout";
import { joinWorkspacePath } from "./workspacePath";

describe("preview grid geometry", () => {
  it("clamps resized columns and rows to usable sizes", () => {
    expect(clampColumnWidth(4)).toBe(GRID_MIN_COLUMN_WIDTH);
    expect(clampColumnWidth(99_999)).toBe(GRID_MAX_COLUMN_WIDTH);
    expect(clampColumnWidth(120.6)).toBe(121);
    expect(clampRowHeight(0)).toBe(GRID_MIN_ROW_HEIGHT);
  });

  it("lays out offsets with a resized column taking its new width", () => {
    const offsets = buildOffsets(4, () => 100, new Map([[1, 250]]));
    expect(Array.from(offsets)).toEqual([0, 100, 350, 450, 550]);
  });

  it("finds the item under a scroll position, clamped to the ends", () => {
    const offsets = buildOffsets(4, () => 100, new Map([[1, 250]]));
    expect(indexAtOffset(offsets, 0)).toBe(0);
    expect(indexAtOffset(offsets, 99)).toBe(0);
    expect(indexAtOffset(offsets, 100)).toBe(1);
    expect(indexAtOffset(offsets, 349)).toBe(1);
    expect(indexAtOffset(offsets, 400)).toBe(2);
    expect(indexAtOffset(offsets, 10_000)).toBe(3);
    expect(indexAtOffset(offsets, -50)).toBe(0);
  });

  it("returns only the rows in view plus overscan, even for a million rows", () => {
    const offsets = buildOffsets(1_000_000, () => 24, new Map());
    expect(visibleRange(offsets, 24 * 500_000, 240, 2)).toEqual({ start: 499_998, end: 500_012 });
    expect(
      visibleRange(
        buildOffsets(0, () => 24, new Map()),
        0,
        240,
        2,
      ),
    ).toEqual({
      start: 0,
      end: -1,
    });
  });

  it("fits a column to its widest first line, within the resize limits", () => {
    const measure = (text: string) => text.length * 7;
    expect(fitColumnWidth(["a", "abcdef", "abc\nlonger second line"], measure)).toBe(6 * 7 + 16);
    expect(fitColumnWidth([], measure)).toBe(GRID_MIN_COLUMN_WIDTH);
    expect(fitColumnWidth(["x".repeat(5000)], measure)).toBe(GRID_MAX_COLUMN_WIDTH);
  });
});

describe("joinWorkspacePath", () => {
  it("joins in the separator style of the workspace root", () => {
    expect(joinWorkspacePath("/home/me/app/", "docs/report.html")).toBe(
      "/home/me/app/docs/report.html",
    );
    expect(joinWorkspacePath("C:\\work\\app", "docs/report.html")).toBe(
      "C:\\work\\app\\docs\\report.html",
    );
    expect(joinWorkspacePath("C:/work/app", "/index.html")).toBe("C:/work/app/index.html");
  });
});
