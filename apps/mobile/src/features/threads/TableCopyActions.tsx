import { MenuView } from "@react-native-menu/menu";
import { formatTableForChat } from "@t3tools/client-runtime";
import type { MarkdownTableActionsInput } from "@t3tools/mobile-markdown-text";
import * as Clipboard from "expo-clipboard";
import * as Haptics from "expo-haptics";
import { SymbolView } from "expo-symbols";
import { useEffect, useMemo, useRef, useState } from "react";
import { Alert, Pressable, Share, useColorScheme, View } from "react-native";
import Svg, { ClipPath, Defs, G, Line, Rect, Text as SvgText } from "react-native-svg";

import { layoutTableImage, type TableImageLayout } from "../../lib/tableImageLayout";
import { useThemeColor } from "../../lib/useThemeColor";

const COPIED_FEEDBACK_MS = 1200;
const MENU_ACTIONS = [
  { id: "image", title: "Copy as image", image: "photo" },
  { id: "text", title: "Copy as text", image: "text.alignleft" },
];

type TableColors = {
  readonly background: string;
  readonly headerBackground: string;
  readonly border: string;
  readonly text: string;
  readonly headerText: string;
};

/**
 * Puts the PNG on the clipboard; where the phone refuses an image there, it
 * opens the share sheet with the image instead.
 */
async function deliverTablePng(base64: string): Promise<"copied" | "shared"> {
  const png = base64.replace(/\s+/g, "");
  try {
    await Clipboard.setImageAsync(png);
    return "copied";
  } catch {
    const { File, Paths } = await import("expo-file-system");
    const file = new File(Paths.cache, `table-${Date.now()}.png`);
    file.create({ overwrite: true });
    file.write(png, { encoding: "base64" });
    await Share.share({ url: file.uri });
    return "shared";
  }
}

/** The copy menu shown under each table in an assistant reply. */
export function TableCopyActions(props: MarkdownTableActionsInput) {
  const colorScheme = useColorScheme();
  const screenColor = String(useThemeColor("--color-screen"));
  const [copied, setCopied] = useState(false);
  const [captureKey, setCaptureKey] = useState<number | null>(null);
  const resetRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const { table, textStyle } = props;

  useEffect(
    () => () => {
      if (resetRef.current) clearTimeout(resetRef.current);
    },
    [],
  );

  const colors = useMemo<TableColors>(
    () => ({
      background: screenColor,
      headerBackground: textStyle.codeBackgroundColor,
      border: textStyle.dividerColor,
      text: textStyle.color,
      headerText: textStyle.strongColor,
    }),
    [screenColor, textStyle],
  );
  const layout = useMemo(
    () => (captureKey === null ? null : layoutTableImage(table)),
    [captureKey, table],
  );

  const showCopied = () => {
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    setCopied(true);
    if (resetRef.current) clearTimeout(resetRef.current);
    resetRef.current = setTimeout(() => {
      setCopied(false);
      resetRef.current = null;
    }, COPIED_FEEDBACK_MS);
  };

  const copyText = () => {
    const text = formatTableForChat(table);
    if (!text) return;
    void Clipboard.setStringAsync(text).then(showCopied, () =>
      Alert.alert("Couldn't copy the table", "The clipboard refused the text."),
    );
  };

  const onCaptured = (base64: string | null) => {
    setCaptureKey(null);
    if (!base64) {
      Alert.alert("Couldn't copy the table", "The table image could not be drawn.");
      return;
    }
    void deliverTablePng(base64).then(
      (outcome) => {
        if (outcome === "copied") showCopied();
      },
      (error: unknown) =>
        Alert.alert(
          "Couldn't copy the table",
          error instanceof Error ? error.message : "The image could not be copied or shared.",
        ),
    );
  };

  return (
    <View>
      <MenuView
        actions={MENU_ACTIONS}
        themeVariant={colorScheme === "dark" ? "dark" : "light"}
        onPressAction={({ nativeEvent }) => {
          if (nativeEvent.event === "text") copyText();
          else if (nativeEvent.event === "image") setCaptureKey(Date.now());
        }}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={copied ? "Copied" : "Copy table"}
          hitSlop={8}
          style={({ pressed }) => ({
            width: 30,
            height: 30,
            alignItems: "center",
            justifyContent: "center",
            borderRadius: 9,
            opacity: pressed ? 0.52 : 1,
          })}
        >
          <SymbolView
            name={copied ? "checkmark" : "doc.on.doc"}
            size={13}
            tintColor={copied ? textStyle.linkColor : textStyle.mutedColor}
            type="monochrome"
          />
        </Pressable>
      </MenuView>
      {layout && captureKey !== null ? (
        <TableImageCapture
          key={captureKey}
          layout={layout}
          colors={colors}
          fontFamily="Menlo"
          onCaptured={onCaptured}
        />
      ) : null}
    </View>
  );
}

/**
 * Draws the table as SVG out of sight, then reads it back as a PNG at the
 * screen's scale. It must be mounted for the native view to exist.
 */
function TableImageCapture(props: {
  readonly layout: TableImageLayout;
  readonly colors: TableColors;
  readonly fontFamily: string;
  readonly onCaptured: (base64: string | null) => void;
}) {
  const svgRef = useRef<Svg>(null);
  const capturedRef = useRef(false);
  const { layout, colors, onCaptured } = props;
  const { table, metrics } = layout;
  const radius = 8;

  const capture = () => {
    if (capturedRef.current) return;
    capturedRef.current = true;
    // One frame so the shapes are drawn before they are read back.
    requestAnimationFrame(() => {
      const svg = svgRef.current;
      if (!svg) {
        onCaptured(null);
        return;
      }
      svg.toDataURL((base64) => onCaptured(base64 || null));
    });
  };

  const header = layout.rows[0];
  return (
    <View
      pointerEvents="none"
      style={{ position: "absolute", right: 0, bottom: 0, opacity: 0 }}
      onLayout={capture}
    >
      <Svg ref={svgRef} width={layout.width} height={layout.height}>
        <Defs>
          <ClipPath id="table">
            <Rect x={table.x} y={table.y} width={table.width} height={table.height} rx={radius} />
          </ClipPath>
        </Defs>
        <Rect x={0} y={0} width={layout.width} height={layout.height} fill={colors.background} />
        <G clipPath="url(#table)">
          {header ? (
            <Rect
              x={table.x}
              y={header.y}
              width={table.width}
              height={header.height}
              fill={colors.headerBackground}
            />
          ) : null}
          {layout.rows.slice(1).map((row) => (
            <Line
              key={`row:${row.y}`}
              x1={table.x}
              x2={table.x + table.width}
              y1={row.y}
              y2={row.y}
              stroke={colors.border}
              strokeWidth={1}
            />
          ))}
          {layout.columns.slice(1).map((column) => (
            <Line
              key={`column:${column.x}`}
              x1={column.x}
              x2={column.x}
              y1={table.y}
              y2={table.y + table.height}
              stroke={colors.border}
              strokeWidth={1}
            />
          ))}
        </G>
        <Rect
          x={table.x + 0.5}
          y={table.y + 0.5}
          width={table.width - 1}
          height={table.height - 1}
          rx={radius}
          fill="none"
          stroke={colors.border}
          strokeWidth={1}
        />
        {layout.rows.flatMap((row) =>
          row.lines.map((line) => (
            <SvgText
              // Each line has its own spot: no two share both coordinates.
              key={`${line.x}:${line.y}`}
              x={line.x}
              y={line.y}
              fill={row.header ? colors.headerText : colors.text}
              fontFamily={props.fontFamily}
              fontSize={metrics.fontSize}
              fontWeight={row.header ? "bold" : "normal"}
            >
              {line.text}
            </SvgText>
          )),
        )}
      </Svg>
    </View>
  );
}
