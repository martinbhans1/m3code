import { describe, expect, it } from "vite-plus/test";

import { layoutTableImage, type TableImageMetrics } from "./tableImageLayout";

// Whole numbers keep the arithmetic readable.
const METRICS: TableImageMetrics = {
  fontSize: 10,
  charWidth: 10,
  lineHeight: 20,
  cellPaddingX: 5,
  cellPaddingY: 4,
  margin: 8,
  maxColumnChars: 6,
};

describe("layoutTableImage", () => {
  it("sizes columns by their widest cell, counting wide characters twice", () => {
    const layout = layoutTableImage(
      {
        rows: [
          ["ID", "City"],
          ["1", "東京"],
        ],
      },
      METRICS,
    );
    // "ID" is 2 columns; "東京" and "City" are both 4.
    expect(layout.columns).toEqual([
      { x: 8, width: 2 * 10 + 10 },
      { x: 8 + 30, width: 4 * 10 + 10 },
    ]);
    expect(layout.width).toBe(8 + 30 + 50 + 8);
    expect(layout.rows.map((row) => row.header)).toEqual([true, false]);
    expect(layout.height).toBe(8 + 2 * (20 + 8) + 8);
  });

  it("wraps long cells within the widest allowed column and grows the row", () => {
    const layout = layoutTableImage({ rows: [["Notes"], ["alpha beta gamma"]] }, METRICS);
    expect(layout.columns[0]!.width).toBe(6 * 10 + 10);
    const body = layout.rows[1]!;
    expect(body.lines.map((line) => line.text)).toEqual(["alpha", "beta", "gamma"]);
    expect(body.height).toBe(3 * 20 + 8);
    // Each wrapped line sits one line height below the last.
    expect(body.lines[1]!.y - body.lines[0]!.y).toBe(20);
  });

  it("places right- and center-aligned text against the column's inner edges", () => {
    const layout = layoutTableImage(
      {
        rows: [
          ["Amount", "Mid"],
          ["5", "x"],
        ],
        aligns: ["right", "center"],
      },
      METRICS,
    );
    const [amount, mid] = layout.columns;
    const [five, x] = layout.rows[1]!.lines;
    // Right: the text ends at the inner right edge.
    expect(five!.x + 10).toBe(amount!.x + amount!.width - 5);
    // Center: equal space on both sides inside the padding.
    expect(x!.x - (mid!.x + 5)).toBe(mid!.x + mid!.width - 5 - (x!.x + 10));
  });

  it("leaves blank cells out of the drawn lines", () => {
    const layout = layoutTableImage(
      {
        rows: [
          ["A", "B"],
          ["", "y"],
        ],
      },
      METRICS,
    );
    expect(layout.rows[1]!.lines.map((line) => line.text)).toEqual(["y"]);
  });
});
