import { previewErrorMessage } from "@t3tools/shared/filePreview/parse";
import {
  formatSqliteValue,
  SqliteReader,
  type SqliteTable,
  type SqliteValue,
} from "@t3tools/shared/filePreview/sqlite";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { FlatList, Pressable, View } from "react-native";

import { AppText as Text } from "../../../components/AppText";
import { DataGrid } from "./DataGrid";
import { initialColumnWidths } from "./gridLayout";
import { PreviewBanner, PreviewLoading, PreviewNotice } from "./PreviewStates";
import { usePreviewTask } from "./usePreviewTask";

/** Rows read per page while scrolling a table. */
export const SQLITE_PAGE_SIZE = 200;

interface TableSummary {
  readonly table: SqliteTable;
  readonly rowCount: number | null;
}

interface OpenedDatabase {
  readonly reader: SqliteReader;
  readonly tables: ReadonlyArray<TableSummary>;
}

function openDatabase(bytes: Uint8Array): OpenedDatabase {
  const reader = new SqliteReader(bytes);
  const tables = reader.tables().map((table) => {
    let rowCount: number | null = null;
    try {
      rowCount = table.kind === "table" ? reader.rowCount(table.name) : null;
    } catch {
      rowCount = null;
    }
    return { table, rowCount };
  });
  return { reader, tables };
}

interface RowPages {
  readonly columns: ReadonlyArray<string>;
  readonly rows: ReadonlyArray<ReadonlyArray<SqliteValue>>;
  readonly done: boolean;
  readonly error: string | null;
}

/** One table's rows, read a page at a time as the grid nears the end. */
function TableRows(props: {
  readonly reader: SqliteReader;
  readonly summary: TableSummary;
  readonly bottomInset: number;
}) {
  const { reader, summary } = props;
  const [pages, setPages] = useState<RowPages | null>(null);
  const loading = useRef(false);

  const loadMore = useCallback(() => {
    if (loading.current) return;
    loading.current = true;
    // Let the current scroll frame finish before parsing the next page.
    setTimeout(() => {
      setPages((current) => {
        if (current?.done) return current;
        try {
          const offset = current?.rows.length ?? 0;
          const page = reader.readRows(summary.table.name, offset, SQLITE_PAGE_SIZE);
          return {
            columns: page.columns,
            rows: offset === 0 ? page.rows : [...(current?.rows ?? []), ...page.rows],
            done: page.rows.length < SQLITE_PAGE_SIZE,
            error: null,
          };
        } catch (error) {
          return {
            columns: current?.columns ?? summary.table.columns,
            rows: current?.rows ?? [],
            done: true,
            error: previewErrorMessage(error),
          };
        }
      });
      loading.current = false;
    }, 0);
  }, [reader, summary.table]);

  useEffect(() => {
    loadMore();
  }, [loadMore]);

  const rows = pages?.rows;
  const cellText = useCallback(
    (row: number, column: number) => formatSqliteValue(rows?.[row]?.[column] ?? null),
    [rows],
  );
  const isMutedCell = useCallback(
    (row: number, column: number) => {
      const value = rows?.[row]?.[column] ?? null;
      return value === null || typeof value === "object";
    },
    [rows],
  );
  const columns = pages?.columns ?? summary.table.columns;
  const widths = useMemo(() => initialColumnWidths(columns.length, null, 140), [columns.length]);

  if (!pages) return <PreviewLoading label={`Reading ${summary.table.name}...`} />;
  if (pages.rows.length === 0) {
    return pages.error ? (
      <PreviewNotice title="Couldn't read this table" detail={pages.error} />
    ) : (
      <PreviewBanner text="This table has no rows." />
    );
  }
  return (
    <DataGrid
      columnLabels={columns}
      rowCount={pages.rows.length}
      cellText={cellText}
      isMutedCell={isMutedCell}
      initialColumnWidths={widths}
      onEndReached={pages.done ? undefined : loadMore}
      bottomInset={props.bottomInset}
      footer={
        pages.error ? (
          <PreviewBanner text={`Stopped reading: ${pages.error}`} />
        ) : !pages.done ? (
          <PreviewBanner text="Loading more rows..." />
        ) : null
      }
    />
  );
}

/**
 * SQLite databases, read in JavaScript: the tables with their row counts,
 * then any table's rows a page at a time.
 */
export function SqlitePreview(props: { readonly bytes: Uint8Array; readonly bottomInset: number }) {
  const opened = usePreviewTask(() => openDatabase(props.bytes), [props.bytes]);
  const [selected, setSelected] = useState<TableSummary | null>(null);

  if (opened.status === "loading") return <PreviewLoading label="Reading database..." />;
  if (opened.status === "error") {
    return <PreviewNotice title="Couldn't read this database" detail={opened.message} />;
  }

  const { reader, tables } = opened.value;
  const walNote = reader.walMode ? (
    <PreviewBanner text="This database uses a write-ahead log. Recent changes may still be in its -wal file, which is not shown here." />
  ) : null;

  if (selected) {
    return (
      <View className="flex-1">
        <View className="flex-row items-center gap-3 border-b border-border px-4 py-2.5">
          <Pressable accessibilityRole="button" hitSlop={8} onPress={() => setSelected(null)}>
            <Text className="font-t3-medium text-[14px] text-foreground-muted">‹ All tables</Text>
          </Pressable>
          <Text numberOfLines={1} className="flex-1 text-right font-t3-medium text-[13px]">
            {selected.table.name}
          </Text>
        </View>
        {walNote}
        <TableRows
          key={selected.table.name}
          reader={reader}
          summary={selected}
          bottomInset={props.bottomInset}
        />
      </View>
    );
  }

  return (
    <FlatList
      data={tables as TableSummary[]}
      keyExtractor={(summary) => summary.table.name}
      contentContainerStyle={{ paddingBottom: props.bottomInset + 24 }}
      ListHeaderComponent={walNote}
      ListEmptyComponent={<PreviewBanner text="This database has no tables." />}
      renderItem={({ item }) => (
        <Pressable
          accessibilityRole="button"
          onPress={() => setSelected(item)}
          className="flex-row items-center gap-3 border-b border-border px-4 py-3 active:opacity-60"
        >
          <View className="flex-1">
            <Text numberOfLines={1} className="font-t3-medium text-[15px]">
              {item.table.name}
            </Text>
            <Text numberOfLines={1} className="mt-0.5 text-xs text-foreground-muted">
              {item.table.kind === "view" ? "View · " : ""}
              {item.table.columns.length} {item.table.columns.length === 1 ? "column" : "columns"}
            </Text>
          </View>
          <Text className="text-xs tabular-nums text-foreground-muted">
            {item.rowCount === null
              ? ""
              : `${item.rowCount.toLocaleString()} ${item.rowCount === 1 ? "row" : "rows"}`}
          </Text>
        </Pressable>
      )}
    />
  );
}
