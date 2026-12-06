import { useCallback, useMemo, useRef } from "react";
import { FlatList, Text as NativeText, View } from "react-native";

import { useThemeColor } from "../../../lib/useThemeColor";

const LINE_HEIGHT = 18;

/** Line-numbered, selectable source text; jumps to `line` when given. */
export function TextSourceView(props: {
  readonly contents: string;
  readonly line?: number | null;
  readonly bottomInset: number;
}) {
  const listRef = useRef<FlatList<string>>(null);
  const lines = useMemo(() => props.contents.split(/\r?\n/), [props.contents]);
  const gutterWidth = String(lines.length).length * 8 + 12;
  const mutedColor = String(useThemeColor("--color-foreground-muted"));
  const foregroundColor = String(useThemeColor("--color-foreground"));
  const highlightColor = String(useThemeColor("--color-subtle"));
  const line = props.line ?? null;
  const targetIndex = line !== null ? Math.min(Math.max(line - 1, 0), lines.length - 1) : null;

  const scrollToTarget = useCallback(() => {
    if (targetIndex === null || targetIndex <= 0) return;
    listRef.current?.scrollToIndex({ index: targetIndex, viewPosition: 0.3, animated: false });
  }, [targetIndex]);

  return (
    <FlatList
      ref={listRef}
      data={lines}
      keyExtractor={(_, index) => String(index)}
      initialNumToRender={Math.max(60, (targetIndex ?? 0) + 30)}
      onLayout={scrollToTarget}
      onScrollToIndexFailed={({ averageItemLength, index }) => {
        // Rows wrap, so their height is unknown until rendered. Jump near the
        // line first, then land on it once that stretch has been laid out.
        listRef.current?.scrollToOffset({ offset: averageItemLength * index, animated: false });
        requestAnimationFrame(scrollToTarget);
      }}
      contentContainerStyle={{ paddingVertical: 12, paddingBottom: props.bottomInset + 24 }}
      renderItem={({ item, index }) => (
        <View
          style={{
            flexDirection: "row",
            paddingRight: 12,
            backgroundColor: index === targetIndex ? highlightColor : undefined,
          }}
        >
          <NativeText
            style={{
              width: gutterWidth,
              paddingRight: 8,
              textAlign: "right",
              color: mutedColor,
              fontFamily: "ui-monospace",
              fontSize: 11,
              lineHeight: LINE_HEIGHT,
            }}
          >
            {index + 1}
          </NativeText>
          <NativeText
            selectable
            style={{
              flex: 1,
              color: foregroundColor,
              fontFamily: "ui-monospace",
              fontSize: 12,
              lineHeight: LINE_HEIGHT,
            }}
          >
            {item.length > 0 ? item : " "}
          </NativeText>
        </View>
      )}
    />
  );
}
