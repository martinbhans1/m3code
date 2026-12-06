import type { DocBlock, DocImage, DocInline } from "@t3tools/shared/filePreview/documentModel";
import { memo, useEffect, useMemo, useState } from "react";

import { cn } from "~/lib/utils";

/**
 * DOM rendering of the shared document model (Word, OpenDocument, RTF, EPUB
 * and slide bodies). Content is never interpreted as HTML: text is text, and
 * only http(s)/mailto links survive parsing.
 */

/** An object URL for an embedded picture, released when the view unmounts. */
export function useImageObjectUrl(
  image: { readonly mimeType: string; readonly data: Uint8Array } | null,
) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!image) return;
    const objectUrl = URL.createObjectURL(
      new Blob([image.data as Uint8Array<ArrayBuffer>], { type: image.mimeType }),
    );
    setUrl(objectUrl);
    return () => {
      URL.revokeObjectURL(objectUrl);
      setUrl(null);
    };
  }, [image]);
  return url;
}

export const DocImageView = memo(function DocImageView({
  image,
  className,
}: {
  image: DocImage;
  className?: string;
}) {
  const url = useImageObjectUrl(image);
  return (
    <figure className={cn("my-3 flex justify-center", className)}>
      {url ? (
        <img
          src={url}
          alt={image.alt ?? ""}
          loading="lazy"
          className="max-h-[70vh] max-w-full rounded-sm object-contain"
        />
      ) : (
        <div className="h-24 w-full max-w-md animate-pulse rounded-sm bg-muted" />
      )}
    </figure>
  );
});

function InlineView({ inline }: { inline: DocInline }) {
  let content: React.ReactNode = inline.text;
  if (inline.code)
    content = <code className="rounded bg-muted px-1 font-mono text-[0.9em]">{content}</code>;
  if (inline.superscript) content = <sup>{content}</sup>;
  if (inline.subscript) content = <sub>{content}</sub>;
  const className = cn(
    inline.bold && "font-semibold",
    inline.italic && "italic",
    inline.underline && "underline",
    inline.strike && "line-through",
  );
  if (inline.href) {
    return (
      <a
        href={inline.href}
        target="_blank"
        rel="noreferrer noopener"
        className={cn(className, "text-primary underline underline-offset-2")}
      >
        {content}
      </a>
    );
  }
  return className ? <span className={className}>{content}</span> : <>{content}</>;
}

export function Inlines({ inlines }: { inlines: ReadonlyArray<DocInline> }) {
  return (
    <>
      {inlines.map((inline, index) => (
        // oxlint-disable-next-line react/no-array-index-key -- runs have no identity beyond position
        <InlineView key={index} inline={inline} />
      ))}
    </>
  );
}

const HEADING_CLASSES = [
  "text-2xl font-semibold mt-6 mb-3",
  "text-xl font-semibold mt-5 mb-2.5",
  "text-lg font-semibold mt-4 mb-2",
  "text-base font-semibold mt-4 mb-2",
  "text-sm font-semibold mt-3 mb-1.5",
  "text-sm font-medium mt-3 mb-1.5 text-muted-foreground",
];

export const DocBlockView = memo(function DocBlockView({
  block,
  listNumber,
}: {
  block: DocBlock;
  /** 1-based position among consecutive ordered items at the same depth. */
  listNumber?: number | undefined;
}) {
  switch (block.type) {
    case "heading":
      return (
        <div
          role="heading"
          aria-level={block.level}
          className={cn("whitespace-pre-wrap break-words", HEADING_CLASSES[block.level - 1])}
        >
          <Inlines inlines={block.inlines} />
        </div>
      );
    case "paragraph": {
      const body = (
        <p
          className={cn(
            "my-1.5 min-h-[1lh] whitespace-pre-wrap break-words leading-relaxed",
            block.align === "center" && "text-center",
            block.align === "right" && "text-right",
            block.quote && "border-l-2 border-border pl-3 text-muted-foreground italic",
          )}
        >
          <Inlines inlines={block.inlines} />
        </p>
      );
      if (!block.list) return body;
      return (
        <div className="flex gap-2" style={{ paddingLeft: `${block.list.depth * 1.25 + 0.25}rem` }}>
          <span className="my-1.5 min-w-4 shrink-0 text-right text-muted-foreground tabular-nums select-none">
            {block.list.ordered ? `${listNumber ?? 1}.` : "•"}
          </span>
          <div className="min-w-0 flex-1">{body}</div>
        </div>
      );
    }
    case "table":
      return (
        <div className="my-3 overflow-x-auto">
          <table className="border-collapse text-sm">
            <tbody>
              {block.rows.map((row, rowIndex) => (
                // oxlint-disable-next-line react/no-array-index-key -- table rows have no identity beyond position
                <tr key={rowIndex}>
                  {row.map((cell, cellIndex) => {
                    const Cell = cell.header ? "th" : "td";
                    return (
                      <Cell
                        // oxlint-disable-next-line react/no-array-index-key -- cells have no identity beyond position
                        key={cellIndex}
                        colSpan={cell.colSpan}
                        className={cn(
                          "border border-border px-2 py-1 text-left align-top",
                          cell.header && "bg-muted/50 font-semibold",
                        )}
                      >
                        <DocBlockList blocks={cell.blocks} />
                      </Cell>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    case "image":
      return <DocImageView image={block.image} />;
    case "code":
      return (
        <pre className="my-3 overflow-x-auto rounded-md bg-muted px-3 py-2 font-mono text-xs leading-relaxed">
          {block.text}
        </pre>
      );
    case "rule":
      return <hr className="my-4 border-border" />;
    case "pageBreak":
      return (
        <div className="my-6 flex items-center gap-3 text-[10px] text-muted-foreground/60 uppercase tracking-wider select-none">
          <div className="h-px flex-1 bg-border" />
          Page break
          <div className="h-px flex-1 bg-border" />
        </div>
      );
  }
});

/** Ordered-list numbers for a run of blocks: consecutive ordered items count up per depth. */
export function listNumbers(blocks: ReadonlyArray<DocBlock>): ReadonlyArray<number | undefined> {
  const numbers: (number | undefined)[] = [];
  const counters: number[] = [];
  for (const block of blocks) {
    if (block.type === "paragraph" && block.list) {
      const { depth, ordered } = block.list;
      counters.length = depth + 1;
      counters[depth] = (counters[depth] ?? 0) + 1;
      numbers.push(ordered ? counters[depth] : undefined);
    } else {
      counters.length = 0;
      numbers.push(undefined);
    }
  }
  return numbers;
}

/** Non-virtualised block list, for table cells and slide bodies. */
export function DocBlockList({ blocks }: { blocks: ReadonlyArray<DocBlock> }) {
  const numbers = useMemo(() => listNumbers(blocks), [blocks]);
  return (
    <>
      {blocks.map((block, index) => (
        // oxlint-disable-next-line react/no-array-index-key -- blocks are positional and the list never reorders
        <DocBlockView key={index} block={block} listNumber={numbers[index]} />
      ))}
    </>
  );
}
