import type { DocBlock } from "@t3tools/shared/filePreview/documentModel";

const BULLETS = ["•", "◦", "▪"];

/**
 * The marker drawn before each list paragraph ("1.", "2.", "•", "◦"), or null
 * for blocks that are not list items. Numbering continues across a run of list
 * paragraphs, restarts after anything that is not a list item, and nested
 * levels restart whenever their parent level moves on.
 */
export function documentListMarkers(blocks: ReadonlyArray<DocBlock>): Array<string | null> {
  const markers: Array<string | null> = [];
  const counters: number[] = [];
  for (const block of blocks) {
    if (block.type !== "paragraph" || !block.list) {
      counters.length = 0;
      markers.push(null);
      continue;
    }
    const depth = Math.max(0, Math.min(8, Math.floor(block.list.depth)));
    // Leaving deeper levels resets their counts; entering a new level starts it at zero.
    counters.length = depth + 1;
    for (let level = 0; level <= depth; level += 1) counters[level] ??= 0;
    if (block.list.ordered) {
      counters[depth] = counters[depth]! + 1;
      markers.push(`${counters[depth]}.`);
    } else {
      markers.push(BULLETS[depth % BULLETS.length]!);
    }
  }
  return markers;
}
