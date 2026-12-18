import "../../index.css";

import { MessageId } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { render } from "vitest-browser-react";
import { MessagesTimeline } from "./MessagesTimeline";
import { buildProps } from "./MessagesTimeline.fixtures";

vi.mock("../../assets/assetUrls", async (original) => ({
  ...(await original<typeof import("../../assets/assetUrls")>()),
  useAssetUrl: (_: unknown, resource: { path: string }) => {
    const height = resource.path.endsWith("3.png") ? 1760 : 705;
    return (
      "data:image/svg+xml," +
      encodeURIComponent(
        `<svg xmlns="http://www.w3.org/2000/svg" width="1440" height="${height}"/>`,
      )
    );
  },
}));

const frame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

// Exercise the real virtualizer. A mock list cannot detect loss of the scroll anchor.
it("keeps screenshots mounted at the bottom and while reading when thread activity changes callbacks", async () => {
  await page.viewport(1200, 900);
  const props = buildProps();
  const createdAt = new Date().toISOString();
  const screenshots = Array.from(
    { length: 4 },
    (_, i) => `### Example ${i}\n\n![Shot ${i}](</C:/shots/${i}.png>)`,
  ).join("\n\n");
  const entries = [screenshots, "Please review this.", "Current reply"].map((text, i) => ({
    id: "entry-" + i,
    kind: "message" as const,
    createdAt,
    message: {
      id: MessageId.make("message-" + i),
      role: i === 1 ? ("user" as const) : ("assistant" as const),
      attachments:
        i === 1
          ? [
              {
                id: "upload-1",
                type: "image" as const,
                name: "Uploaded shot",
                mimeType: "image/svg+xml",
                sizeBytes: 100,
                previewUrl:
                  "data:image/svg+xml," +
                  encodeURIComponent(
                    '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="480"/>',
                  ),
              },
            ]
          : [],
      text,
      createdAt,
      streaming: false,
    },
  }));
  const draw = () => (
    <div style={{ height: 700 }}>
      <MessagesTimeline
        {...props}
        isWorking
        activeTurnInProgress
        activeTurnStartedAt={createdAt}
        timelineEntries={entries}
        onOpenThread={vi.fn()}
        onOpenMessageThread={vi.fn()}
      />
    </div>
  );
  const screen = await render(draw());
  try {
    const scroller = document.querySelector<HTMLElement>(".scrollbar-gutter-both")!;
    const gap = () => scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop;
    const images = () =>
      Array.from(
        scroller.querySelectorAll<HTMLImageElement>('img[alt^="Shot"], img[alt="Uploaded shot"]'),
      );
    await vi.waitFor(() => expect(images().filter((img) => img.naturalWidth > 0)).toHaveLength(5));
    await frame();
    await frame();
    for (const offset of [0, 650]) {
      scroller.scrollTop = scroller.scrollHeight - scroller.clientHeight - offset;
      await vi.waitFor(() => expect(Math.abs(gap() - offset)).toBeLessThan(1));
      await frame();
      await frame();
      const before = images();
      expect(before).toHaveLength(5);
      await screen.rerender(draw());
      expect(before.every((img) => img.isConnected)).toBe(true);
      for (let i = 0; i < 4; i++) {
        await frame();
        expect(Math.abs(gap() - offset)).toBeLessThan(1);
      }
    }
  } finally {
    await screen.unmount();
  }
});
