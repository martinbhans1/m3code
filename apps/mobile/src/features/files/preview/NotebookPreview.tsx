import type {
  NotebookCell,
  NotebookModel,
  NotebookOutput,
} from "@t3tools/shared/filePreview/notebook";
import { memo, useMemo, useState } from "react";
import {
  FlatList,
  Image,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from "react-native";
import { SvgXml } from "react-native-svg";

import { AssistantMarkdownText } from "../../threads/ThreadFeed";
import { PreviewBanner } from "./PreviewStates";
import {
  BODY_FONT,
  MEDIUM_FONT,
  MONO_FONT,
  type PreviewColors,
  usePreviewColors,
} from "./previewTheme";
import { fitSize, sanitizeSvgForNative, svgIntrinsicSize } from "./svgMarkup";

const OUTPUT_PREVIEW_CHARS = 6000;

function LongMonoText(props: { readonly text: string; readonly color: string }) {
  const [expanded, setExpanded] = useState(false);
  const long = props.text.length > OUTPUT_PREVIEW_CHARS;
  const shown = long && !expanded ? `${props.text.slice(0, OUTPUT_PREVIEW_CHARS)}…` : props.text;
  return (
    <View>
      <ScrollView horizontal nestedScrollEnabled>
        <Text
          selectable
          style={{ color: props.color, fontFamily: MONO_FONT, fontSize: 12, lineHeight: 17 }}
        >
          {shown}
        </Text>
      </ScrollView>
      {long ? (
        <Pressable accessibilityRole="button" hitSlop={6} onPress={() => setExpanded((v) => !v)}>
          <Text style={{ color: props.color, fontFamily: MEDIUM_FONT, fontSize: 12, marginTop: 4 }}>
            {expanded ? "Show less" : "Show full output"}
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
}

function OutputImage(props: { readonly uri: string; readonly maxWidth: number }) {
  const [aspectRatio, setAspectRatio] = useState(4 / 3);
  return (
    <Image
      source={{ uri: props.uri }}
      resizeMode="contain"
      onLoad={(event) => {
        const { width, height } = event.nativeEvent.source;
        if (width > 0 && height > 0) setAspectRatio(width / height);
      }}
      style={{ width: props.maxWidth, aspectRatio, backgroundColor: "#ffffff", borderRadius: 4 }}
    />
  );
}

function OutputSvg(props: { readonly svg: string; readonly maxWidth: number }) {
  const xml = useMemo(() => sanitizeSvgForNative(props.svg), [props.svg]);
  const [failed, setFailed] = useState(false);
  if (failed) return null;
  const size = fitSize(svgIntrinsicSize(xml), props.maxWidth);
  return (
    <View style={{ backgroundColor: "#ffffff", borderRadius: 4, alignSelf: "flex-start" }}>
      <SvgXml xml={xml} width={size.width} height={size.height} onError={() => setFailed(true)} />
    </View>
  );
}

function CellOutput(props: {
  readonly output: NotebookOutput;
  readonly colors: PreviewColors;
  readonly maxWidth: number;
}) {
  const { output, colors } = props;
  switch (output.kind) {
    case "text":
      return (
        <LongMonoText
          text={output.text}
          color={output.stream === "stderr" ? colors.dangerForeground : colors.foreground}
        />
      );
    case "image":
      return (
        <OutputImage
          uri={`data:${output.mimeType};base64,${output.base64}`}
          maxWidth={props.maxWidth}
        />
      );
    case "svg":
      return <OutputSvg svg={output.svg} maxWidth={props.maxWidth} />;
    case "markdown":
      return <AssistantMarkdownText markdown={output.markdown} />;
    case "error":
      return (
        <View style={{ backgroundColor: colors.danger, borderRadius: 6, padding: 8 }}>
          <Text
            selectable
            style={{ color: colors.dangerForeground, fontFamily: MEDIUM_FONT, fontSize: 13 }}
          >
            {output.name}
            {output.message ? `: ${output.message}` : ""}
          </Text>
          {output.traceback ? (
            <View style={{ marginTop: 4 }}>
              <LongMonoText text={output.traceback} color={colors.dangerForeground} />
            </View>
          ) : null}
        </View>
      );
  }
}

const NotebookCellView = memo(function NotebookCellView(props: {
  readonly cell: NotebookCell;
  readonly colors: PreviewColors;
  readonly maxWidth: number;
}) {
  const { cell, colors } = props;
  if (cell.kind === "markdown") {
    return (
      <View style={{ marginBottom: 14 }}>
        <AssistantMarkdownText markdown={cell.source} />
      </View>
    );
  }
  return (
    <View style={{ marginBottom: 14 }}>
      <Text style={{ color: colors.muted, fontFamily: MONO_FONT, fontSize: 11, marginBottom: 4 }}>
        {cell.kind === "raw" ? "Raw" : `In [${cell.executionCount ?? " "}]`}
      </Text>
      <ScrollView
        horizontal
        nestedScrollEnabled
        style={{
          backgroundColor: colors.codeBackground,
          borderRadius: 8,
          borderWidth: StyleSheet.hairlineWidth,
          borderColor: colors.border,
        }}
        contentContainerStyle={{ padding: 10 }}
      >
        <Text
          selectable
          style={{ color: colors.foreground, fontFamily: MONO_FONT, fontSize: 12, lineHeight: 18 }}
        >
          {cell.source.length > 0 ? cell.source : " "}
        </Text>
      </ScrollView>
      {cell.outputs.length > 0 ? (
        <View style={{ marginTop: 8, gap: 8, paddingLeft: 4 }}>
          {cell.outputs.map((output, index) => (
            <CellOutput key={index} output={output} colors={colors} maxWidth={props.maxWidth} />
          ))}
        </View>
      ) : null}
    </View>
  );
});

/** Jupyter notebooks: Markdown cells as chat-style text, code cells with their outputs. */
export function NotebookPreview(props: {
  readonly notebook: NotebookModel;
  readonly bottomInset: number;
}) {
  const colors = usePreviewColors();
  const { width } = useWindowDimensions();
  const maxWidth = Math.max(120, width - 40);
  if (props.notebook.cells.length === 0) {
    return <PreviewBanner text="This notebook has no cells." />;
  }
  return (
    <FlatList
      data={props.notebook.cells as NotebookCell[]}
      keyExtractor={(_, index) => String(index)}
      initialNumToRender={8}
      windowSize={7}
      contentContainerStyle={{ padding: 16, paddingBottom: props.bottomInset + 24 }}
      ListHeaderComponent={
        props.notebook.language ? (
          <Text
            style={{ color: colors.muted, fontFamily: BODY_FONT, fontSize: 12, marginBottom: 10 }}
          >
            Language: {props.notebook.language}
          </Text>
        ) : null
      }
      renderItem={({ item }) => (
        <NotebookCellView cell={item} colors={colors} maxWidth={maxWidth} />
      )}
    />
  );
}
