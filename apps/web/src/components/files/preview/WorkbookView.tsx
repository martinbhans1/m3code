import { columnLetters, type WorkbookModel } from "@t3tools/shared/filePreview/spreadsheet";
import { useCallback, useState } from "react";

import { PreviewNotice, PreviewTabs } from "./PreviewChrome";
import { VirtualGrid } from "./VirtualGrid";

/** Excel, OpenDocument and CSV/TSV sheets in a resizable, virtualised grid. */
export default function WorkbookView({
  workbook,
  resetKey,
  headerRow = false,
}: {
  workbook: WorkbookModel;
  resetKey: string;
  /** CSV files usually start with column names; show them as the header. */
  headerRow?: boolean;
}) {
  const [selected, setSelected] = useState("0");
  const sheetIndex = Math.min(Number(selected), workbook.sheets.length - 1);
  const sheet = workbook.sheets[sheetIndex];
  const useHeaderRow = headerRow && sheet !== undefined && sheet.rows.length > 1;
  const dataOffset = useHeaderRow ? 1 : 0;

  const getCell = useCallback(
    (row: number, column: number) => sheet?.rows[row + dataOffset]?.[column] ?? "",
    [dataOffset, sheet],
  );
  const columnLabel = useCallback(
    (column: number) =>
      useHeaderRow ? sheet?.rows[0]?.[column] || columnLetters(column) : columnLetters(column),
    [sheet, useHeaderRow],
  );

  if (!sheet) return <PreviewNotice>This workbook has no sheets with cells.</PreviewNotice>;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {workbook.sheets.length > 1 ? (
        <PreviewTabs
          label="Sheets"
          items={workbook.sheets.map((candidate, index) => ({
            id: String(index),
            label: candidate.name,
          }))}
          selected={String(sheetIndex)}
          onSelect={setSelected}
        />
      ) : null}
      {sheet.truncated ? (
        <PreviewNotice tone="warning">
          This sheet is larger than the preview shows; the first{" "}
          {sheet.rows.length.toLocaleString()} rows are here.
        </PreviewNotice>
      ) : null}
      {sheet.columnCount === 0 ? (
        <PreviewNotice>This sheet is empty.</PreviewNotice>
      ) : (
        <VirtualGrid
          resetKey={`${resetKey}:${sheetIndex}`}
          rowCount={sheet.rows.length - dataOffset}
          columnCount={sheet.columnCount}
          getCell={getCell}
          columnLabel={columnLabel}
          initialColumnWidths={sheet.columnWidths}
        />
      )}
    </div>
  );
}
