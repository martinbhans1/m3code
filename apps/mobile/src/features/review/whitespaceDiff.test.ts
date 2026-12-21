import { expect, it } from "vite-plus/test";
import { buildReviewParsedDiff } from "./reviewModel";
import { ignoreWhitespaceChanges } from "./whitespaceDiff";
const patch = (before: string, after: string) =>
  `diff --git a/a.ts b/a.ts\nindex 1234567..2345678 100644\n--- a/a.ts\n+++ b/a.ts\n@@ -1 +1 @@\n-${before}\n+${after}\n`;
it("hides a pure whitespace replacement", () => {
  const parsed = buildReviewParsedDiff(patch("const a = 1;", "  const a=1;"), "whitespace-test");
  const result = ignoreWhitespaceChanges(parsed);
  expect(result.kind).toBe("files");
  if (result.kind === "files") {
    expect(result.additions).toBe(0);
    expect(result.deletions).toBe(0);
    expect(result.fileCount).toBe(result.files.length);
  }
});
it("preserves meaningful changes and their line IDs", () => {
  const parsed = buildReviewParsedDiff(patch("const a = 1;", "const a = 2;"), "content-test");
  const result = ignoreWhitespaceChanges(parsed);
  expect(result).toEqual(parsed);
});
it("leaves empty and unparsed diffs alone", () => {
  const empty = { kind: "empty" as const };
  expect(ignoreWhitespaceChanges(empty)).toBe(empty);
});
