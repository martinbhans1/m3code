import { LegendList } from "@legendapp/list/react";
import { decodeText } from "@t3tools/shared/filePreview/bytes";
import { useMemo } from "react";

import ChatMarkdown from "~/components/ChatMarkdown";

import { PreviewNotice } from "./PreviewChrome";

/** Lines beyond this are not shown; the file is still readable in its source. */
const MAX_LINES = 200_000;

/**
 * Text and Markdown that arrive as raw bytes: files inside an archive and chat
 * attachments. Workspace files use the editor-backed viewer instead.
 */
export default function TextView({
  bytes,
  markdown,
  cwd,
}: {
  bytes: Uint8Array;
  markdown: boolean;
  cwd: string | undefined;
}) {
  const text = useMemo(() => decodeText(bytes), [bytes]);
  const lines = useMemo(() => {
    if (markdown) return [];
    const all = text.split(/\r\n|\r|\n/);
    return all.length > MAX_LINES ? all.slice(0, MAX_LINES) : all;
  }, [markdown, text]);

  if (bytes.includes(0) && !markdown) {
    return <PreviewNotice>This file is binary, so there is no text to show.</PreviewNotice>;
  }
  if (markdown) {
    return (
      <div className="min-h-0 flex-1 overflow-auto">
        <div className="mx-auto max-w-4xl px-6 py-4">
          <ChatMarkdown text={text} cwd={cwd} />
        </div>
      </div>
    );
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {lines.length === MAX_LINES ? (
        <PreviewNotice tone="warning">
          Showing the first {MAX_LINES.toLocaleString()} lines.
        </PreviewNotice>
      ) : null}
      <LegendList<string>
        data={lines}
        keyExtractor={(_, index) => String(index)}
        estimatedItemSize={18}
        drawDistance={800}
        className="min-h-0 flex-1 py-2 font-mono text-xs"
        style={{ flex: 1, minHeight: 0 }}
        renderItem={({ item, index }) => (
          <div className="flex min-h-[18px] leading-[18px]">
            <span className="w-14 shrink-0 pr-3 text-right text-muted-foreground/60 tabular-nums select-none">
              {index + 1}
            </span>
            <span className="min-w-0 flex-1 pr-3 break-all whitespace-pre-wrap">{item}</span>
          </div>
        )}
      />
    </div>
  );
}
