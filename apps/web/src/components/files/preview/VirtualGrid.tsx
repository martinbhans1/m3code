import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import { cn } from "~/lib/utils";

import {
  buildOffsets,
  clampColumnWidth,
  clampRowHeight,
  fitColumnWidth,
  visibleRange,
} from "./gridLayout";

/**
 * A virtualised table for spreadsheets, CSV files and database rows. Only the
 * cells in view are in the DOM, so a sheet with a million rows scrolls like a
 * small one. Drag a column header's right edge or a row number's bottom edge
 * to resize; double-click the edge to fit (columns) or reset (rows).
 */

export interface VirtualGridProps {
  readonly rowCount: number;
  readonly columnCount: number;
  readonly getCell: (row: number, column: number) => string;
  readonly columnLabel: (column: number) => string;
  /** Row header text; defaults to 1-based row numbers. */
  readonly rowLabel?: (row: number) => string;
  /** Starting widths from the file; null entries use the default. */
  readonly initialColumnWidths?: ReadonlyArray<number | null> | null;
  readonly defaultColumnWidth?: number;
  /** Highlight special values (NULL, blobs) more quietly. */
  readonly isMutedCell?: (row: number, column: number) => boolean;
  /** Called with the last row index in view, to page in more rows. */
  readonly onVisibleRowsChange?: (lastVisibleRow: number) => void;
  /** Changes when the data set changes, to reset scroll and sizes. */
  readonly resetKey: string;
  readonly className?: string;
}

const ROW_HEIGHT = 24;
const HEADER_HEIGHT = 26;
const OVERSCAN_ROWS = 8;
const OVERSCAN_COLUMNS = 3;
const RESIZE_HANDLE = 6;

let measureContext: CanvasRenderingContext2D | null | undefined;
function measureText(text: string): number {
  if (measureContext === undefined) {
    measureContext = document.createElement("canvas").getContext("2d");
    if (measureContext) {
      measureContext.font = `12px ${getComputedStyle(document.body).fontFamily || "sans-serif"}`;
    }
  }
  return measureContext ? measureContext.measureText(text).width : text.length * 7;
}

type DragState =
  | {
      readonly kind: "column";
      readonly index: number;
      readonly startX: number;
      readonly startSize: number;
    }
  | {
      readonly kind: "row";
      readonly index: number;
      readonly startY: number;
      readonly startSize: number;
    };

export function VirtualGrid({
  rowCount,
  columnCount,
  getCell,
  columnLabel,
  rowLabel,
  initialColumnWidths,
  defaultColumnWidth = 120,
  isMutedCell,
  onVisibleRowsChange,
  resetKey,
  className,
}: VirtualGridProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [viewport, setViewport] = useState({ width: 0, height: 0 });
  const [scroll, setScroll] = useState({ left: 0, top: 0 });
  const [columnWidths, setColumnWidths] = useState<ReadonlyMap<number, number>>(() => new Map());
  const [rowHeights, setRowHeights] = useState<ReadonlyMap<number, number>>(() => new Map());
  const dragRef = useRef<DragState | null>(null);

  // A different sheet or table starts at the top with its own sizes.
  const [lastResetKey, setLastResetKey] = useState(resetKey);
  if (lastResetKey !== resetKey) {
    setLastResetKey(resetKey);
    setColumnWidths(new Map());
    setRowHeights(new Map());
    setScroll({ left: 0, top: 0 });
  }
  useLayoutEffect(() => {
    scrollRef.current?.scrollTo({ left: 0, top: 0 });
  }, [resetKey]);

  const rowHeaderWidth = useMemo(() => Math.max(40, String(rowCount).length * 7 + 18), [rowCount]);
  const columnOffsets = useMemo(
    () =>
      buildOffsets(
        columnCount,
        (index) => initialColumnWidths?.[index] ?? defaultColumnWidth,
        columnWidths,
      ),
    [columnCount, columnWidths, defaultColumnWidth, initialColumnWidths],
  );
  const rowOffsets = useMemo(
    () => buildOffsets(rowCount, () => ROW_HEIGHT, rowHeights),
    [rowCount, rowHeights],
  );
  const totalWidth = columnOffsets[columnCount]!;
  const totalHeight = rowOffsets[rowCount]!;

  useEffect(() => {
    const element = scrollRef.current;
    if (!element) return;
    const update = () => setViewport({ width: element.clientWidth, height: element.clientHeight });
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const columns = visibleRange(
    columnOffsets,
    scroll.left,
    Math.max(0, viewport.width - rowHeaderWidth),
    OVERSCAN_COLUMNS,
  );
  const rows = visibleRange(
    rowOffsets,
    scroll.top,
    Math.max(0, viewport.height - HEADER_HEIGHT),
    OVERSCAN_ROWS,
  );

  useEffect(() => {
    if (rowCount > 0 && rows.end >= 0) onVisibleRowsChange?.(rows.end);
  }, [onVisibleRowsChange, rowCount, rows.end]);

  const onPointerMove = useCallback((event: PointerEvent) => {
    const drag = dragRef.current;
    if (!drag) return;
    if (drag.kind === "column") {
      const width = clampColumnWidth(drag.startSize + event.clientX - drag.startX);
      setColumnWidths((current) => new Map(current).set(drag.index, width));
    } else {
      const height = clampRowHeight(drag.startSize + event.clientY - drag.startY);
      setRowHeights((current) => new Map(current).set(drag.index, height));
    }
  }, []);

  const endDrag = useCallback(() => {
    dragRef.current = null;
    document.body.style.removeProperty("cursor");
    window.removeEventListener("pointermove", onPointerMove);
    window.removeEventListener("pointerup", endDrag);
    window.removeEventListener("pointercancel", endDrag);
  }, [onPointerMove]);

  useEffect(() => endDrag, [endDrag]);

  const startDrag = (state: DragState, event: React.PointerEvent) => {
    event.preventDefault();
    event.stopPropagation();
    dragRef.current = state;
    document.body.style.cursor = state.kind === "column" ? "col-resize" : "row-resize";
    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", endDrag);
    window.addEventListener("pointercancel", endDrag);
  };

  const fitColumn = (column: number) => {
    const samples: string[] = [columnLabel(column)];
    const limit = Math.min(rowCount, 500);
    const first = Math.max(0, Math.min(rows.start, rowCount - limit));
    for (let row = first; row < first + limit; row += 1) samples.push(getCell(row, column));
    const width = fitColumnWidth(samples, measureText);
    setColumnWidths((current) => new Map(current).set(column, width));
  };

  const resetRow = (row: number) =>
    setRowHeights((current) => {
      const next = new Map(current);
      next.delete(row);
      return next;
    });

  const cells: React.ReactNode[] = [];
  const columnHeaders: React.ReactNode[] = [];
  const rowHeaders: React.ReactNode[] = [];
  for (let column = columns.start; column <= columns.end; column += 1) {
    const left = columnOffsets[column]!;
    const width = columnOffsets[column + 1]! - left;
    columnHeaders.push(
      <div
        key={column}
        role="columnheader"
        className="absolute top-0 flex h-full items-center justify-center truncate border-r border-b border-border/70 bg-muted px-1 text-[11px] font-medium text-muted-foreground select-none"
        style={{ left, width }}
        title={columnLabel(column)}
      >
        <span className="truncate">{columnLabel(column)}</span>
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label={`Resize column ${columnLabel(column)}`}
          className="absolute top-0 -right-[3px] z-10 h-full cursor-col-resize hover:bg-primary/40"
          style={{ width: RESIZE_HANDLE }}
          onPointerDown={(event) =>
            startDrag(
              { kind: "column", index: column, startX: event.clientX, startSize: width },
              event,
            )
          }
          onDoubleClick={() => fitColumn(column)}
        />
      </div>,
    );
  }
  for (let row = rows.start; row <= rows.end; row += 1) {
    const top = rowOffsets[row]!;
    const height = rowOffsets[row + 1]! - top;
    rowHeaders.push(
      <div
        key={row}
        role="rowheader"
        className="absolute left-0 flex w-full items-start justify-end border-r border-b border-border/70 bg-muted px-1.5 pt-[3px] text-[11px] text-muted-foreground tabular-nums select-none"
        style={{ top, height }}
      >
        {rowLabel ? rowLabel(row) : row + 1}
        <div
          role="separator"
          aria-orientation="horizontal"
          aria-label={`Resize row ${row + 1}`}
          className="absolute -bottom-[3px] left-0 z-10 w-full cursor-row-resize hover:bg-primary/40"
          style={{ height: RESIZE_HANDLE }}
          onPointerDown={(event) =>
            startDrag({ kind: "row", index: row, startY: event.clientY, startSize: height }, event)
          }
          onDoubleClick={() => resetRow(row)}
        />
      </div>,
    );
    for (let column = columns.start; column <= columns.end; column += 1) {
      const left = columnOffsets[column]!;
      const width = columnOffsets[column + 1]! - left;
      const value = getCell(row, column);
      cells.push(
        <div
          key={`${row}:${column}`}
          role="gridcell"
          className={cn(
            "absolute overflow-hidden border-r border-b border-border/50 px-1.5 py-[3px] text-xs leading-[18px] break-words whitespace-pre-wrap",
            isMutedCell?.(row, column) && "text-muted-foreground/60 italic",
          )}
          style={{ left, top, width, height }}
          title={value.length > 40 || value.includes("\n") ? value.slice(0, 2000) : undefined}
        >
          {value}
        </div>,
      );
    }
  }

  return (
    <div
      ref={scrollRef}
      role="grid"
      aria-rowcount={rowCount}
      aria-colcount={columnCount}
      tabIndex={0}
      className={cn("relative min-h-0 flex-1 overflow-auto outline-none", className)}
      onScroll={(event) =>
        setScroll({ left: event.currentTarget.scrollLeft, top: event.currentTarget.scrollTop })
      }
    >
      <div style={{ width: totalWidth + rowHeaderWidth, height: totalHeight + HEADER_HEIGHT }}>
        <div
          className="sticky top-0 z-20 flex"
          style={{ height: HEADER_HEIGHT, width: totalWidth + rowHeaderWidth }}
        >
          <div
            className="sticky left-0 z-30 shrink-0 border-r border-b border-border/70 bg-muted"
            style={{ width: rowHeaderWidth }}
          />
          <div className="relative h-full" style={{ width: totalWidth }}>
            {columnHeaders}
          </div>
        </div>
        <div className="flex" style={{ height: totalHeight }}>
          <div
            className="sticky left-0 z-10 shrink-0"
            style={{ width: rowHeaderWidth, height: totalHeight }}
          >
            {rowHeaders}
          </div>
          <div className="relative" style={{ width: totalWidth, height: totalHeight }}>
            {cells}
          </div>
        </div>
      </div>
    </div>
  );
}
