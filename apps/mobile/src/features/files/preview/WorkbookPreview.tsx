import { columnLetters, type WorkbookModel } from "@t3tools/shared/filePreview/spreadsheet";
import { useCallback, useMemo, useState } from "react";
import { Pressable, ScrollView, View } from "react-native";

import { AppText as Text } from "../../../components/AppText";
import { cn } from "../../../lib/cn";
import { DataGrid } from "./DataGrid";
import { initialColumnWidths } from "./gridLayout";
import { PreviewBanner } from "./PreviewStates";

/** Excel, OpenDocument spreadsheets and CSV/TSV: a sheet picker over the grid. */
export function WorkbookPreview(props: {
  readonly workbook: WorkbookModel;
  readonly bottomInset: number;
}) {
  const { sheets } = props.workbook;
  const [sheetIndex, setSheetIndex] = useState(0);
  const sheet = sheets[Math.min(sheetIndex, sheets.length - 1)];

  const columnLabels = useMemo(
    () => Array.from({ length: sheet?.columnCount ?? 0 }, (_, index) => columnLetters(index)),
    [sheet],
  );
  const widths = useMemo(
    () => initialColumnWidths(sheet?.columnCount ?? 0, sheet?.columnWidths),
    [sheet],
  );
  const cellText = useCallback(
    (row: number, column: number) => sheet?.rows[row]?.[column] ?? "",
    [sheet],
  );

  if (!sheet) return <PreviewBanner text="This workbook has no sheets." />;

  return (
    <View className="flex-1">
      {sheets.length > 1 ? (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          className="grow-0"
          contentContainerStyle={{ paddingHorizontal: 12, paddingVertical: 8, gap: 6 }}
        >
          {sheets.map((candidate, index) => (
            <Pressable
              key={`${index}:${candidate.name}`}
              accessibilityRole="tab"
              accessibilityState={{ selected: index === sheetIndex }}
              onPress={() => setSheetIndex(index)}
              className={cn(
                "rounded-full border px-3 py-1.5",
                index === sheetIndex ? "border-primary bg-primary" : "border-border bg-card",
              )}
            >
              <Text
                className={cn(
                  "font-t3-medium text-[13px]",
                  index === sheetIndex ? "text-primary-foreground" : "text-foreground",
                )}
              >
                {candidate.name || `Sheet ${index + 1}`}
              </Text>
            </Pressable>
          ))}
        </ScrollView>
      ) : null}
      {sheet.truncated ? <PreviewBanner text="Large sheet: showing the first part only." /> : null}
      {sheet.rows.length === 0 || sheet.columnCount === 0 ? (
        <PreviewBanner text="This sheet is empty." />
      ) : (
        <DataGrid
          // A new sheet starts with its own column widths and row heights.
          key={sheetIndex}
          columnLabels={columnLabels}
          rowCount={sheet.rows.length}
          cellText={cellText}
          initialColumnWidths={widths}
          bottomInset={props.bottomInset}
        />
      )}
    </View>
  );
}
