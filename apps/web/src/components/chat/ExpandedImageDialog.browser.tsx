import "../../index.css";

import { page } from "vite-plus/test/browser";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { render } from "vitest-browser-react";

import { ExpandedImageDialog } from "./ExpandedImageDialog";

function makeImage(width: number, height: number): string {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "#1e293b";
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = "#e2e8f0";
  ctx.font = "48px sans-serif";
  for (let y = 80; y < height; y += 120) ctx.fillText(`Row ${y}`, 40, y);
  ctx.strokeStyle = "#f43f5e";
  ctx.lineWidth = 8;
  ctx.strokeRect(4, 4, width - 8, height - 8);
  return canvas.toDataURL("image/png");
}

function mountComposer(heightPx: number) {
  const form = document.createElement("form");
  form.dataset.chatComposerForm = "true";
  form.style.cssText = `position:fixed;left:10%;right:10%;bottom:0;height:${heightPx}px;background:#334155`;
  const input = document.createElement("textarea");
  input.setAttribute("aria-label", "composer");
  form.append(input);
  document.body.append(form);
  return form;
}

async function waitForLoaded(img: HTMLImageElement) {
  await vi.waitFor(() => expect(img.style.width).not.toBe(""));
}

describe("ExpandedImageDialog", () => {
  afterEach(() => {
    document.querySelectorAll("[data-chat-composer-form]").forEach((n) => n.remove());
  });

  it("fits a tall screenshot above the composer, zooms on click, closes on backdrop", async () => {
    await page.viewport(1280, 800);
    mountComposer(160);
    const onClose = vi.fn();
    const screen = await render(
      <ExpandedImageDialog
        preview={{ images: [{ src: makeImage(1600, 2400), name: "tall.png" }], index: 0 }}
        onClose={onClose}
      />,
    );
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    const img = dialog.querySelector("img")!;
    await waitForLoaded(img);

    const dialogRect = dialog.getBoundingClientRect();
    // Stops above the composer (top at 640) with a small gap.
    expect(dialogRect.bottom).toBeLessThanOrEqual(640);
    expect(dialogRect.bottom).toBeGreaterThan(600);
    const imgRect = img.getBoundingClientRect();
    expect(imgRect.top).toBeGreaterThanOrEqual(dialogRect.top);
    expect(imgRect.bottom).toBeLessThanOrEqual(dialogRect.bottom);

    // Click on the picture zooms in.
    await page.elementLocator(img).click();
    await vi.waitFor(() => expect(img.style.transform).not.toContain("scale(1)"));
    expect(onClose).not.toHaveBeenCalled();

    // The composer is still usable while the picture is open.
    await page.getByLabelText("composer").fill("hello");
    expect(onClose).not.toHaveBeenCalled();

    // Tap on the dark area closes.
    const stage = img.parentElement!;
    const stageRect = stage.getBoundingClientRect();
    await page.elementLocator(stage).click({ position: { x: 4, y: stageRect.height - 4 } });
    // Zoomed picture may cover the corner; reset first and try again if needed.
    if (onClose.mock.calls.length === 0) {
      await page.getByRole("button", { name: "Fit to screen" }).first().click();
      await page.elementLocator(stage).click({ position: { x: 4, y: stageRect.height - 4 } });
    }
    expect(onClose).toHaveBeenCalled();

    // Close button is outside the picture.
    const close = page.getByRole("button", { name: "Close image preview" }).element();
    const closeRect = close.getBoundingClientRect();
    expect(closeRect.bottom).toBeLessThanOrEqual(stageRect.top + 1);
    await screen.unmount();
  });

  it("fits on a phone-sized screen", async () => {
    await page.viewport(390, 844);
    mountComposer(120);
    const screen = await render(
      <ExpandedImageDialog
        preview={{ images: [{ src: makeImage(1573, 1025), name: "wide.png" }], index: 0 }}
        onClose={() => {}}
      />,
    );
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    const img = dialog.querySelector("img")!;
    await waitForLoaded(img);
    const imgRect = img.getBoundingClientRect();
    expect(imgRect.left).toBeGreaterThanOrEqual(0);
    expect(imgRect.right).toBeLessThanOrEqual(390);
    await screen.unmount();
  });
});
