import {
  FONT_SAMPLE_GLYPHS,
  FONT_SAMPLE_TEXT,
  type FontInfo,
} from "@t3tools/shared/filePreview/font";
import { useEffect, useId, useState } from "react";

import { PreviewNotice } from "./PreviewChrome";

const FORMAT_LABELS: Record<FontInfo["format"], string> = {
  truetype: "TrueType",
  opentype: "OpenType",
  woff: "WOFF",
  woff2: "WOFF2",
  collection: "TrueType collection",
};

const SAMPLE_SIZES = [12, 18, 24, 36, 48, 72];

/** A font's name and details, and sample text drawn in the font itself. */
export default function FontView({ bytes, font }: { bytes: Uint8Array; font: FontInfo }) {
  const family = `m3code-preview-${useId().replace(/[^a-zA-Z0-9-]/g, "")}`;
  const [loaded, setLoaded] = useState<"loading" | "ready" | "failed">("loading");

  useEffect(() => {
    let cancelled = false;
    const face = new FontFace(family, bytes.slice().buffer);
    setLoaded("loading");
    face.load().then(
      () => {
        if (cancelled) return;
        document.fonts.add(face);
        setLoaded("ready");
      },
      () => {
        if (!cancelled) setLoaded("failed");
      },
    );
    return () => {
      cancelled = true;
      document.fonts.delete(face);
    };
  }, [bytes, family]);

  const details: Array<[string, string | null]> = [
    ["Style", font.subfamily],
    ["Full name", font.fullName],
    ["Version", font.version],
    ["Designer", font.designer],
    ["Glyphs", font.glyphCount?.toLocaleString() ?? null],
    ["Faces", font.faceCount > 1 ? font.faceCount.toLocaleString() : null],
    ["Format", FORMAT_LABELS[font.format]],
  ];
  const sampleStyle = { fontFamily: loaded === "ready" ? `"${family}"` : undefined };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {loaded === "failed" ? (
        <PreviewNotice tone="warning">
          This font could not be loaded for drawing, so its details are shown without samples.
        </PreviewNotice>
      ) : null}
      {font.format === "woff2" && !font.family ? (
        <PreviewNotice>
          WOFF2 fonts are compressed, so their name and details are not shown.
        </PreviewNotice>
      ) : null}
      <div className="min-h-0 flex-1 overflow-auto px-6 py-5">
        <h2 className="text-lg font-semibold">{font.family ?? "Unnamed font"}</h2>
        <dl className="mt-3 grid grid-cols-[max-content_1fr] gap-x-6 gap-y-1 text-xs">
          {details
            .filter((entry): entry is [string, string] => Boolean(entry[1]))
            .map(([label, value]) => (
              <div key={label} className="contents">
                <dt className="text-muted-foreground">{label}</dt>
                <dd className="min-w-0 break-words">{value}</dd>
              </div>
            ))}
        </dl>
        {loaded === "ready" ? (
          <div className="mt-6 space-y-4" style={sampleStyle}>
            <p className="text-2xl leading-relaxed break-words">{FONT_SAMPLE_GLYPHS}</p>
            {SAMPLE_SIZES.map((size) => (
              <div key={size} className="flex items-baseline gap-4">
                <span className="w-8 shrink-0 font-sans text-[10px] text-muted-foreground tabular-nums">
                  {size}
                </span>
                <p className="min-w-0 truncate" style={{ fontSize: size, lineHeight: 1.25 }}>
                  {FONT_SAMPLE_TEXT}
                </p>
              </div>
            ))}
          </div>
        ) : null}
      </div>
    </div>
  );
}
