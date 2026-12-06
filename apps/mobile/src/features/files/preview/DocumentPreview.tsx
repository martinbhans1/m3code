import { bytesToDataUri, decodeText } from "@t3tools/shared/filePreview/bytes";
import type {
  DocBlock,
  DocImage,
  DocInline,
  DocModel,
} from "@t3tools/shared/filePreview/documentModel";
import { memo, useMemo, useState } from "react";
import {
  FlatList,
  Image,
  Linking,
  ScrollView,
  StyleSheet,
  Text,
  type TextStyle,
  View,
  useWindowDimensions,
} from "react-native";
import { SvgXml } from "react-native-svg";

import { documentListMarkers } from "./documentLists";
import { PreviewBanner } from "./PreviewStates";
import {
  BODY_FONT,
  BOLD_FONT,
  MONO_FONT,
  type PreviewColors,
  usePreviewColors,
} from "./previewTheme";
import { fitSize, sanitizeSvgForNative, svgIntrinsicSize } from "./svgMarkup";

const BODY_SIZE = 15;
const BODY_LINE = 22;
const HEADING_SIZES = [24, 21, 18, 16.5, 15.5, 15];
const LIST_INDENT = 18;
const TABLE_CELL_WIDTH = 150;

function inlineStyle(inline: DocInline, colors: PreviewColors): TextStyle | undefined {
  const style: TextStyle = {};
  if (inline.bold) style.fontFamily = BOLD_FONT;
  if (inline.italic) style.fontStyle = "italic";
  const decorations: string[] = [];
  if (inline.underline || inline.href) decorations.push("underline");
  if (inline.strike) decorations.push("line-through");
  if (decorations.length > 0) {
    style.textDecorationLine = decorations.join(" ") as TextStyle["textDecorationLine"];
  }
  if (inline.code) {
    style.fontFamily = MONO_FONT;
    style.fontSize = 13;
    style.backgroundColor = colors.codeBackground;
  }
  if (inline.superscript || inline.subscript) style.fontSize = 11;
  if (inline.href) style.color = colors.link;
  return Object.keys(style).length > 0 ? style : undefined;
}

/** A run of formatted text: one outer Text with a nested Text per run. */
function DocInlines(props: {
  readonly inlines: ReadonlyArray<DocInline>;
  readonly style: TextStyle;
  readonly colors: PreviewColors;
}) {
  return (
    <Text selectable style={props.style}>
      {props.inlines.length === 0
        ? " "
        : props.inlines.map((inline, index) => {
            const href = inline.href;
            return (
              <Text
                key={index}
                style={inlineStyle(inline, props.colors)}
                {...(href ? { onPress: () => void Linking.openURL(href) } : {})}
              >
                {inline.text}
              </Text>
            );
          })}
    </Text>
  );
}

function DocImageView(props: { readonly image: DocImage; readonly maxWidth: number }) {
  const [aspectRatio, setAspectRatio] = useState<number | null>(null);
  const [failed, setFailed] = useState(false);
  const isSvg = props.image.mimeType === "image/svg+xml";
  const svg = useMemo(
    () => (isSvg ? sanitizeSvgForNative(decodeText(props.image.data)) : null),
    [isSvg, props.image.data],
  );
  const uri = useMemo(
    () => (isSvg ? null : bytesToDataUri(props.image.mimeType, props.image.data)),
    [isSvg, props.image.data, props.image.mimeType],
  );
  if (failed) return null;
  if (svg !== null) {
    const size = fitSize(svgIntrinsicSize(svg), props.maxWidth);
    return (
      <SvgXml xml={svg} width={size.width} height={size.height} onError={() => setFailed(true)} />
    );
  }
  return (
    <Image
      accessibilityLabel={props.image.alt ?? "Picture"}
      source={{ uri: uri ?? "" }}
      resizeMode="contain"
      onError={() => setFailed(true)}
      onLoad={(event) => {
        const { width, height } = event.nativeEvent.source;
        if (width > 0 && height > 0) setAspectRatio(width / height);
      }}
      style={{ width: props.maxWidth, aspectRatio: aspectRatio ?? 4 / 3, borderRadius: 6 }}
    />
  );
}

function DocTable(props: {
  readonly rows: Extract<DocBlock, { type: "table" }>["rows"];
  readonly colors: PreviewColors;
}) {
  const { colors } = props;
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator nestedScrollEnabled>
      <View style={{ borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border }}>
        {props.rows.map((row, rowIndex) => (
          <View key={rowIndex} style={{ flexDirection: "row" }}>
            {row.map((cell, cellIndex) => (
              <View
                key={cellIndex}
                style={{
                  width: TABLE_CELL_WIDTH * Math.max(1, cell.colSpan ?? 1),
                  padding: 6,
                  borderWidth: StyleSheet.hairlineWidth,
                  borderColor: colors.border,
                  backgroundColor: cell.header ? colors.subtle : undefined,
                }}
              >
                <DocBlocks
                  blocks={cell.blocks}
                  colors={colors}
                  maxWidth={TABLE_CELL_WIDTH * Math.max(1, cell.colSpan ?? 1) - 12}
                  compact
                />
              </View>
            ))}
          </View>
        ))}
      </View>
    </ScrollView>
  );
}

/** One block of the shared document model, drawn natively. */
export const DocBlockView = memo(function DocBlockView(props: {
  readonly block: DocBlock;
  readonly marker: string | null;
  readonly colors: PreviewColors;
  readonly maxWidth: number;
  readonly compact?: boolean;
}) {
  const { block, colors } = props;
  const bodySize = props.compact ? 13 : BODY_SIZE;
  const bodyLine = props.compact ? 18 : BODY_LINE;
  const bodyStyle: TextStyle = {
    color: colors.foreground,
    fontFamily: BODY_FONT,
    fontSize: bodySize,
    lineHeight: bodyLine,
  };

  switch (block.type) {
    case "heading": {
      const size = HEADING_SIZES[Math.min(block.level, 6) - 1] ?? BODY_SIZE;
      return (
        <View style={{ marginTop: props.compact ? 2 : 10, marginBottom: 4 }}>
          <DocInlines
            inlines={block.inlines}
            colors={colors}
            style={{
              color: colors.foreground,
              fontFamily: BOLD_FONT,
              fontSize: props.compact ? bodySize : size,
              lineHeight: Math.round((props.compact ? bodySize : size) * 1.3),
            }}
          />
        </View>
      );
    }
    case "paragraph": {
      const textStyle: TextStyle = {
        ...bodyStyle,
        ...(block.align ? { textAlign: block.align } : {}),
      };
      if (block.list) {
        const indent = Math.max(0, block.list.depth) * LIST_INDENT;
        return (
          <View style={{ flexDirection: "row", paddingLeft: indent, marginBottom: 3 }}>
            <Text style={[bodyStyle, { minWidth: 22, color: colors.muted }]}>
              {props.marker ?? "•"}
            </Text>
            <View style={{ flex: 1 }}>
              <DocInlines inlines={block.inlines} colors={colors} style={textStyle} />
            </View>
          </View>
        );
      }
      if (block.quote) {
        return (
          <View
            style={{
              borderLeftWidth: 3,
              borderLeftColor: colors.border,
              paddingLeft: 10,
              marginBottom: 8,
            }}
          >
            <DocInlines
              inlines={block.inlines}
              colors={colors}
              style={{ ...textStyle, color: colors.muted }}
            />
          </View>
        );
      }
      return (
        <View style={{ marginBottom: props.compact ? 2 : 8 }}>
          <DocInlines inlines={block.inlines} colors={colors} style={textStyle} />
        </View>
      );
    }
    case "table":
      return (
        <View style={{ marginBottom: 10 }}>
          <DocTable rows={block.rows} colors={colors} />
        </View>
      );
    case "image":
      return (
        <View style={{ marginBottom: 10, alignItems: "center" }}>
          <DocImageView image={block.image} maxWidth={props.maxWidth} />
        </View>
      );
    case "code":
      return (
        <ScrollView
          horizontal
          nestedScrollEnabled
          style={{ marginBottom: 10, borderRadius: 8, backgroundColor: colors.codeBackground }}
          contentContainerStyle={{ padding: 10 }}
        >
          <Text
            selectable
            style={{
              color: colors.foreground,
              fontFamily: MONO_FONT,
              fontSize: 12,
              lineHeight: 18,
            }}
          >
            {block.text}
          </Text>
        </ScrollView>
      );
    case "rule":
      return (
        <View
          style={{
            height: StyleSheet.hairlineWidth,
            backgroundColor: colors.border,
            marginVertical: 12,
          }}
        />
      );
    case "pageBreak":
      return (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, marginVertical: 14 }}>
          <View
            style={{
              flex: 1,
              height: 1,
              borderTopWidth: 1,
              borderStyle: "dashed",
              borderColor: colors.border,
            }}
          />
          <Text style={{ color: colors.muted, fontFamily: BODY_FONT, fontSize: 11 }}>
            Page break
          </Text>
          <View
            style={{
              flex: 1,
              height: 1,
              borderTopWidth: 1,
              borderStyle: "dashed",
              borderColor: colors.border,
            }}
          />
        </View>
      );
  }
});

/** A short, non-virtualised stack of blocks (table cells, slide bodies). */
export function DocBlocks(props: {
  readonly blocks: ReadonlyArray<DocBlock>;
  readonly colors: PreviewColors;
  readonly maxWidth: number;
  readonly compact?: boolean;
}) {
  const markers = useMemo(() => documentListMarkers(props.blocks), [props.blocks]);
  return (
    <View>
      {props.blocks.map((block, index) => (
        <DocBlockView
          key={index}
          block={block}
          marker={markers[index] ?? null}
          colors={props.colors}
          maxWidth={props.maxWidth}
          {...(props.compact ? { compact: true } : {})}
        />
      ))}
    </View>
  );
}

/** Word, OpenDocument text, RTF and EPUB: the document model as a virtualised list. */
export function DocumentPreview(props: {
  readonly document: DocModel;
  readonly bottomInset: number;
}) {
  const colors = usePreviewColors();
  const { width } = useWindowDimensions();
  const maxWidth = Math.max(120, width - 32);
  const markers = useMemo(
    () => documentListMarkers(props.document.blocks),
    [props.document.blocks],
  );
  const { title, truncated, blocks } = props.document;

  if (blocks.length === 0) {
    return <PreviewBanner text="This document has no text to show." />;
  }

  return (
    <FlatList
      data={blocks as DocBlock[]}
      keyExtractor={(_, index) => String(index)}
      initialNumToRender={24}
      maxToRenderPerBatch={24}
      windowSize={9}
      contentContainerStyle={{
        paddingHorizontal: 16,
        paddingTop: 12,
        paddingBottom: props.bottomInset + 24,
      }}
      ListHeaderComponent={
        <>
          {truncated ? (
            <Text style={{ color: colors.muted, fontSize: 12, marginBottom: 8 }}>
              Long document: showing the first part only.
            </Text>
          ) : null}
          {title ? (
            <Text
              selectable
              style={{
                color: colors.foreground,
                fontFamily: BOLD_FONT,
                fontSize: 26,
                lineHeight: 32,
                marginBottom: 12,
              }}
            >
              {title}
            </Text>
          ) : null}
        </>
      }
      renderItem={({ item, index }) => (
        <DocBlockView
          block={item}
          marker={markers[index] ?? null}
          colors={colors}
          maxWidth={maxWidth}
        />
      )}
    />
  );
}
