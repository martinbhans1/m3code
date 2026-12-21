import { memo, useMemo } from "react";
import { View } from "react-native";
import { parseMarkdownWithOptions } from "react-native-nitro-markdown/headless";

import {
  nativeMarkdownChunkSpacing,
  nativeMarkdownDocumentChunks,
  nativeMarkdownDocumentRuns,
  type NativeMarkdownDocumentChunk,
  type NativeMarkdownTextRun,
} from "./nativeMarkdownText";
import { NativeMarkdownBlock } from "./NativeMarkdownBlock.ios";
import { NativeMarkdownSelectableText } from "./NativeMarkdownSelectableText.ios";
import type {
  SelectableMarkdownSkill,
  SelectableMarkdownTextProps,
} from "./SelectableMarkdownText.types";

const EMPTY_SKILLS: ReadonlyArray<SelectableMarkdownSkill> = [];
const PARSED_MARKDOWN_CACHE_LIMIT = 128;

type ParsedMarkdownChunk =
  | Extract<NativeMarkdownDocumentChunk, { kind: "rich" }>
  | (Extract<NativeMarkdownDocumentChunk, { kind: "selectable" }> & {
      readonly runs: ReadonlyArray<NativeMarkdownTextRun>;
    });

const parsedMarkdownCache = new Map<string, ReadonlyArray<ParsedMarkdownChunk>>();
const skillsSignatureCache = new WeakMap<ReadonlyArray<SelectableMarkdownSkill>, string>();

function skillsSignature(skills: ReadonlyArray<SelectableMarkdownSkill>): string {
  if (skills.length === 0) {
    return "";
  }
  const cached = skillsSignatureCache.get(skills);
  if (cached !== undefined) {
    return cached;
  }
  const signature = skills.map((skill) => `${skill.name}:${skill.displayName ?? ""}`).join("|");
  skillsSignatureCache.set(skills, signature);
  return signature;
}

function parseMarkdownChunksCached(
  markdown: string,
  skills: ReadonlyArray<SelectableMarkdownSkill>,
): ReadonlyArray<ParsedMarkdownChunk> {
  const cacheKey = `${skillsSignature(skills)}\u0000${markdown}`;
  const cached = parsedMarkdownCache.get(cacheKey);
  if (cached !== undefined) {
    // Refresh LRU recency.
    parsedMarkdownCache.delete(cacheKey);
    parsedMarkdownCache.set(cacheKey, cached);
    return cached;
  }

  const document = parseMarkdownWithOptions(markdown, {
    gfm: true,
    html: true,
    math: false,
  });
  const chunks: ParsedMarkdownChunk[] = nativeMarkdownDocumentChunks(document).map((chunk) =>
    chunk.kind === "selectable"
      ? {
          ...chunk,
          runs: nativeMarkdownDocumentRuns(chunk.node, skills),
        }
      : chunk,
  );

  parsedMarkdownCache.set(cacheKey, chunks);
  while (parsedMarkdownCache.size > PARSED_MARKDOWN_CACHE_LIMIT) {
    const oldestKey = parsedMarkdownCache.keys().next().value;
    if (oldestKey === undefined) break;
    parsedMarkdownCache.delete(oldestKey);
  }
  return chunks;
}

export type {
  MarkdownCodeHighlighter,
  MarkdownHighlightedToken,
  NativeMarkdownTextStyle,
  SelectableMarkdownSkill,
  SelectableMarkdownTextProps,
} from "./SelectableMarkdownText.types";

export function hasNativeSelectableMarkdownText(): boolean {
  return true;
}

export const SelectableMarkdownText = memo(function SelectableMarkdownText({
  markdown,
  skills = EMPTY_SKILLS,
  textStyle,
  highlightCode,
  marginTop = 0,
  marginBottom = 0,
}: SelectableMarkdownTextProps) {
  const chunks = useMemo(() => parseMarkdownChunksCached(markdown, skills), [markdown, skills]);

  return (
    <View style={{ width: "100%", marginTop, marginBottom }}>
      {chunks.map((chunk, index) => {
        const content =
          chunk.kind === "rich" ? (
            <NativeMarkdownBlock
              node={chunk.node}
              textStyle={textStyle}
              highlightCode={highlightCode}
            />
          ) : (
            <NativeMarkdownSelectableText runs={chunk.runs} textStyle={textStyle} />
          );

        return (
          <View
            key={chunk.key}
            style={{ paddingTop: nativeMarkdownChunkSpacing(chunks[index - 1], chunk) }}
          >
            {content}
          </View>
        );
      })}
    </View>
  );
});
