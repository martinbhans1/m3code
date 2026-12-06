import {
  measureTableColumns,
  monospaceWidth,
  type TableColumnAlign,
  type TableTextInput,
  wrapToWidth,
} from "@t3tools/client-runtime";

/**
 * Where everything sits in a table image drawn in a monospace font. A phone
 * has no text measurement outside of layout, so widths come from counting
 * columns (CJK and emoji count two), which a monospace font makes exact.
 */
export interface TableImageMetrics {
  readonly fontSize: number;
  /** Advance of one monospace column, in points. */
  readonly charWidth: number;
  readonly lineHeight: number;
  readonly cellPaddingX: number;
  readonly cellPaddingY: number;
  readonly margin: number;
  /** Wider cells wrap, so one long value cannot stretch the image off the screen. */
  readonly maxColumnChars: number;
}

// Menlo's advance is 0.602 em.
export const DEFAULT_TABLE_IMAGE_METRICS: TableImageMetrics = {
  fontSize: 14,
  charWidth: 14 * 0.602,
  lineHeight: 20,
  cellPaddingX: 12,
  cellPaddingY: 8,
  margin: 16,
  maxColumnChars: 36,
};

export interface TableImageLine {
  readonly text: string;
  readonly x: number;
  /** Text baseline. */
  readonly y: number;
}

export interface TableImageColumn {
  readonly x: number;
  readonly width: number;
}

export interface TableImageRow {
  readonly y: number;
  readonly height: number;
  readonly header: boolean;
  readonly lines: ReadonlyArray<TableImageLine>;
}

export interface TableImageLayout {
  readonly width: number;
  readonly height: number;
  /** The table's outer box, inside the margin. */
  readonly table: {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  };
  readonly columns: ReadonlyArray<TableImageColumn>;
  readonly rows: ReadonlyArray<TableImageRow>;
  readonly metrics: TableImageMetrics;
}

function lineX(
  text: string,
  column: TableImageColumn,
  align: TableColumnAlign,
  metrics: TableImageMetrics,
): number {
  const inner = column.width - metrics.cellPaddingX * 2;
  const used = monospaceWidth(text) * metrics.charWidth;
  const start = column.x + metrics.cellPaddingX;
  if (align === "right") return start + inner - used;
  if (align === "center") return start + (inner - used) / 2;
  return start;
}

export function layoutTableImage(
  input: TableTextInput,
  metrics: TableImageMetrics = DEFAULT_TABLE_IMAGE_METRICS,
): TableImageLayout {
  const measured = measureTableColumns(input);
  const columnChars = measured.widths.map((width) => Math.min(width, metrics.maxColumnChars));
  const columns: TableImageColumn[] = [];
  let x = metrics.margin;
  for (const chars of columnChars) {
    const width = chars * metrics.charWidth + metrics.cellPaddingX * 2;
    columns.push({ x, width });
    x += width;
  }

  // Baseline sits a little below the middle of a line box for a typical font.
  const baselineOffset = metrics.lineHeight / 2 + metrics.fontSize * 0.35;
  const rows: TableImageRow[] = [];
  let y = metrics.margin;
  measured.rows.forEach((cells, rowIndex) => {
    const wrapped = cells.map((cell, column) => wrapToWidth(cell, columnChars[column] ?? 1));
    const lineCount = Math.max(1, ...wrapped.map((lines) => lines.length));
    const height = lineCount * metrics.lineHeight + metrics.cellPaddingY * 2;
    const lines: TableImageLine[] = [];
    wrapped.forEach((cellLines, column) => {
      const box = columns[column];
      if (!box) return;
      cellLines.forEach((text, lineIndex) => {
        if (!text) return;
        lines.push({
          text,
          x: lineX(text, box, measured.aligns[column] ?? "left", metrics),
          y: y + metrics.cellPaddingY + lineIndex * metrics.lineHeight + baselineOffset,
        });
      });
    });
    rows.push({ y, height, header: rowIndex === 0, lines });
    y += height;
  });

  const tableWidth = x - metrics.margin;
  const tableHeight = y - metrics.margin;
  return {
    width: Math.ceil(x + metrics.margin),
    height: Math.ceil(y + metrics.margin),
    table: { x: metrics.margin, y: metrics.margin, width: tableWidth, height: tableHeight },
    columns,
    rows,
    metrics,
  };
}
