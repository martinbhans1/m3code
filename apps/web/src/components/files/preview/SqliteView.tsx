import { previewErrorMessage } from "@t3tools/shared/filePreview/parse";
import {
  formatSqliteValue,
  SqliteReader,
  type SqliteValue,
} from "@t3tools/shared/filePreview/sqlite";
import { useCallback, useMemo, useState } from "react";

import { PreviewError, PreviewNotice, PreviewTabs } from "./PreviewChrome";
import { VirtualGrid } from "./VirtualGrid";

const PAGE_SIZE = 500;

/**
 * A SQLite database: its tables and views, and each table's rows in a
 * virtualised grid that reads pages of rows from the file as you scroll.
 */
export default function SqliteView({ bytes, resetKey }: { bytes: Uint8Array; resetKey: string }) {
  const opened = useMemo(() => {
    try {
      const reader = new SqliteReader(bytes);
      return { reader, tables: reader.tables(), error: null };
    } catch (cause) {
      return { reader: null, tables: [], error: previewErrorMessage(cause) };
    }
  }, [bytes]);
  const [selected, setSelected] = useState<string | null>(null);

  if (!opened.reader) {
    return <PreviewError message={opened.error ?? "This database could not be read."} />;
  }
  const reader = opened.reader;
  const visibleTables = opened.tables;
  const table =
    visibleTables.find((candidate) => candidate.name === selected) ?? visibleTables[0] ?? null;
  if (!table) return <PreviewNotice>This database has no tables.</PreviewNotice>;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PreviewTabs
        label="Tables"
        items={visibleTables.map((candidate) => ({
          id: candidate.name,
          label: candidate.name,
          detail:
            candidate.kind === "view"
              ? "view"
              : safeRowCount(reader, candidate.name)?.toLocaleString(),
        }))}
        selected={table.name}
        onSelect={setSelected}
      />
      {reader.walMode ? (
        <PreviewNotice tone="warning">
          This database uses write-ahead logging; changes not yet checkpointed into the main file
          are not shown.
        </PreviewNotice>
      ) : null}
      {table.kind === "view" ? (
        <div className="min-h-0 flex-1 overflow-auto p-4">
          <p className="mb-2 text-xs text-muted-foreground">
            A view is a saved query; its rows are computed when it is queried, so there is nothing
            stored to show.
          </p>
          <pre className="font-mono text-xs whitespace-pre-wrap">{table.sql}</pre>
        </div>
      ) : (
        <SqliteTableGrid
          key={`${resetKey}:${table.name}`}
          reader={reader}
          tableName={table.name}
          resetKey={`${resetKey}:${table.name}`}
        />
      )}
    </div>
  );
}

function safeRowCount(reader: SqliteReader, name: string): number | undefined {
  try {
    return reader.rowCount(name);
  } catch {
    return undefined;
  }
}

function SqliteTableGrid({
  reader,
  tableName,
  resetKey,
}: {
  reader: SqliteReader;
  tableName: string;
  resetKey: string;
}) {
  const setup = useMemo(() => {
    try {
      const rowCount = reader.rowCount(tableName);
      const first = reader.readRows(tableName, 0, PAGE_SIZE);
      return { rowCount, columns: first.columns, first: first.rows, error: null };
    } catch (cause) {
      return { rowCount: 0, columns: [], first: [], error: previewErrorMessage(cause) };
    }
  }, [reader, tableName]);
  const [pages, setPages] = useState<
    ReadonlyMap<number, ReadonlyArray<ReadonlyArray<SqliteValue>>>
  >(() => new Map([[0, setup.first]]));
  const [pageError, setPageError] = useState<string | null>(null);

  const ensurePage = useCallback(
    (page: number) => {
      if (pages.has(page) || page * PAGE_SIZE >= setup.rowCount) return;
      try {
        const rows = reader.readRows(tableName, page * PAGE_SIZE, PAGE_SIZE).rows;
        setPages((current) => new Map(current).set(page, rows));
      } catch (cause) {
        setPageError(previewErrorMessage(cause));
      }
    },
    [pages, reader, setup.rowCount, tableName],
  );

  const onVisibleRowsChange = useCallback(
    (lastVisibleRow: number) => {
      const page = Math.floor(lastVisibleRow / PAGE_SIZE);
      ensurePage(page);
      // Fast scrolls can jump past pages; fill the one at the top of view too.
      ensurePage(Math.max(0, page - 1));
    },
    [ensurePage],
  );

  const valueAt = (row: number, column: number): SqliteValue | undefined =>
    pages.get(Math.floor(row / PAGE_SIZE))?.[row % PAGE_SIZE]?.[column];

  if (setup.error) return <PreviewError message={setup.error} />;
  if (setup.rowCount === 0) {
    return (
      <PreviewNotice>
        This table has no rows. Columns: {setup.columns.join(", ") || "none"}.
      </PreviewNotice>
    );
  }
  return (
    <>
      {pageError ? <PreviewNotice tone="warning">{pageError}</PreviewNotice> : null}
      <VirtualGrid
        resetKey={resetKey}
        rowCount={setup.rowCount}
        columnCount={setup.columns.length}
        columnLabel={(column) => setup.columns[column] ?? ""}
        getCell={(row, column) => {
          const value = valueAt(row, column);
          return value === undefined ? "" : formatSqliteValue(value);
        }}
        isMutedCell={(row, column) => {
          const value = valueAt(row, column);
          return value === null || (typeof value === "object" && value !== undefined);
        }}
        defaultColumnWidth={140}
        onVisibleRowsChange={onVisibleRowsChange}
      />
    </>
  );
}
