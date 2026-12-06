import { useMemo, useState } from "react";
import { ScrollView, useColorScheme, useWindowDimensions, View } from "react-native";
import { SvgXml } from "react-native-svg";

import { PreviewBanner, PreviewLoading, PreviewNotice } from "./PreviewStates";
import {
  fitSize,
  flattenPeleSvg,
  PELE_DARK_PALETTE,
  sanitizeSvgForNative,
  svgIntrinsicSize,
} from "./svgMarkup";
import { TextSourceView } from "./TextSourceView";
import { usePreviewTask } from "./usePreviewTask";

function DrawnSvg(props: {
  readonly xml: string;
  readonly natural: { width: number; height: number } | null;
  readonly bottomInset: number;
  readonly onError: (error: Error) => void;
  readonly background?: string;
}) {
  const { width } = useWindowDimensions();
  const size = fitSize(props.natural, width - 32);
  return (
    <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: props.bottomInset + 24 }}>
      <View
        style={{
          alignSelf: "center",
          borderRadius: 8,
          ...(props.background ? { backgroundColor: props.background } : {}),
        }}
      >
        <SvgXml xml={props.xml} width={size.width} height={size.height} onError={props.onError} />
      </View>
    </ScrollView>
  );
}

/** An SVG file, drawn natively after removing anything that could run or fetch. */
export function SvgPreview(props: { readonly source: string; readonly bottomInset: number }) {
  const xml = useMemo(() => sanitizeSvgForNative(props.source), [props.source]);
  const natural = useMemo(() => svgIntrinsicSize(xml), [xml]);
  const [error, setError] = useState<string | null>(null);
  if (error) {
    return (
      <PreviewNotice
        title="Couldn't draw this SVG"
        detail="It uses features the phone's SVG renderer does not support. Switch to Source to read it."
      />
    );
  }
  return (
    <DrawnSvg
      xml={xml}
      natural={natural}
      bottomInset={props.bottomInset}
      // Most SVGs assume a white page.
      background="#ffffff"
      onError={(cause) => setError(cause.message)}
    />
  );
}

/** A Mermaid diagram, laid out by pele and drawn natively; falls back to its source. */
export function MermaidPreview(props: { readonly source: string; readonly bottomInset: number }) {
  const dark = useColorScheme() === "dark";
  const rendered = usePreviewTask(async () => {
    const pele = await import("pele/lazy");
    const source = props.source.trim();
    let type: ReturnType<typeof pele.detectType> = null;
    try {
      type = pele.detectType(source);
    } catch {
      type = null;
    }
    if (!type) throw new Error("This doesn't look like a Mermaid diagram the preview understands.");
    if (!(await pele.load(type))) throw new Error("The diagram renderer could not load.");
    const result = await pele.renderAsync(source, {
      links: false,
      images: false,
      autoDirection: false,
    });
    return {
      xml: flattenPeleSvg(result.svg, dark ? PELE_DARK_PALETTE : {}),
      natural: { width: result.width, height: result.height },
    };
  }, [props.source, dark]);
  const [drawError, setDrawError] = useState(false);

  if (rendered.status === "loading") return <PreviewLoading label="Drawing diagram..." />;
  if (rendered.status === "error" || drawError) {
    return (
      <View className="flex-1">
        <PreviewBanner
          text={`Couldn't draw this diagram${
            rendered.status === "error" ? `: ${rendered.message}` : "."
          } Showing its source.`}
        />
        <TextSourceView contents={props.source} bottomInset={props.bottomInset} />
      </View>
    );
  }
  return (
    <DrawnSvg
      xml={rendered.value.xml}
      natural={rendered.value.natural}
      bottomInset={props.bottomInset}
      onError={() => setDrawError(true)}
    />
  );
}
