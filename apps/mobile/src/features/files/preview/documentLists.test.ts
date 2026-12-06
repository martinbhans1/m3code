import type { DocBlock } from "@t3tools/shared/filePreview/documentModel";
import { describe, expect, it } from "vite-plus/test";

import { documentListMarkers } from "./documentLists";

const item = (ordered: boolean, depth: number): DocBlock => ({
  type: "paragraph",
  inlines: [{ text: "x" }],
  list: { ordered, depth },
});
const text: DocBlock = { type: "paragraph", inlines: [{ text: "body" }] };

describe("documentListMarkers", () => {
  it("numbers ordered items and bullets unordered ones by depth", () => {
    expect(
      documentListMarkers([item(true, 0), item(true, 0), item(false, 1), item(false, 2)]),
    ).toEqual(["1.", "2.", "◦", "▪"]);
  });

  it("restarts nested numbering when the parent moves on, and continues the parent", () => {
    expect(
      documentListMarkers([
        item(true, 0),
        item(true, 1),
        item(true, 1),
        item(true, 0),
        item(true, 1),
      ]),
    ).toEqual(["1.", "1.", "2.", "2.", "1."]);
  });

  it("restarts after a block that is not a list item", () => {
    expect(documentListMarkers([item(true, 0), item(true, 0), text, item(true, 0)])).toEqual([
      "1.",
      "2.",
      null,
      "1.",
    ]);
  });
});
