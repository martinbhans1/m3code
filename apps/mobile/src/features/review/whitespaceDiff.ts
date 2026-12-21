import type { ReviewParsedDiff, ReviewRenderableRow } from "./reviewModel";
/** Hide only complete replacement blocks whose text is equal ignoring horizontal whitespace. */
export function ignoreWhitespaceChanges(diff: ReviewParsedDiff): ReviewParsedDiff {
  if (diff.kind !== "files") return diff;
  const files = diff.files
    .map((file) => {
      const rows: ReviewRenderableRow[] = [];
      let hidden = 0;
      for (let i = 0; i < file.rows.length; ) {
        const row = file.rows[i]!;
        if (row.kind !== "line" || row.change === "context") {
          rows.push(row);
          i++;
          continue;
        }
        const block: Extract<ReviewRenderableRow, { kind: "line" }>[] = [];
        while (i < file.rows.length) {
          const next = file.rows[i]!;
          if (next.kind !== "line" || next.change === "context") break;
          block.push(next);
          i++;
        }
        const removed = block.filter((r) => r.change === "delete");
        const added = block.filter((r) => r.change === "add");
        const equal =
          removed.length > 0 &&
          removed.length === added.length &&
          removed.every(
            (r, j) => r.content.replace(/[\t ]/g, "") === added[j]!.content.replace(/[\t ]/g, ""),
          );
        if (equal) {
          hidden += removed.length;
          rows.push(
            ...added.map((r, j) => ({
              ...r,
              change: "context" as const,
              oldLineNumber: removed[j]!.oldLineNumber,
              comparison: null,
            })),
          );
        } else rows.push(...block);
      }
      return {
        ...file,
        rows,
        additions: file.additions - hidden,
        deletions: file.deletions - hidden,
      };
    })
    .filter((f) => f.additions > 0 || f.deletions > 0 || f.changeType !== "change");
  return {
    ...diff,
    files,
    fileCount: files.length,
    additions: files.reduce((n, f) => n + f.additions, 0),
    deletions: files.reduce((n, f) => n + f.deletions, 0),
  };
}
