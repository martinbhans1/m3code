import "../../index.css";

import { EnvironmentId, ThreadId, type EnvironmentApi } from "@t3tools/contracts";
import { bytesToBase64 } from "@t3tools/shared/filePreview/bytes";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { render } from "vitest-browser-react";

const { readFileMock, readFileBytesMock } = vi.hoisted(() => ({
  readFileMock: vi.fn(),
  readFileBytesMock: vi.fn(),
}));

vi.mock("@pierre/diffs/react", async (importOriginal) => {
  const original = await importOriginal<typeof import("@pierre/diffs/react")>();
  return {
    ...original,
    File: (props: Parameters<typeof original.File>[0]) => (
      <original.File {...props} disableWorkerPool />
    ),
  };
});

import FilePreviewPanel from "./FilePreviewPanel";
import {
  __resetEnvironmentApiOverridesForTests,
  __setEnvironmentApiOverrideForTests,
} from "~/environmentApi";
import { AppAtomRegistryProvider, resetAppAtomRegistryForTests } from "~/rpc/atomRegistry";

const environmentId = EnvironmentId.make("rich-preview-test");
const threadRef = { environmentId, threadId: ThreadId.make("rich-preview-thread") };
const encoder = new TextEncoder();

// --- Fixture builders: an uncompressed ZIP and a one-page PDF, built by hand
// so the test needs no packaging library.

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = CRC_TABLE[(crc ^ byte) & 0xff]! ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function storedZip(files: Record<string, string>): Uint8Array {
  const parts: number[] = [];
  const central: number[] = [];
  const u16 = (target: number[], value: number) => target.push(value & 0xff, (value >>> 8) & 0xff);
  const u32 = (target: number[], value: number) => {
    u16(target, value & 0xffff);
    u16(target, value >>> 16);
  };
  let count = 0;
  for (const [name, text] of Object.entries(files)) {
    const nameBytes = encoder.encode(name);
    const data = encoder.encode(text);
    const crc = crc32(data);
    const offset = parts.length;
    u32(parts, 0x04034b50);
    for (const value of [20, 0, 0, 0, 0x21]) u16(parts, value);
    u32(parts, crc);
    u32(parts, data.length);
    u32(parts, data.length);
    u16(parts, nameBytes.length);
    u16(parts, 0);
    parts.push(...nameBytes, ...data);
    u32(central, 0x02014b50);
    for (const value of [20, 20, 0, 0, 0, 0x21]) u16(central, value);
    u32(central, crc);
    u32(central, data.length);
    u32(central, data.length);
    for (const value of [nameBytes.length, 0, 0, 0, 0]) u16(central, value);
    u32(central, 0);
    u32(central, offset);
    central.push(...nameBytes);
    count += 1;
  }
  const centralOffset = parts.length;
  const end: number[] = [];
  u32(end, 0x06054b50);
  for (const value of [0, 0, count, count]) u16(end, value);
  u32(end, central.length);
  u32(end, centralOffset);
  u16(end, 0);
  return Uint8Array.from([...parts, ...central, ...end]);
}

function onePagePdf(): Uint8Array {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Contents 4 0 R >>",
    "<< /Length 27 >>\nstream\n0 0 1 rg 20 20 160 160 re f\nendstream",
  ];
  let body = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((object, index) => {
    offsets.push(body.length);
    body += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xref = body.length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) body += `${String(offset).padStart(10, "0")} 00000 n \n`;
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return encoder.encode(body);
}

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const CSV = "name,qty\napple,3\npear,5\n";
const FIXTURES: Record<string, Uint8Array> = {
  "data.csv": encoder.encode(CSV),
  "report.docx": storedZip({
    "word/document.xml": `<w:document ${W}><w:body><w:p><w:r><w:t>Quarterly report body</w:t></w:r></w:p></w:body></w:document>`,
  }),
  "bundle.zip": storedZip({ "notes/readme.md": "# Inside the archive\n\nHello." }),
  "page.html": encoder.encode("<!doctype html><h1>Static page</h1>"),
  "doc.pdf": onePagePdf(),
};

function panel(relativePath: string) {
  return (
    <AppAtomRegistryProvider>
      {/* Narrower than the test browser's viewport, so every row is clickable. */}
      <div style={{ display: "flex", height: 600, width: 400 }}>
        <FilePreviewPanel
          environmentId={environmentId}
          cwd="/repo"
          projectName="repo"
          relativePath={relativePath}
          threadRef={threadRef}
          composerDraftTarget={threadRef}
          keybindings={[]}
          availableEditors={[]}
          revealLine={null}
          revealRequestId={1}
          onOpenFile={() => {}}
          onPendingChange={() => {}}
        />
      </div>
    </AppAtomRegistryProvider>
  );
}

describe("rich file previews in the file panel", () => {
  beforeEach(() => {
    resetAppAtomRegistryForTests();
    __setEnvironmentApiOverrideForTests(environmentId, {
      projects: { readFile: readFileMock, readFileBytes: readFileBytesMock },
    } as unknown as EnvironmentApi);
    localStorage.setItem("t3code.fileExplorerOpen", "false");
    readFileBytesMock.mockImplementation(async ({ relativePath }: { relativePath: string }) => {
      const bytes = FIXTURES[relativePath];
      if (!bytes) throw new Error(`No fixture for ${relativePath}`);
      return { relativePath, byteLength: bytes.length, base64: bytesToBase64(bytes) };
    });
    readFileMock.mockImplementation(async ({ relativePath }: { relativePath: string }) => ({
      relativePath,
      contents: CSV,
      byteLength: CSV.length,
      truncated: false,
    }));
  });
  afterEach(() => {
    vi.clearAllMocks();
    __resetEnvironmentApiOverridesForTests();
    localStorage.clear();
  });

  it("shows a CSV as a table, and its source on request", async () => {
    const screen = await render(panel("data.csv"));
    try {
      await expect.element(page.getByText("apple")).toBeVisible();
      await expect.element(page.getByText("qty")).toBeVisible();
      expect(readFileMock).not.toHaveBeenCalled();

      // Drag a column edge 80px to the right: the column widens by as much.
      const header = document.querySelector<HTMLElement>('[role="columnheader"][title="qty"]')!;
      const before = header.getBoundingClientRect().width;
      const handle = header.querySelector<HTMLElement>('[role="separator"]')!;
      const start = handle.getBoundingClientRect();
      const pointer = { bubbles: true, clientX: start.x, clientY: start.y, pointerId: 1 };
      handle.dispatchEvent(new PointerEvent("pointerdown", pointer));
      window.dispatchEvent(new PointerEvent("pointermove", { ...pointer, clientX: start.x + 80 }));
      window.dispatchEvent(new PointerEvent("pointerup", pointer));
      await vi.waitFor(() =>
        expect(
          document
            .querySelector<HTMLElement>('[role="columnheader"][title="qty"]')!
            .getBoundingClientRect().width,
        ).toBe(before + 80),
      );

      await page.getByRole("button", { name: "Show source", exact: true }).click();
      await vi.waitFor(() => expect(readFileMock).toHaveBeenCalled());
    } finally {
      await screen.unmount();
    }
  });

  it("reads a Word document in the preview worker", async () => {
    const screen = await render(panel("report.docx"));
    try {
      await expect.element(page.getByText("Quarterly report body")).toBeVisible();
    } finally {
      await screen.unmount();
    }
  });

  it("browses a ZIP archive and previews a file inside it", async () => {
    const screen = await render(panel("bundle.zip"));
    try {
      await page.getByRole("button", { name: /notes/ }).click();
      await page.getByRole("button", { name: /readme\.md/ }).click();
      await expect.element(page.getByRole("heading", { name: "Inside the archive" })).toBeVisible();
    } finally {
      await screen.unmount();
    }
  });

  it("shows a web page with scripts off when no signed URL is available", async () => {
    const screen = await render(panel("page.html"));
    try {
      await expect.element(page.getByText(/Scripts are off/)).toBeVisible();
      const frame = document.querySelector("iframe");
      expect(frame?.getAttribute("sandbox")).toBe("");
      expect(frame?.getAttribute("srcdoc")).toContain("Static page");
    } finally {
      await screen.unmount();
    }
  });

  it("draws a PDF with pdf.js", async () => {
    const screen = await render(panel("doc.pdf"));
    try {
      await expect.element(page.getByText("1 page")).toBeVisible();
      await expect.element(page.getByLabelText("Page 1")).toBeInTheDocument();
    } finally {
      await screen.unmount();
    }
  });
});
