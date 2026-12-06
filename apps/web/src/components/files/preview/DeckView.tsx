import { LegendList } from "@legendapp/list/react";
import type { DeckModel, SlideModel } from "@t3tools/shared/filePreview/slides";

import { DocBlockList } from "./DocumentBlocks";
import { PreviewNotice } from "./PreviewChrome";

/**
 * PowerPoint and OpenDocument presentations as an outline: one card per slide
 * with its title, text, tables, pictures and speaker notes.
 */
export default function DeckView({ deck }: { deck: DeckModel }) {
  if (deck.slides.length === 0)
    return <PreviewNotice>This presentation has no slides.</PreviewNotice>;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PreviewNotice>
        {deck.slides.length.toLocaleString()} {deck.slides.length === 1 ? "slide" : "slides"} —
        shown as an outline of each slide's content, not its layout.
      </PreviewNotice>
      <LegendList<SlideModel>
        data={deck.slides}
        keyExtractor={(slide) => String(slide.number)}
        estimatedItemSize={320}
        drawDistance={1200}
        recycleItems={false}
        className="min-h-0 flex-1"
        style={{ flex: 1, minHeight: 0 }}
        renderItem={({ item }) => <SlideCard slide={item} />}
        ListFooterComponent={<div className="h-6" />}
      />
    </div>
  );
}

function SlideCard({ slide }: { slide: SlideModel }) {
  return (
    <section
      aria-label={`Slide ${slide.number}`}
      className="mx-auto mt-4 w-[calc(100%-2rem)] max-w-3xl rounded-lg border border-border bg-card shadow-xs"
    >
      <header className="flex items-baseline gap-2 border-b border-border/60 px-4 py-2">
        <span className="text-xs text-muted-foreground tabular-nums">{slide.number}</span>
        <h3 className="min-w-0 flex-1 truncate text-sm font-semibold">
          {slide.title ?? <span className="font-normal text-muted-foreground">Untitled slide</span>}
        </h3>
        {slide.hidden ? <span className="text-[11px] text-muted-foreground">Hidden</span> : null}
      </header>
      <div className="min-h-24 px-4 py-2 text-sm">
        {slide.blocks.length > 0 ? (
          <DocBlockList blocks={slide.blocks} />
        ) : (
          <p className="py-6 text-center text-xs text-muted-foreground">No text on this slide.</p>
        )}
      </div>
      {slide.notes ? (
        <details className="border-t border-border/60 px-4 py-2 text-xs text-muted-foreground">
          <summary className="cursor-pointer select-none">Speaker notes</summary>
          <p className="mt-1.5 whitespace-pre-wrap">{slide.notes}</p>
        </details>
      ) : null}
    </section>
  );
}
