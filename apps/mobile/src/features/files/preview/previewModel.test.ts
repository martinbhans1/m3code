import { describe, expect, it } from "vite-plus/test";

import { buildThreadAttachmentNavigation } from "../../../lib/routes";
import {
  attachmentCountLabel,
  attachmentShowsInline,
  cacheFileExtension,
  joinWorkspacePath,
  looksBinary,
  parseByteSizeParam,
  previewOffersSourceToggle,
  previewReadsText,
} from "./previewModel";

describe("attachmentShowsInline", () => {
  it("draws pictures the phone decodes itself inline", () => {
    expect(attachmentShowsInline({ type: "image", name: "a.png", mimeType: "image/png" })).toBe(
      true,
    );
    expect(attachmentShowsInline({ type: "image", name: "shot", mimeType: "image/jpeg" })).toBe(
      true,
    );
  });

  it("gives files and photos the phone cannot draw inline a chip instead", () => {
    expect(
      attachmentShowsInline({ type: "file", name: "report.pdf", mimeType: "application/pdf" }),
    ).toBe(false);
    expect(
      attachmentShowsInline({ type: "image", name: "IMG_1.HEIC", mimeType: "image/heic" }),
    ).toBe(false);
    expect(
      attachmentShowsInline({ type: "image", name: "scan.tiff", mimeType: "image/tiff" }),
    ).toBe(false);
    // A picture sent as a plain file still opens through the chip.
    expect(attachmentShowsInline({ type: "file", name: "a.png", mimeType: "image/png" })).toBe(
      false,
    );
  });

  it("labels queued attachments without assuming they are images", () => {
    expect(attachmentCountLabel(1)).toBe("1 attachment");
    expect(attachmentCountLabel(3)).toBe("3 attachments");
  });
});

describe("buildThreadAttachmentNavigation", () => {
  it("passes what the preview needs to name and fetch the file", () => {
    expect(
      buildThreadAttachmentNavigation(
        { environmentId: "env-1" as never, threadId: "thread-1" as never },
        {
          id: "att-1",
          name: "Q3 numbers.xlsx",
          mimeType: "application/vnd.ms-excel",
          sizeBytes: 2048,
        },
      ),
    ).toEqual({
      pathname: "/threads/[environmentId]/[threadId]/attachment",
      params: {
        environmentId: "env-1",
        threadId: "thread-1",
        id: "att-1",
        name: "Q3 numbers.xlsx",
        mime: "application/vnd.ms-excel",
        size: "2048",
      },
    });
  });

  it("reads the size back from the route", () => {
    expect(parseByteSizeParam("2048")).toBe(2048);
    expect(parseByteSizeParam("-1")).toBeNull();
    expect(parseByteSizeParam("abc")).toBeNull();
    expect(parseByteSizeParam(undefined)).toBeNull();
  });
});

describe("joinWorkspacePath", () => {
  it("joins with the folder's own separator", () => {
    expect(joinWorkspacePath("C:\\repo\\", "docs/report.pdf")).toBe("C:\\repo\\docs\\report.pdf");
    expect(joinWorkspacePath("/home/me/repo", "./site/index.html")).toBe(
      "/home/me/repo/site/index.html",
    );
    expect(joinWorkspacePath("/home/me/repo", "")).toBe("/home/me/repo");
  });
});

describe("file content checks", () => {
  it("spots binary content by its NUL bytes", () => {
    expect(looksBinary(new Uint8Array([104, 105, 10]))).toBe(false);
    expect(looksBinary(new Uint8Array([0x89, 0x50, 0x00, 0x47]))).toBe(true);
  });

  it("decides which kinds read text and which offer a source switch", () => {
    expect(previewReadsText("html")).toBe(true);
    expect(previewReadsText("xlsx")).toBe(false);
    expect(previewOffersSourceToggle("mermaid")).toBe(true);
    expect(previewOffersSourceToggle("docx")).toBe(false);
  });

  it("keeps a file's extension for the cache copy", () => {
    expect(cacheFileExtension("IMG_0001.HEIC", "bin")).toBe("heic");
    expect(cacheFileExtension("noext", "bin")).toBe("bin");
  });
});
