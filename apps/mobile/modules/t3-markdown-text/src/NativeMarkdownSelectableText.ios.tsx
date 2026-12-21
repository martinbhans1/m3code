import { memo, useEffect, useMemo, useState } from "react";
import { Asset } from "expo-asset";
import { Image, Linking, type TextStyle, useColorScheme } from "react-native";

import { MarkdownTextPrimitive } from "./MarkdownTextPrimitive";
import { markdownFileIconSource } from "./markdownFileIcons";
import { useMarkdownAppLinkHandler, useMarkdownFileLinkHandler } from "./markdownFileLinkHandler";
import type { MarkdownFileIcon } from "./markdownLinks";
import type { NativeMarkdownTextRun } from "./nativeMarkdownText";
import type { NativeMarkdownTextStyle } from "./SelectableMarkdownText.types";

const EXTERNAL_LINK_PREFIX = "◉ ";
const FILE_LINK_PREFIX = "\u00A0\uFFFC\u00A0";
const CHIP_SUFFIX = "\u00A0";
const SKILL_ICON_PLACEHOLDER = "\uFFFC";
const PARAGRAPH_STYLE_ENCODING_OFFSET = 1000;
const EMPTY_FILE_ICON_URIS: ReadonlyMap<string, string> = new Map();
const EMPTY_FILE_ICONS: ReadonlyArray<MarkdownFileIcon> = [];

const resolvedFileIconUriCache = new Map<MarkdownFileIcon, string>();
const pendingFileIconUriPromises = new Map<MarkdownFileIcon, Promise<string>>();

function resolveFileIconUri(icon: MarkdownFileIcon): Promise<string> {
  const cached = resolvedFileIconUriCache.get(icon);
  if (cached !== undefined) {
    return Promise.resolve(cached);
  }
  const pending = pendingFileIconUriPromises.get(icon);
  if (pending !== undefined) {
    return pending;
  }
  const source = markdownFileIconSource(icon);
  const fallbackUri = Image.resolveAssetSource(source).uri;
  if (typeof source !== "number" && typeof source !== "string") {
    resolvedFileIconUriCache.set(icon, fallbackUri);
    return Promise.resolve(fallbackUri);
  }
  const promise = (async () => {
    try {
      const asset = Asset.fromModule(source);
      await asset.downloadAsync();
      const uri = asset.localUri ?? fallbackUri;
      resolvedFileIconUriCache.set(icon, uri);
      return uri;
    } catch {
      resolvedFileIconUriCache.set(icon, fallbackUri);
      return fallbackUri;
    } finally {
      pendingFileIconUriPromises.delete(icon);
    }
  })();
  pendingFileIconUriPromises.set(icon, promise);
  return promise;
}

function collectRunFileIcons(
  runs: ReadonlyArray<NativeMarkdownTextRun>,
): ReadonlyArray<MarkdownFileIcon> {
  let set: Set<MarkdownFileIcon> | null = null;
  for (const run of runs) {
    if (!run.fileIcon) continue;
    if (set === null) set = new Set();
    set.add(run.fileIcon);
  }
  if (set === null || set.size === 0) {
    return EMPTY_FILE_ICONS;
  }
  return [...set].sort();
}

function readCachedFileIconUris(
  icons: ReadonlyArray<MarkdownFileIcon>,
): ReadonlyMap<string, string> | null {
  if (icons.length === 0) {
    return EMPTY_FILE_ICON_URIS;
  }
  for (const icon of icons) {
    if (!resolvedFileIconUriCache.has(icon)) {
      return null;
    }
  }
  const map = new Map<string, string>();
  for (const icon of icons) {
    const uri = resolvedFileIconUriCache.get(icon);
    if (uri !== undefined) {
      map.set(icon, uri);
    }
  }
  return map;
}

function useFileIconUris(runs: ReadonlyArray<NativeMarkdownTextRun>) {
  const icons = useMemo(() => collectRunFileIcons(runs), [runs]);
  const iconSignature = icons.length === 0 ? "" : icons.join("|");
  const syncUris = useMemo(() => readCachedFileIconUris(icons), [icons]);
  const [asyncUris, setAsyncUris] = useState<{
    readonly signature: string;
    readonly map: ReadonlyMap<string, string>;
  } | null>(null);

  useEffect(() => {
    if (icons.length === 0 || syncUris !== null) {
      return;
    }
    let cancelled = false;

    void Promise.all(
      icons.map(async (icon) => [icon, await resolveFileIconUri(icon)] as const),
    ).then((entries) => {
      if (!cancelled) {
        setAsyncUris({
          signature: iconSignature,
          map: new Map(entries),
        });
      }
    });

    return () => {
      cancelled = true;
    };
  }, [iconSignature, icons, syncUris]);

  if (syncUris !== null) {
    return syncUris;
  }
  return asyncUris && asyncUris.signature === iconSignature ? asyncUris.map : EMPTY_FILE_ICON_URIS;
}

function runKeySignature(run: NativeMarkdownTextRun): string {
  return [
    run.text,
    run.bold,
    run.italic,
    run.strikethrough,
    run.code,
    run.href,
    run.externalHost,
    run.fileIcon,
    run.fileTarget,
    run.skillName,
    run.skillLabel,
    run.role,
    run.headingLevel,
    run.depth,
    run.spacing,
    run.firstLineHeadIndent,
    run.headIndent,
    run.paragraphSpacing,
  ].join(":");
}

function runStyle(run: NativeMarkdownTextRun, textStyle: NativeMarkdownTextStyle): TextStyle {
  const isFile = run.fileIcon != null;
  const isSkill = run.skillName != null;
  const isChip = isFile || isSkill;
  const headingLevel = Math.max(1, Math.min(6, run.headingLevel ?? 1));
  const headingFontSize = [22, 19, 17, 16, 15, 15][headingLevel - 1] ?? 15;
  const isHeading = run.role === "heading";
  const isCodeBlock = run.role === "code-block" || run.role === "code-language";
  const hasParagraphStyle = run.headIndent !== undefined;
  const textDecorationLine = run.strikethrough ? "line-through" : run.href ? "underline" : "none";

  return {
    color: isFile
      ? textStyle.fileTextColor
      : isSkill
        ? textStyle.skillTextColor
        : run.href
          ? textStyle.linkColor
          : isHeading
            ? textStyle.strongColor
            : run.role === "quote-marker"
              ? textStyle.quoteMarkerColor
              : run.role === "divider"
                ? textStyle.dividerColor
                : run.role === "code-language"
                  ? textStyle.mutedColor
                  : run.role === "list-marker"
                    ? textStyle.mutedColor
                    : run.code || isFile
                      ? textStyle.codeColor
                      : run.bold
                        ? textStyle.strongColor
                        : textStyle.color,
    fontFamily: isChip
      ? "DMSans_500Medium"
      : run.code || isCodeBlock
        ? "ui-monospace"
        : isHeading
          ? textStyle.headingFontFamily
          : run.bold
            ? textStyle.boldFontFamily
            : textStyle.fontFamily,
    fontSize:
      run.role === "spacer"
        ? (run.spacing ?? 10)
        : run.role === "list-break"
          ? textStyle.fontSize
          : isHeading
            ? headingFontSize
            : run.role === "code-language"
              ? 11
              : run.code || isChip || isCodeBlock
                ? Math.max(12, textStyle.fontSize - 2)
                : textStyle.fontSize,
    lineHeight:
      run.role === "spacer"
        ? (run.spacing ?? 10)
        : run.role === "list-break"
          ? textStyle.lineHeight + (run.spacing ?? 0)
          : isHeading
            ? Math.max(headingFontSize + 6, 20)
            : isCodeBlock
              ? 18
              : textStyle.lineHeight,
    fontStyle: run.italic ? "italic" : "normal",
    fontWeight: isHeading || run.bold ? "700" : isChip ? "500" : "400",
    textDecorationLine,
    backgroundColor: isCodeBlock
      ? textStyle.codeBlockBackgroundColor
      : isSkill
        ? textStyle.skillBackgroundColor
        : run.code
          ? textStyle.codeBackgroundColor
          : isFile
            ? textStyle.fileBackgroundColor
            : undefined,
    ...(hasParagraphStyle
      ? {
          shadowColor: "transparent",
          shadowOffset: {
            width: run.firstLineHeadIndent ?? 0,
            height: run.headIndent,
          },
          shadowRadius: PARAGRAPH_STYLE_ENCODING_OFFSET + (run.paragraphSpacing ?? 0),
        }
      : {}),
  };
}

export const NativeMarkdownSelectableText = memo(function NativeMarkdownSelectableText(props: {
  readonly runs: ReadonlyArray<NativeMarkdownTextRun>;
  readonly textStyle: NativeMarkdownTextStyle;
}) {
  const colorScheme = useColorScheme();
  const onPressFile = useMarkdownFileLinkHandler();
  const onPressAppLink = useMarkdownAppLinkHandler();
  const fileIconUris = useFileIconUris(props.runs);
  const keyedRuns = useMemo(() => {
    const occurrences = new Map<string, number>();
    const prefixedExternalLinks = new Set<string>();
    return props.runs.map((run) => {
      const signature = runKeySignature(run);
      const occurrence = occurrences.get(signature) ?? 0;
      occurrences.set(signature, occurrence + 1);

      let text = run.text;
      if (run.fileIcon) {
        text = `${FILE_LINK_PREFIX}${text}${CHIP_SUFFIX}`;
      } else if (run.skillName && run.skillLabel) {
        text = `\u00A0${SKILL_ICON_PLACEHOLDER}\u00A0${run.skillLabel}${CHIP_SUFFIX}`;
      } else if (run.externalHost && run.href && !prefixedExternalLinks.has(run.href)) {
        prefixedExternalLinks.add(run.href);
        text = `${EXTERNAL_LINK_PREFIX}${text}`;
      }

      return { key: `${signature}:${occurrence}`, run, text };
    });
  }, [props.runs]);
  // T3MarkdownText only rebuilds its attributed string during native layout. A
  // color-only child update can otherwise leave the previous appearance cached.
  const appearanceKey = useMemo(
    () =>
      [
        colorScheme ?? "unspecified",
        props.textStyle.color,
        props.textStyle.strongColor,
        props.textStyle.mutedColor,
        props.textStyle.linkColor,
        props.textStyle.codeColor,
        props.textStyle.codeBackgroundColor,
        props.textStyle.codeBlockBackgroundColor,
        props.textStyle.fileBackgroundColor,
        props.textStyle.fileTextColor,
        props.textStyle.skillBackgroundColor,
        props.textStyle.skillTextColor,
        props.textStyle.quoteMarkerColor,
        props.textStyle.dividerColor,
      ].join(":"),
    [colorScheme, props.textStyle],
  );
  const rootStyle = useMemo(
    () => ({
      width: "100%" as const,
      color: props.textStyle.color,
      fontFamily: props.textStyle.fontFamily,
      fontSize: props.textStyle.fontSize,
      lineHeight: props.textStyle.lineHeight,
    }),
    [
      props.textStyle.color,
      props.textStyle.fontFamily,
      props.textStyle.fontSize,
      props.textStyle.lineHeight,
    ],
  );

  return (
    <MarkdownTextPrimitive key={appearanceKey} uiTextView selectable style={rootStyle}>
      {keyedRuns.map(({ key, run, text }) => {
        const href = run.href;
        const fileTarget = run.fileTarget;
        return (
          <MarkdownTextPrimitive
            key={key}
            nativeID={
              run.fileIcon
                ? `t3-chip-file:${
                    fileIconUris.get(run.fileIcon) ??
                    Image.resolveAssetSource(markdownFileIconSource(run.fileIcon)).uri
                  }`
                : run.skillName
                  ? "t3-chip-skill:sf:cube"
                  : undefined
            }
            style={runStyle(run, props.textStyle)}
            onPress={
              fileTarget && onPressFile
                ? () => onPressFile(fileTarget)
                : href
                  ? () => {
                      if (onPressAppLink?.(href)) return;
                      void Linking.openURL(href);
                    }
                  : undefined
            }
          >
            {text}
          </MarkdownTextPrimitive>
        );
      })}
    </MarkdownTextPrimitive>
  );
});
