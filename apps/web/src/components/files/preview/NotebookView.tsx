import { LegendList } from "@legendapp/list/react";
import type {
  NotebookCell,
  NotebookModel,
  NotebookOutput,
} from "@t3tools/shared/filePreview/notebook";
import { useMemo } from "react";

import ChatMarkdown from "~/components/ChatMarkdown";
import { cn } from "~/lib/utils";

import { PreviewNotice } from "./PreviewChrome";

interface Row {
  readonly index: number;
  readonly cell: NotebookCell;
}

/** A Jupyter notebook: Markdown cells rendered, code cells highlighted, saved outputs below. */
export default function NotebookView({
  notebook,
  cwd,
}: {
  notebook: NotebookModel;
  cwd: string | undefined;
}) {
  const rows = useMemo(
    () => notebook.cells.map((cell, index) => ({ index, cell })),
    [notebook.cells],
  );
  if (rows.length === 0) return <PreviewNotice>This notebook has no cells.</PreviewNotice>;
  return (
    <LegendList<Row>
      data={rows}
      keyExtractor={(row) => String(row.index)}
      estimatedItemSize={120}
      drawDistance={1200}
      recycleItems={false}
      className="min-h-0 flex-1"
      style={{ flex: 1, minHeight: 0 }}
      renderItem={({ item }) => (
        <NotebookCellView cell={item.cell} language={notebook.language} cwd={cwd} />
      )}
      ListFooterComponent={<div className="h-8" />}
    />
  );
}

function NotebookCellView({
  cell,
  language,
  cwd,
}: {
  cell: NotebookCell;
  language: string;
  cwd: string | undefined;
}) {
  if (cell.kind === "markdown") {
    return (
      <div className="mx-auto max-w-4xl px-6 pt-3">
        <ChatMarkdown text={cell.source} cwd={cwd} className="pl-14" />
      </div>
    );
  }
  const fence = "`".repeat(Math.max(3, longestBacktickRun(cell.source) + 1));
  return (
    <div className="mx-auto flex max-w-4xl gap-2 px-6 pt-3">
      <div className="w-12 shrink-0 pt-2 text-right font-mono text-[11px] text-muted-foreground tabular-nums">
        {cell.kind === "code" ? `[${cell.executionCount ?? " "}]` : ""}
      </div>
      <div className="min-w-0 flex-1">
        {cell.source.trim() ? (
          <ChatMarkdown
            text={`${fence}${cell.kind === "code" ? language : "text"}\n${cell.source}\n${fence}`}
            cwd={cwd}
          />
        ) : null}
        {cell.outputs.map((output, index) => (
          // oxlint-disable-next-line react/no-array-index-key -- outputs are positional
          <NotebookOutputView key={index} output={output} cwd={cwd} />
        ))}
      </div>
    </div>
  );
}

function longestBacktickRun(text: string): number {
  let longest = 0;
  for (const match of text.matchAll(/`+/g)) longest = Math.max(longest, match[0].length);
  return longest;
}

function NotebookOutputView({ output, cwd }: { output: NotebookOutput; cwd: string | undefined }) {
  switch (output.kind) {
    case "text":
      return (
        <pre
          className={cn(
            "my-1 max-h-96 overflow-auto px-2 py-1 font-mono text-xs whitespace-pre-wrap",
            output.stream === "stderr" && "rounded bg-destructive/8 text-destructive",
          )}
        >
          {output.text}
        </pre>
      );
    case "image":
      return (
        <img
          alt="Cell output"
          src={`data:${output.mimeType};base64,${output.base64}`}
          className="my-2 max-w-full rounded-sm bg-white"
          loading="lazy"
        />
      );
    case "svg":
      return (
        <img
          alt="Cell output"
          src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(output.svg)}`}
          className="my-2 max-w-full rounded-sm bg-white"
          loading="lazy"
        />
      );
    case "markdown":
      return <ChatMarkdown text={output.markdown} cwd={cwd} className="my-1" />;
    case "error":
      return (
        <pre className="my-1 max-h-96 overflow-auto rounded bg-destructive/8 px-2 py-1 font-mono text-xs whitespace-pre-wrap text-destructive">
          {`${output.name}: ${output.message}`}
          {output.traceback ? `\n\n${output.traceback}` : ""}
        </pre>
      );
  }
}
