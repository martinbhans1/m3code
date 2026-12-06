/** Clipboard writes beyond plain text: an HTML flavor alongside the text, or a PNG. */

export function canWriteClipboardItems(): boolean {
  return (
    typeof navigator !== "undefined" &&
    typeof ClipboardItem !== "undefined" &&
    typeof navigator.clipboard?.write === "function"
  );
}

/** Writes text with an HTML flavor for rich editors, falling back to the text alone. */
export async function writeClipboardTextAndHtml(text: string, html: string): Promise<void> {
  if (typeof navigator === "undefined" || navigator.clipboard == null) {
    throw new Error("The clipboard is unavailable.");
  }
  if (canWriteClipboardItems()) {
    try {
      await navigator.clipboard.write([
        new ClipboardItem({
          "text/plain": new Blob([text], { type: "text/plain" }),
          "text/html": new Blob([html], { type: "text/html" }),
        }),
      ]);
      return;
    } catch {
      // Some targets refuse HTML; the text alone still pastes correctly.
    }
  }
  await navigator.clipboard.writeText(text);
}

/**
 * Takes a factory so the clipboard write starts inside the click while the
 * image is still being made: Safari rejects a write that starts after an await.
 */
export async function writeClipboardPng(png: () => Promise<Blob>): Promise<void> {
  if (!canWriteClipboardItems()) throw new Error("This browser cannot copy images.");
  const image = png();
  // The clipboard can refuse before it reads the image; that rejection reports the failure.
  void image.catch(() => undefined);
  await navigator.clipboard.write([new ClipboardItem({ "image/png": image })]);
}
