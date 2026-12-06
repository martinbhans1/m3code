import { memo, type ReactElement, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Animated,
  type LayoutChangeEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  PanResponder,
  StyleSheet,
  Text,
  View,
  type ViewStyle,
  VirtualizedList,
} from "react-native";

import {
  DEFAULT_ROW_HEIGHT,
  gutterWidth,
  type IndexRange,
  linesForRowHeight,
  MAX_COLUMN_WIDTH,
  MAX_ROW_HEIGHT,
  MIN_COLUMN_WIDTH,
  MIN_ROW_HEIGHT,
  prefixOffsets,
  resizedLength,
  rowOffsets,
  sameRange,
  visibleRange,
} from "./gridLayout";
import { BODY_FONT, MEDIUM_FONT, type PreviewColors, usePreviewColors } from "./previewTheme";

const HEADER_HEIGHT = 30;
const CELL_FONT_SIZE = 13;
const CELL_LINE_HEIGHT = 17;
const COLUMN_OVERSCAN = 3;

export interface DataGridProps {
  /** Header text per column (letters for spreadsheets, names for database tables). */
  readonly columnLabels: ReadonlyArray<string>;
  readonly rowCount: number;
  readonly cellText: (row: number, column: number) => string;
  /** Cells drawn in the muted colour (NULL in a database). */
  readonly isMutedCell?: (row: number, column: number) => boolean;
  readonly initialColumnWidths: ReadonlyArray<number>;
  readonly onEndReached?: () => void;
  readonly footer?: ReactElement | null;
  readonly bottomInset: number;
}

/** Drag target on a column or row edge. One responder per visible header, so it stays cheap. */
function ResizeHandle(props: {
  readonly axis: "x" | "y";
  readonly style: ViewStyle;
  readonly gripColor: string;
  readonly onStart: () => void;
  readonly onMove: (delta: number) => void;
  readonly onEnd: () => void;
}) {
  const handlers = useRef(props);
  handlers.current = props;
  const responder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: () => true,
        onPanResponderTerminationRequest: () => false,
        onShouldBlockNativeResponder: () => true,
        onPanResponderGrant: () => handlers.current.onStart(),
        onPanResponderMove: (_event, gesture) =>
          handlers.current.onMove(props.axis === "x" ? gesture.dx : gesture.dy),
        onPanResponderRelease: () => handlers.current.onEnd(),
        onPanResponderTerminate: () => handlers.current.onEnd(),
      }),
    [props.axis],
  );
  return (
    <View
      {...responder.panHandlers}
      accessibilityLabel={props.axis === "x" ? "Resize column" : "Resize row"}
      style={[props.style, { alignItems: "center", justifyContent: "center" }]}
    >
      <View
        style={
          props.axis === "x"
            ? { width: 2, height: 14, borderRadius: 1, backgroundColor: props.gripColor }
            : { width: 14, height: 2, borderRadius: 1, backgroundColor: props.gripColor }
        }
      />
    </View>
  );
}

interface GridRowProps {
  readonly row: number;
  readonly height: number;
  readonly first: number;
  readonly last: number;
  readonly totalWidth: number;
  readonly gutter: number;
  readonly columnOffsets: Float64Array;
  readonly columnWidths: ReadonlyArray<number>;
  readonly cellText: (row: number, column: number) => string;
  readonly isMutedCell: ((row: number, column: number) => boolean) | undefined;
  readonly selectedColumn: number;
  readonly colors: PreviewColors;
  readonly styles: GridStyles;
  readonly scrollX: Animated.Value;
  readonly onCellPress: (row: number, column: number) => void;
  readonly onRowResizeStart: (row: number) => void;
  readonly onResizeMove: (delta: number) => void;
  readonly onResizeEnd: () => void;
}

const GridRow = memo(function GridRow(props: GridRowProps) {
  const { row, height, styles, colors } = props;
  const lines = linesForRowHeight(height, CELL_LINE_HEIGHT);
  const cells: ReactElement[] = [];
  for (let column = props.first; column <= props.last; column += 1) {
    const muted = props.isMutedCell?.(row, column) ?? false;
    cells.push(
      <Text
        key={column}
        numberOfLines={lines}
        onPress={() => props.onCellPress(row, column)}
        style={[
          styles.cell,
          {
            left: props.gutter + props.columnOffsets[column]!,
            width: props.columnWidths[column]!,
            height,
          },
          muted ? styles.mutedCell : null,
          column === props.selectedColumn ? styles.selectedCell : null,
        ]}
      >
        {props.cellText(row, column)}
      </Text>,
    );
  }
  return (
    <View style={{ height, width: props.totalWidth }}>
      {cells}
      <Animated.View
        style={[
          styles.gutter,
          { width: props.gutter, height, transform: [{ translateX: props.scrollX }] },
        ]}
      >
        <Text style={styles.gutterText}>{row + 1}</Text>
        <ResizeHandle
          axis="y"
          gripColor={colors.border}
          style={{ position: "absolute", left: 0, right: 0, bottom: 0, height: 12 }}
          onStart={() => props.onRowResizeStart(row)}
          onMove={props.onResizeMove}
          onEnd={props.onResizeEnd}
        />
      </Animated.View>
    </View>
  );
});

function createGridStyles(colors: PreviewColors) {
  return StyleSheet.create({
    cell: {
      position: "absolute",
      top: 0,
      paddingHorizontal: 6,
      paddingTop: 6,
      color: colors.foreground,
      fontFamily: BODY_FONT,
      fontSize: CELL_FONT_SIZE,
      lineHeight: CELL_LINE_HEIGHT,
      borderRightWidth: StyleSheet.hairlineWidth,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
    },
    mutedCell: { color: colors.muted, fontStyle: "italic" },
    selectedCell: { backgroundColor: colors.subtle },
    gutter: {
      position: "absolute",
      left: 0,
      top: 0,
      zIndex: 2,
      backgroundColor: colors.cardAlt,
      borderRightWidth: StyleSheet.hairlineWidth,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
      paddingTop: 6,
    },
    gutterText: {
      textAlign: "center",
      color: colors.muted,
      fontFamily: BODY_FONT,
      fontSize: 11,
      lineHeight: CELL_LINE_HEIGHT,
    },
    headerCell: {
      position: "absolute",
      top: 0,
      height: HEADER_HEIGHT,
      justifyContent: "center",
      paddingHorizontal: 6,
      backgroundColor: colors.cardAlt,
      borderRightWidth: StyleSheet.hairlineWidth,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
    },
    headerText: {
      color: colors.muted,
      fontFamily: MEDIUM_FONT,
      fontSize: 12,
      textAlign: "center",
    },
  });
}

type GridStyles = ReturnType<typeof createGridStyles>;

/**
 * A spreadsheet-style grid: rows virtualised by a list, columns windowed to
 * what is on screen, a pinned row-number gutter and header, and drag handles
 * on header edges to resize columns and rows. Cells are single Text views so
 * 100k-row sheets stay smooth.
 */
export function DataGrid(props: DataGridProps) {
  const colors = usePreviewColors();
  const styles = useMemo(() => createGridStyles(colors), [colors]);
  const [columnWidths, setColumnWidths] = useState<ReadonlyArray<number>>(() => [
    ...props.initialColumnWidths,
  ]);
  const [rowHeights, setRowHeights] = useState<ReadonlyMap<number, number>>(() => new Map());
  const [resizing, setResizing] = useState(false);
  const [viewport, setViewport] = useState({ width: 0, height: 0 });
  const [selected, setSelected] = useState<{ row: number; column: number } | null>(null);
  const [columnRange, setColumnRange] = useState<IndexRange>({ first: 0, last: -1 });
  const scrollX = useRef(new Animated.Value(0)).current;
  const scrollXValue = useRef(0);

  const columnOffsets = useMemo(() => prefixOffsets(columnWidths), [columnWidths]);
  const rowOffsetTable = useMemo(
    () => rowOffsets(props.rowCount, DEFAULT_ROW_HEIGHT, rowHeights),
    [props.rowCount, rowHeights],
  );
  const gutter = gutterWidth(props.rowCount);
  const totalWidth = gutter + (columnOffsets[columnOffsets.length - 1] ?? 0);

  const updateColumnRange = useCallback(
    (scrollPosition: number) => {
      const next = visibleRange(
        columnOffsets,
        Math.max(0, scrollPosition - gutter),
        Math.max(viewport.width, 1),
        COLUMN_OVERSCAN,
      );
      setColumnRange((current) => (sameRange(current, next) ? current : next));
    },
    [columnOffsets, gutter, viewport.width],
  );

  useEffect(() => {
    updateColumnRange(scrollXValue.current);
  }, [updateColumnRange]);

  // The native scroll binding is created once; resizing a column must not
  // re-attach it every frame, so the listener reads the latest range logic.
  const updateColumnRangeRef = useRef(updateColumnRange);
  updateColumnRangeRef.current = updateColumnRange;
  const onHorizontalScroll = useMemo(
    () =>
      Animated.event([{ nativeEvent: { contentOffset: { x: scrollX } } }], {
        useNativeDriver: true,
        listener: (event: NativeSyntheticEvent<NativeScrollEvent>) => {
          scrollXValue.current = event.nativeEvent.contentOffset.x;
          updateColumnRangeRef.current(scrollXValue.current);
        },
      }),
    [scrollX],
  );

  // Resizing: remember the size at the start of the drag and apply the
  // finger's total travel, one state update per frame at most.
  const drag = useRef<{ axis: "column" | "row"; index: number; start: number } | null>(null);
  const pendingDelta = useRef<number | null>(null);
  const frame = useRef<number | null>(null);
  const widthsRef = useRef(columnWidths);
  widthsRef.current = columnWidths;
  const heightsRef = useRef(rowHeights);
  heightsRef.current = rowHeights;

  const startColumnResize = useCallback((column: number) => {
    drag.current = { axis: "column", index: column, start: widthsRef.current[column] ?? 100 };
    setResizing(true);
  }, []);
  const startRowResize = useCallback((row: number) => {
    drag.current = {
      axis: "row",
      index: row,
      start: heightsRef.current.get(row) ?? DEFAULT_ROW_HEIGHT,
    };
    setResizing(true);
  }, []);
  const applyDelta = useCallback(() => {
    frame.current = null;
    const active = drag.current;
    const delta = pendingDelta.current;
    if (!active || delta === null) return;
    if (active.axis === "column") {
      const width = resizedLength(active.start, delta, MIN_COLUMN_WIDTH, MAX_COLUMN_WIDTH);
      setColumnWidths((current) => {
        if (current[active.index] === width) return current;
        const next = current.slice();
        next[active.index] = width;
        return next;
      });
    } else {
      const height = resizedLength(active.start, delta, MIN_ROW_HEIGHT, MAX_ROW_HEIGHT);
      setRowHeights((current) => {
        if ((current.get(active.index) ?? DEFAULT_ROW_HEIGHT) === height) return current;
        const next = new Map(current);
        if (height === DEFAULT_ROW_HEIGHT) next.delete(active.index);
        else next.set(active.index, height);
        return next;
      });
    }
  }, []);
  const moveResize = useCallback(
    (delta: number) => {
      pendingDelta.current = delta;
      frame.current ??= requestAnimationFrame(applyDelta);
    },
    [applyDelta],
  );
  const endResize = useCallback(() => {
    if (frame.current !== null) cancelAnimationFrame(frame.current);
    applyDelta();
    drag.current = null;
    pendingDelta.current = null;
    setResizing(false);
  }, [applyDelta]);

  useEffect(
    () => () => {
      if (frame.current !== null) cancelAnimationFrame(frame.current);
    },
    [],
  );

  const onCellPress = useCallback((row: number, column: number) => {
    setSelected((current) =>
      current && current.row === row && current.column === column ? null : { row, column },
    );
  }, []);

  const renderRow = useCallback(
    ({ item }: { item: number }) => (
      <GridRow
        row={item}
        height={rowOffsetTable[item + 1]! - rowOffsetTable[item]!}
        first={columnRange.first}
        last={columnRange.last}
        totalWidth={totalWidth}
        gutter={gutter}
        columnOffsets={columnOffsets}
        columnWidths={columnWidths}
        cellText={props.cellText}
        isMutedCell={props.isMutedCell}
        selectedColumn={selected && selected.row === item ? selected.column : -1}
        colors={colors}
        styles={styles}
        scrollX={scrollX}
        onCellPress={onCellPress}
        onRowResizeStart={startRowResize}
        onResizeMove={moveResize}
        onResizeEnd={endResize}
      />
    ),
    [
      colors,
      columnOffsets,
      columnRange.first,
      columnRange.last,
      columnWidths,
      endResize,
      gutter,
      moveResize,
      onCellPress,
      props.cellText,
      props.isMutedCell,
      rowOffsetTable,
      scrollX,
      selected,
      startRowResize,
      styles,
      totalWidth,
    ],
  );

  const headerCells: ReactElement[] = [];
  for (let column = columnRange.first; column <= columnRange.last; column += 1) {
    const left = gutter + columnOffsets[column]!;
    const width = columnWidths[column]!;
    headerCells.push(
      <View key={column} style={[styles.headerCell, { left, width }]}>
        <Text numberOfLines={1} style={styles.headerText}>
          {props.columnLabels[column] ?? ""}
        </Text>
      </View>,
      <ResizeHandle
        key={`resize-${column}`}
        axis="x"
        gripColor={colors.border}
        style={{
          position: "absolute",
          top: 0,
          height: HEADER_HEIGHT,
          left: left + width - 11,
          width: 22,
          zIndex: 1,
        }}
        onStart={() => startColumnResize(column)}
        onMove={moveResize}
        onEnd={endResize}
      />,
    );
  }

  const onLayout = (event: LayoutChangeEvent) => {
    const { width, height } = event.nativeEvent.layout;
    setViewport((current) =>
      current.width === width && current.height === height ? current : { width, height },
    );
  };

  const selectedText = selected ? props.cellText(selected.row, selected.column) : null;

  return (
    <View style={{ flex: 1 }}>
      <View style={{ flex: 1 }} onLayout={onLayout}>
        {viewport.height > 0 ? (
          <Animated.ScrollView
            horizontal
            bounces={false}
            directionalLockEnabled
            scrollEnabled={!resizing}
            scrollEventThrottle={16}
            onScroll={onHorizontalScroll}
            showsHorizontalScrollIndicator
          >
            <View style={{ width: Math.max(totalWidth, viewport.width), height: viewport.height }}>
              <View style={{ height: HEADER_HEIGHT, width: totalWidth }}>
                {headerCells}
                <Animated.View
                  style={[
                    styles.headerCell,
                    { left: 0, width: gutter, zIndex: 2, transform: [{ translateX: scrollX }] },
                  ]}
                />
              </View>
              <VirtualizedList<number>
                style={{ flex: 1 }}
                data={null}
                getItemCount={() => props.rowCount}
                getItem={(_data, index) => index}
                keyExtractor={(item) => String(item)}
                getItemLayout={(_data, index) => ({
                  length: rowOffsetTable[index + 1]! - rowOffsetTable[index]!,
                  offset: rowOffsetTable[index]!,
                  index,
                })}
                renderItem={renderRow}
                extraData={renderRow}
                scrollEnabled={!resizing}
                initialNumToRender={30}
                maxToRenderPerBatch={30}
                windowSize={11}
                removeClippedSubviews
                onEndReachedThreshold={1.5}
                {...(props.onEndReached ? { onEndReached: props.onEndReached } : {})}
                ListFooterComponent={props.footer ?? null}
                contentContainerStyle={{ paddingBottom: selected ? 24 : props.bottomInset + 24 }}
              />
            </View>
          </Animated.ScrollView>
        ) : null}
      </View>
      {selected && selectedText !== null ? (
        <View
          style={{
            borderTopWidth: StyleSheet.hairlineWidth,
            borderColor: colors.border,
            backgroundColor: colors.card,
            paddingHorizontal: 16,
            paddingTop: 10,
            paddingBottom: props.bottomInset + 10,
          }}
        >
          <Text style={{ color: colors.muted, fontFamily: MEDIUM_FONT, fontSize: 11 }}>
            {props.columnLabels[selected.column] ?? ""} · row {selected.row + 1}
          </Text>
          <Text
            selectable
            numberOfLines={6}
            style={{ color: colors.foreground, fontFamily: BODY_FONT, fontSize: 14, marginTop: 2 }}
          >
            {selectedText.length > 0 ? selectedText : "(empty)"}
          </Text>
        </View>
      ) : null}
    </View>
  );
}
