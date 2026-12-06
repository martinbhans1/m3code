import { formatByteSize } from "@t3tools/shared/filePreview/bytes";
import {
  FONT_SAMPLE_GLYPHS,
  FONT_SAMPLE_TEXT,
  type FontInfo,
} from "@t3tools/shared/filePreview/font";
import { useEffect } from "react";
import { ScrollView, Text, View } from "react-native";

import { AppText } from "../../../components/AppText";
import { writePreviewCacheFile } from "./previewCacheFile";
import { usePreviewColors } from "./previewTheme";
import { usePreviewTask } from "./usePreviewTask";

const FORMAT_LABELS: Record<FontInfo["format"], string> = {
  truetype: "TrueType",
  opentype: "OpenType",
  woff: "WOFF (web font)",
  woff2: "WOFF2 (web font)",
  collection: "Font collection",
};

let familySequence = 0;

/** Register the font under a name nothing else uses, so two previews never clash. */
async function loadSampleFont(
  bytes: Uint8Array,
  format: FontInfo["format"],
): Promise<{ family: string; dispose: () => void }> {
  const file = await writePreviewCacheFile(bytes, format === "opentype" ? "otf" : "ttf");
  familySequence += 1;
  const family = `T3FilePreview${Date.now()}x${familySequence}`;
  try {
    const Font = await import("expo-font");
    await Font.loadAsync({ [family]: file.uri });
  } catch (error) {
    file.dispose();
    throw error;
  }
  return { family, dispose: file.dispose };
}

function MetadataRow(props: { readonly label: string; readonly value: string | null }) {
  if (!props.value) return null;
  return (
    <View className="flex-row gap-3 py-1.5">
      <AppText className="w-24 text-[13px] text-foreground-muted">{props.label}</AppText>
      <AppText selectable className="flex-1 text-[13px]">
        {props.value}
      </AppText>
    </View>
  );
}

/**
 * Font files: what the file says about itself, plus a sample drawn in the
 * font for TrueType and OpenType. Web fonts (WOFF, WOFF2) and collections
 * cannot be registered with the phone's font system, so they get metadata only.
 */
export function FontPreview(props: {
  readonly font: FontInfo;
  readonly bytes: Uint8Array;
  readonly bottomInset: number;
}) {
  const colors = usePreviewColors();
  const { font } = props;
  const canDraw = font.format === "truetype" || font.format === "opentype";
  const sample = usePreviewTask(
    () => (canDraw ? loadSampleFont(props.bytes, font.format) : Promise.resolve(null)),
    [canDraw, props.bytes, font.format],
  );
  const loaded = sample.status === "ready" ? sample.value : null;
  useEffect(() => () => loaded?.dispose(), [loaded]);

  return (
    <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: props.bottomInset + 24 }}>
      <AppText className="font-t3-bold text-xl">
        {font.fullName ?? font.family ?? "Unnamed font"}
      </AppText>
      <View className="mt-3 rounded-2xl border border-border bg-card px-4 py-2">
        <MetadataRow label="Family" value={font.family} />
        <MetadataRow label="Style" value={font.subfamily} />
        <MetadataRow label="Version" value={font.version} />
        <MetadataRow label="Designer" value={font.designer} />
        <MetadataRow
          label="Glyphs"
          value={font.glyphCount !== null ? font.glyphCount.toLocaleString() : null}
        />
        <MetadataRow label="Format" value={FORMAT_LABELS[font.format]} />
        <MetadataRow label="Faces" value={font.faceCount > 1 ? String(font.faceCount) : null} />
        <MetadataRow label="Size" value={formatByteSize(props.bytes.length)} />
      </View>
      <View className="mt-4 rounded-2xl border border-border bg-card p-4">
        {!canDraw ? (
          <AppText className="text-sm text-foreground-muted">
            {font.format === "collection"
              ? "The phone can't draw a sample from a font collection. The details above come from the file itself."
              : "The phone can't draw a sample from a web font (WOFF or WOFF2). The details above come from the file itself."}
          </AppText>
        ) : sample.status === "loading" ? (
          <AppText className="text-sm text-foreground-muted">Loading sample...</AppText>
        ) : sample.status === "error" || !loaded ? (
          <AppText className="text-sm text-foreground-muted">
            The phone couldn't load this font to draw a sample.
          </AppText>
        ) : (
          <View className="gap-3">
            {[34, 24, 17].map((size) => (
              <Text
                key={size}
                style={{
                  fontFamily: loaded.family,
                  fontSize: size,
                  lineHeight: Math.round(size * 1.3),
                  color: colors.foreground,
                }}
              >
                {FONT_SAMPLE_TEXT}
              </Text>
            ))}
            <Text
              style={{
                fontFamily: loaded.family,
                fontSize: 17,
                lineHeight: 24,
                color: colors.muted,
              }}
            >
              {FONT_SAMPLE_GLYPHS}
            </Text>
          </View>
        )}
      </View>
    </ScrollView>
  );
}
