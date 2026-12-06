import { strToU8, zipSync } from "fflate";
import { describe, expect, it } from "vite-plus/test";

import { base64ToBytes, bytesToBase64, decodeText, decodeUtf8, formatByteSize } from "./bytes.ts";
import { filePreviewKind, previewNeedsBytes } from "./kind.ts";
import { childElements, parseXml, textContent } from "./xml.ts";
import {
  buildZipTree,
  readZip,
  readZipEntry,
  readZipText,
  resolveZipPath,
  ZipError,
} from "./zip.ts";

describe("filePreviewKind", () => {
  it("classifies by extension, then MIME type", () => {
    expect(filePreviewKind("docs/report.DOCX")).toBe("docx");
    expect(filePreviewKind("a/b/data.tsv")).toBe("delimited");
    expect(filePreviewKind("photo.HEIC")).toBe("heic");
    expect(filePreviewKind("store.sqlite3")).toBe("sqlite");
    expect(filePreviewKind("flow.mmd")).toBe("mermaid");
    expect(filePreviewKind("upload", "application/pdf")).toBe("pdf");
    expect(filePreviewKind("upload", "image/x-whatever")).toBe("image");
    expect(filePreviewKind("src/index.ts")).toBe("text");
    expect(filePreviewKind(".env")).toBe("text");
  });

  it("knows which previews need the raw bytes", () => {
    expect(previewNeedsBytes("xlsx")).toBe(true);
    expect(previewNeedsBytes("delimited")).toBe(true);
    expect(previewNeedsBytes("markdown")).toBe(false);
    expect(previewNeedsBytes("text")).toBe(false);
  });
});

describe("bytes", () => {
  it("round-trips base64 without Buffer", () => {
    const bytes = new Uint8Array([0, 1, 2, 250, 251, 252, 253]);
    const encoded = bytesToBase64(bytes);
    expect(encoded).toBe(Buffer.from(bytes).toString("base64"));
    expect([...base64ToBytes(encoded)]).toEqual([...bytes]);
    expect([...base64ToBytes("AAEC-vv8_Q")]).toEqual([...bytes]);
  });

  it("decodes UTF-8 and UTF-16 text with byte-order marks", () => {
    expect(decodeUtf8(new Uint8Array([0xef, 0xbb, 0xbf, 0x68, 0xc3, 0xa9]))).toBe("hé");
    expect(decodeText(new Uint8Array([0xff, 0xfe, 0x68, 0x00, 0xe9, 0x00]))).toBe("hé");
  });

  it("formats sizes for people", () => {
    expect(formatByteSize(1)).toBe("1 byte");
    expect(formatByteSize(2048)).toBe("2.0 KB");
    expect(formatByteSize(25 * 1024 * 1024)).toBe("25 MB");
  });
});

describe("parseXml", () => {
  it("parses namespaced elements, attributes, entities and CDATA", () => {
    const root = parseXml(
      `<?xml version="1.0"?><w:doc a="1 &amp; 2"><w:t xml:space="preserve"> a &lt; b </w:t><![CDATA[<raw>]]><!-- skip --><w:br/></w:doc>`,
    );
    expect(root.name).toBe("w:doc");
    expect(root.attributes.a).toBe("1 & 2");
    expect(childElements(root, "t")).toHaveLength(1);
    expect(textContent(root)).toBe(" a < b <raw>");
  });

  it("tolerates HTML void elements and unclosed tags", () => {
    const root = parseXml("<html><body><p>one<br>two<img src='x.png'></p><p>three</body></html>", {
      html: true,
    });
    expect(textContent(root)).toBe("onetwothree");
  });
});

describe("zip", () => {
  const archiveBytes = zipSync({
    "readme.txt": strToU8("hello"),
    "src/main.ts": [strToU8("export {};\n".repeat(200)), { level: 9 }],
    "src/nested/deep.json": strToU8("{}"),
    "empty/": new Uint8Array(0),
  });

  it("lists entries from the central directory and inflates one", () => {
    const archive = readZip(archiveBytes);
    expect(archive.entries.map((entry) => entry.name).toSorted()).toEqual([
      "empty/",
      "readme.txt",
      "src/main.ts",
      "src/nested/deep.json",
    ]);
    const main = archive.byName.get("src/main.ts")!;
    expect(main.method).toBe(8);
    expect(readZipEntry(archive, main).length).toBe(2200);
    expect(readZipText(archive, "readme.txt")).toBe("hello");
  });

  it("refuses an entry whose output passes the limit", () => {
    const archive = readZip(archiveBytes);
    expect(() => readZipEntry(archive, archive.byName.get("src/main.ts")!, 100)).toThrow(ZipError);
  });

  it("builds a folder tree with sizes and folders first", () => {
    const tree = buildZipTree(readZip(archiveBytes).entries);
    expect(tree.children.map((child) => child.name)).toEqual(["empty", "src", "readme.txt"]);
    const src = tree.children[1]!;
    expect(src.fileCount).toBe(2);
    expect(src.size).toBe(2202);
  });

  it("rejects data that is not an archive", () => {
    expect(() => readZip(strToU8("not a zip at all, just some text"))).toThrow(ZipError);
  });

  it("resolves relative part paths", () => {
    expect(resolveZipPath("word/document.xml", "media/image1.png")).toBe("word/media/image1.png");
    expect(resolveZipPath("ppt/slides/slide1.xml", "../media/a.png")).toBe("ppt/media/a.png");
    expect(resolveZipPath("OEBPS/text/ch1.xhtml", "/OEBPS/img.png")).toBe("OEBPS/img.png");
  });
});
