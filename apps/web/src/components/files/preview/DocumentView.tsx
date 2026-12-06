import { LegendList } from "@legendapp/list/react";
import type { DocBlock, DocModel } from "@t3tools/shared/filePreview/documentModel";
import { useMemo } from "react";

import { DocBlockView, listNumbers } from "./DocumentBlocks";
import { PreviewNotice } from "./PreviewChrome";

interface Row {
  readonly index: number;
  readonly block: DocBlock;
  readonly listNumber: number | undefined;
}

/** A Word, OpenDocument, RTF or EPUB document, virtualised so long books stay responsive. */
export default function DocumentView({ document }: { document: DocModel }) {
  const rows = useMemo<Row[]>(() => {
    const numbers = listNumbers(document.blocks);
    return document.blocks.map((block, index) => ({ index, block, listNumber: numbers[index] }));
  }, [document.blocks]);

  if (rows.length === 0) {
    return <PreviewNotice>This document has no text to show.</PreviewNotice>;
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {document.truncated ? (
        <PreviewNotice tone="warning">
          Showing the first {rows.length.toLocaleString()} parts of a longer document.
        </PreviewNotice>
      ) : null}
      <LegendList<Row>
        data={rows}
        keyExtractor={(row) => String(row.index)}
        estimatedItemSize={36}
        drawDistance={800}
        recycleItems={false}
        className="min-h-0 flex-1"
        style={{ flex: 1, minHeight: 0 }}
        ListHeaderComponent={
          document.title ? (
            <div className="mx-auto max-w-3xl px-8 pt-6 text-xs text-muted-foreground">
              {document.title}
            </div>
          ) : null
        }
        renderItem={({ item }) => (
          <div className="mx-auto max-w-3xl px-8 text-sm text-foreground first:pt-6">
            <DocBlockView block={item.block} listNumber={item.listNumber} />
          </div>
        )}
        ListFooterComponent={<div className="h-10" />}
      />
    </div>
  );
}
