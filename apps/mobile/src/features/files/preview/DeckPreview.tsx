import type { DeckModel, SlideModel } from "@t3tools/shared/filePreview/slides";
import { memo, useState } from "react";
import { FlatList, Pressable, StyleSheet, Text, View, useWindowDimensions } from "react-native";

import { DocBlocks } from "./DocumentPreview";
import { PreviewBanner } from "./PreviewStates";
import {
  BODY_FONT,
  BOLD_FONT,
  MEDIUM_FONT,
  type PreviewColors,
  usePreviewColors,
} from "./previewTheme";

const SlideCard = memo(function SlideCard(props: {
  readonly slide: SlideModel;
  readonly colors: PreviewColors;
  readonly contentWidth: number;
}) {
  const { slide, colors } = props;
  const [notesOpen, setNotesOpen] = useState(false);
  return (
    <View
      style={{
        backgroundColor: colors.card,
        borderColor: colors.border,
        borderWidth: StyleSheet.hairlineWidth,
        borderRadius: 16,
        padding: 14,
        marginBottom: 12,
        opacity: slide.hidden ? 0.6 : 1,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8, marginBottom: 8 }}>
        <Text style={{ color: colors.muted, fontFamily: MEDIUM_FONT, fontSize: 12 }}>
          Slide {slide.number}
        </Text>
        {slide.hidden ? (
          <Text style={{ color: colors.muted, fontFamily: BODY_FONT, fontSize: 12 }}>· hidden</Text>
        ) : null}
      </View>
      {slide.title ? (
        <Text
          selectable
          style={{
            color: colors.foreground,
            fontFamily: BOLD_FONT,
            fontSize: 19,
            lineHeight: 25,
            marginBottom: 8,
          }}
        >
          {slide.title}
        </Text>
      ) : null}
      {slide.blocks.length > 0 ? (
        <DocBlocks blocks={slide.blocks} colors={colors} maxWidth={props.contentWidth} />
      ) : !slide.title ? (
        <Text style={{ color: colors.muted, fontFamily: BODY_FONT, fontSize: 13 }}>
          No text on this slide.
        </Text>
      ) : null}
      {slide.notes ? (
        <View
          style={{
            marginTop: 8,
            borderTopWidth: StyleSheet.hairlineWidth,
            borderColor: colors.border,
            paddingTop: 8,
          }}
        >
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ expanded: notesOpen }}
            hitSlop={6}
            onPress={() => setNotesOpen((open) => !open)}
          >
            <Text style={{ color: colors.link, fontFamily: MEDIUM_FONT, fontSize: 13 }}>
              {notesOpen ? "Hide speaker notes" : "Show speaker notes"}
            </Text>
          </Pressable>
          {notesOpen ? (
            <Text
              selectable
              style={{
                color: colors.muted,
                fontFamily: BODY_FONT,
                fontSize: 14,
                lineHeight: 20,
                marginTop: 6,
              }}
            >
              {slide.notes}
            </Text>
          ) : null}
        </View>
      ) : null}
    </View>
  );
});

/** PowerPoint and OpenDocument presentations: one card per slide. */
export function DeckPreview(props: { readonly deck: DeckModel; readonly bottomInset: number }) {
  const colors = usePreviewColors();
  const { width } = useWindowDimensions();
  const contentWidth = Math.max(120, width - 32 - 28);
  if (props.deck.slides.length === 0) {
    return <PreviewBanner text="This presentation has no slides." />;
  }
  return (
    <FlatList
      data={props.deck.slides as SlideModel[]}
      keyExtractor={(slide) => String(slide.number)}
      initialNumToRender={4}
      windowSize={7}
      contentContainerStyle={{ padding: 16, paddingBottom: props.bottomInset + 24 }}
      renderItem={({ item }) => (
        <SlideCard slide={item} colors={colors} contentWidth={contentWidth} />
      )}
    />
  );
}
