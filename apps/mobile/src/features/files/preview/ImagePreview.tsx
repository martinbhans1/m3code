import { formatByteSize } from "@t3tools/shared/filePreview/bytes";
import { decodeTiff, downscaleRgba, encodeBmp } from "@t3tools/shared/filePreview/image";
import { useState } from "react";
import { Image, Platform, Pressable, ScrollView, useWindowDimensions } from "react-native";
import ImageViewing from "react-native-image-viewing";

import { AppText as Text } from "../../../components/AppText";
import { usePreviewCacheFile } from "./previewCacheFile";
import { cacheFileExtension } from "./previewModel";
import { PreviewLoading, PreviewNotice } from "./PreviewStates";
import { usePreviewTask } from "./usePreviewTask";

/** Longest side a decoded TIFF is drawn at; phones gain nothing past this. */
const TIFF_MAX_DIMENSION = 2048;

interface PreparedImage {
  readonly bytes: Uint8Array;
  readonly extension: string;
  readonly note: string | null;
}

function prepareImage(
  kind: "image" | "heic" | "tiff",
  name: string,
  bytes: Uint8Array,
): PreparedImage {
  if (kind !== "tiff") {
    return {
      bytes,
      extension: cacheFileExtension(name, kind === "heic" ? "heic" : "png"),
      note: null,
    };
  }
  const decoded = decodeTiff(bytes);
  const scaled = downscaleRgba(decoded, TIFF_MAX_DIMENSION);
  return {
    bytes: encodeBmp(scaled),
    extension: "bmp",
    note:
      scaled === decoded
        ? `${decoded.width} × ${decoded.height}`
        : `${decoded.width} × ${decoded.height}, shown at ${scaled.width} × ${scaled.height}`,
  };
}

function unreadableMessage(kind: "image" | "heic" | "tiff"): string {
  if (kind === "heic") {
    return Platform.OS === "android"
      ? "This phone could not decode the HEIC photo. Android can show HEIC from version 9 on."
      : "This phone could not decode the HEIC photo.";
  }
  return "This phone cannot display this image format.";
}

/**
 * Pictures: formats the phone decodes itself are shown as they are, HEIC
 * through the OS decoder, TIFF decoded in JavaScript and handed over as BMP.
 * Tap to zoom.
 */
export function ImagePreview(props: {
  readonly kind: "image" | "heic" | "tiff";
  readonly name: string;
  readonly bytes: Uint8Array;
  readonly bottomInset: number;
}) {
  const { width } = useWindowDimensions();
  const prepared = usePreviewTask(
    () => prepareImage(props.kind, props.name, props.bytes),
    [props.kind, props.name, props.bytes],
  );
  const file = usePreviewCacheFile(
    prepared.status === "ready" ? prepared.value.bytes : null,
    prepared.status === "ready" ? prepared.value.extension : "bin",
  );
  const [aspectRatio, setAspectRatio] = useState<number | null>(null);
  const [failedUri, setFailedUri] = useState<string | null>(null);
  const [zoomed, setZoomed] = useState(false);

  if (prepared.status === "error") {
    return <PreviewNotice title="Couldn't show this image" detail={prepared.message} />;
  }
  if (file.status === "error") {
    return <PreviewNotice title="Couldn't show this image" detail={file.message} />;
  }
  if (prepared.status === "loading" || file.status === "loading") {
    return <PreviewLoading label="Preparing image..." />;
  }
  if (failedUri === file.uri) {
    return (
      <PreviewNotice
        title="Couldn't show this image"
        detail={`${unreadableMessage(props.kind)} (${formatByteSize(props.bytes.length)})`}
      />
    );
  }

  const uri = file.uri;
  return (
    <ScrollView
      contentContainerStyle={{ padding: 16, paddingBottom: props.bottomInset + 24, gap: 10 }}
    >
      <Pressable
        accessibilityRole="imagebutton"
        accessibilityLabel={`${props.name}, tap to zoom`}
        onPress={() => setZoomed(true)}
      >
        <Image
          source={{ uri }}
          resizeMode="contain"
          onLoad={(event) => {
            const { width: natural, height } = event.nativeEvent.source;
            if (natural > 0 && height > 0) setAspectRatio(natural / height);
          }}
          onError={() => setFailedUri(uri)}
          style={{ width: width - 32, aspectRatio: aspectRatio ?? 1, borderRadius: 8 }}
        />
      </Pressable>
      <Text className="text-xs text-foreground-muted">
        {[prepared.value.note, formatByteSize(props.bytes.length), "Tap the picture to zoom."]
          .filter(Boolean)
          .join(" · ")}
      </Text>
      <ImageViewing
        images={[{ uri }]}
        imageIndex={0}
        visible={zoomed}
        onRequestClose={() => setZoomed(false)}
        swipeToCloseEnabled
        doubleTapToZoomEnabled
      />
    </ScrollView>
  );
}
