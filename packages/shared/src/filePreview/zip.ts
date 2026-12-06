import { Inflate } from "fflate";

import { decodeUtf8 } from "./bytes.ts";

/**
 * A bounded ZIP reader shared by the archive preview and every ZIP-based
 * document format (Office Open XML, OpenDocument, EPUB). It reads the central
 * directory only, so listing a large archive costs nothing, and inflates one
 * entry at a time with hard limits against decompression bombs.
 */

export interface ZipEntry {
  /** Path inside the archive, always with forward slashes. */
  readonly name: string;
  readonly isDirectory: boolean;
  readonly compressedSize: number;
  readonly uncompressedSize: number;
  /** 0 = stored, 8 = deflate; anything else cannot be extracted here. */
  readonly method: number;
  readonly encrypted: boolean;
  /** Last-modified time as epoch milliseconds (local time as recorded), or null. */
  readonly modifiedAt: number | null;
  readonly localHeaderOffset: number;
}

export interface ZipArchive {
  readonly bytes: Uint8Array;
  readonly entries: ReadonlyArray<ZipEntry>;
  readonly byName: ReadonlyMap<string, ZipEntry>;
}

export const ZIP_MAX_ENTRIES = 100_000;
/** Largest single entry the preview will inflate. */
export const ZIP_MAX_ENTRY_BYTES = 64 * 1024 * 1024;

export class ZipError extends Error {
  override readonly name = "ZipError";
}

const readUint16 = (bytes: Uint8Array, offset: number) =>
  bytes[offset]! | (bytes[offset + 1]! << 8);
const readUint32 = (bytes: Uint8Array, offset: number) =>
  (bytes[offset]! |
    (bytes[offset + 1]! << 8) |
    (bytes[offset + 2]! << 16) |
    (bytes[offset + 3]! << 24)) >>>
  0;
const readUint64 = (bytes: Uint8Array, offset: number) =>
  readUint32(bytes, offset) + readUint32(bytes, offset + 4) * 0x1_0000_0000;

export function isZip(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 4 &&
    bytes[0] === 0x50 &&
    bytes[1] === 0x4b &&
    (bytes[2] === 0x03 || bytes[2] === 0x05) &&
    (bytes[3] === 0x04 || bytes[3] === 0x06)
  );
}

function dosDateTime(date: number, time: number): number | null {
  if (date === 0) return null;
  const year = ((date >> 9) & 0x7f) + 1980;
  const month = ((date >> 5) & 0x0f) - 1;
  const day = date & 0x1f;
  const hours = (time >> 11) & 0x1f;
  const minutes = (time >> 5) & 0x3f;
  const seconds = (time & 0x1f) * 2;
  const value = Date.UTC(year, month, day, hours, minutes, seconds);
  return Number.isFinite(value) ? value : null;
}

function findEndOfCentralDirectory(bytes: Uint8Array): number {
  // The record is 22 bytes plus a comment of up to 65535 bytes.
  const stop = Math.max(0, bytes.length - 22 - 0xffff);
  for (let offset = bytes.length - 22; offset >= stop; offset -= 1) {
    if (
      bytes[offset] === 0x50 &&
      bytes[offset + 1] === 0x4b &&
      bytes[offset + 2] === 0x05 &&
      bytes[offset + 3] === 0x06
    ) {
      return offset;
    }
  }
  return -1;
}

const CP437_HIGH =
  "ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜ¢£¥₧ƒáíóúñÑªº¿⌐¬½¼¡«»░▒▓│┤╡╢╖╕╣║╗╝╜╛┐└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀αßΓπΣσµτΦΘΩδ∞φε∩≡±≥≤⌠⌡÷≈°∙·√ⁿ²■\u00a0";

function decodeName(bytes: Uint8Array, utf8: boolean): string {
  if (utf8) return decodeUtf8(bytes);
  let ascii = true;
  for (const byte of bytes) {
    if (byte >= 0x80) {
      ascii = false;
      break;
    }
  }
  if (ascii) return String.fromCharCode(...bytes);
  // Not flagged UTF-8: most modern tools still write UTF-8; fall back to CP437
  // only when the bytes are not valid UTF-8.
  const decoded = decodeUtf8(bytes);
  if (!decoded.includes("�")) return decoded;
  let result = "";
  for (const byte of bytes)
    result += byte < 0x80 ? String.fromCharCode(byte) : CP437_HIGH[byte - 0x80];
  return result;
}

export function readZip(bytes: Uint8Array): ZipArchive {
  const eocd = findEndOfCentralDirectory(bytes);
  if (eocd === -1) throw new ZipError("This is not a ZIP archive, or it is damaged.");

  let entryCount = readUint16(bytes, eocd + 10);
  let directorySize = readUint32(bytes, eocd + 12);
  let directoryOffset = readUint32(bytes, eocd + 16);

  // ZIP64: the classic record holds sentinels and a locator precedes it.
  if (
    (entryCount === 0xffff || directoryOffset === 0xffffffff || directorySize === 0xffffffff) &&
    eocd >= 20 &&
    readUint32(bytes, eocd - 20) === 0x07064b50
  ) {
    const zip64Offset = readUint64(bytes, eocd - 20 + 8);
    if (zip64Offset + 56 <= bytes.length && readUint32(bytes, zip64Offset) === 0x06064b50) {
      entryCount = readUint64(bytes, zip64Offset + 32);
      directorySize = readUint64(bytes, zip64Offset + 40);
      directoryOffset = readUint64(bytes, zip64Offset + 48);
    }
  }

  if (entryCount > ZIP_MAX_ENTRIES) {
    throw new ZipError(
      `This archive lists ${entryCount.toLocaleString()} files; previews stop at ${ZIP_MAX_ENTRIES.toLocaleString()}.`,
    );
  }
  if (directoryOffset + directorySize > bytes.length) {
    throw new ZipError("This ZIP archive is truncated.");
  }

  const entries: ZipEntry[] = [];
  const byName = new Map<string, ZipEntry>();
  let offset = directoryOffset;
  for (let index = 0; index < entryCount; index += 1) {
    if (offset + 46 > bytes.length || readUint32(bytes, offset) !== 0x02014b50) {
      throw new ZipError("This ZIP archive's file list is damaged.");
    }
    const flags = readUint16(bytes, offset + 8);
    const method = readUint16(bytes, offset + 10);
    const time = readUint16(bytes, offset + 12);
    const date = readUint16(bytes, offset + 14);
    let compressedSize = readUint32(bytes, offset + 20);
    let uncompressedSize = readUint32(bytes, offset + 24);
    const nameLength = readUint16(bytes, offset + 28);
    const extraLength = readUint16(bytes, offset + 30);
    const commentLength = readUint16(bytes, offset + 32);
    let localHeaderOffset = readUint32(bytes, offset + 42);
    const nameStart = offset + 46;
    const name = decodeName(
      bytes.subarray(nameStart, nameStart + nameLength),
      (flags & 0x800) !== 0,
    ).replace(/\\/g, "/");

    // ZIP64 extended information extra field.
    let extra = nameStart + nameLength;
    const extraEnd = extra + extraLength;
    while (extra + 4 <= extraEnd) {
      const headerId = readUint16(bytes, extra);
      const size = readUint16(bytes, extra + 2);
      if (headerId === 0x0001) {
        let cursor = extra + 4;
        if (uncompressedSize === 0xffffffff && cursor + 8 <= extraEnd) {
          uncompressedSize = readUint64(bytes, cursor);
          cursor += 8;
        }
        if (compressedSize === 0xffffffff && cursor + 8 <= extraEnd) {
          compressedSize = readUint64(bytes, cursor);
          cursor += 8;
        }
        if (localHeaderOffset === 0xffffffff && cursor + 8 <= extraEnd) {
          localHeaderOffset = readUint64(bytes, cursor);
        }
      }
      extra += 4 + size;
    }

    const entry: ZipEntry = {
      name,
      isDirectory: name.endsWith("/"),
      compressedSize,
      uncompressedSize,
      method,
      encrypted: (flags & 0x1) !== 0,
      modifiedAt: dosDateTime(date, time),
      localHeaderOffset,
    };
    entries.push(entry);
    if (!byName.has(name)) byName.set(name, entry);
    offset = extraEnd + commentLength;
  }

  return { bytes, entries, byName };
}

/** Inflate one entry. Refuses encrypted entries, unknown methods and oversized output. */
export function readZipEntry(
  archive: ZipArchive,
  entry: ZipEntry,
  maxBytes: number = ZIP_MAX_ENTRY_BYTES,
): Uint8Array {
  if (entry.isDirectory) return new Uint8Array(0);
  if (entry.encrypted) throw new ZipError(`${entry.name} is encrypted.`);
  if (entry.uncompressedSize > maxBytes) {
    throw new ZipError(`${entry.name} is too large to preview.`);
  }
  const { bytes } = archive;
  const header = entry.localHeaderOffset;
  if (header + 30 > bytes.length || readUint32(bytes, header) !== 0x04034b50) {
    throw new ZipError(`${entry.name} could not be found in the archive.`);
  }
  const dataStart = header + 30 + readUint16(bytes, header + 26) + readUint16(bytes, header + 28);
  const dataEnd = dataStart + entry.compressedSize;
  if (dataEnd > bytes.length) throw new ZipError(`${entry.name} is truncated.`);
  const data = bytes.subarray(dataStart, dataEnd);

  if (entry.method === 0) return data;
  if (entry.method !== 8) {
    throw new ZipError(`${entry.name} uses a compression method this preview cannot read.`);
  }
  return inflateBounded(data, maxBytes, entry.name);
}

/** Bytes of compressed input fed per step; deflate expands at most ~1032x. */
const INFLATE_INPUT_CHUNK = 16 * 1024;

/**
 * Inflate raw DEFLATE data without trusting the declared size: input goes in
 * small steps and inflation stops as soon as the output passes `maxBytes`, so
 * a decompression bomb cannot exhaust memory first.
 */
export function inflateBounded(
  data: Uint8Array,
  maxBytes: number,
  label = "This file",
): Uint8Array {
  const chunks: Uint8Array[] = [];
  let total = 0;
  const inflater = new Inflate((chunk) => {
    total += chunk.length;
    if (total > maxBytes) throw new ZipError(`${label} is too large to preview.`);
    chunks.push(chunk);
  });
  for (let offset = 0; offset < data.length; offset += INFLATE_INPUT_CHUNK) {
    const end = Math.min(offset + INFLATE_INPUT_CHUNK, data.length);
    inflater.push(data.subarray(offset, end), end === data.length);
  }
  if (data.length === 0) inflater.push(data, true);
  if (chunks.length === 1) return chunks[0]!;
  const output = new Uint8Array(total);
  let cursor = 0;
  for (const chunk of chunks) {
    output.set(chunk, cursor);
    cursor += chunk.length;
  }
  return output;
}

/** Read an entry by path, or null when the archive has no such file. */
export function readZipFile(
  archive: ZipArchive,
  name: string,
  maxBytes?: number,
): Uint8Array | null {
  const entry = archive.byName.get(name) ?? archive.byName.get(name.replace(/^\//, ""));
  return entry ? readZipEntry(archive, entry, maxBytes) : null;
}

export function readZipText(archive: ZipArchive, name: string): string | null {
  const bytes = readZipFile(archive, name);
  return bytes ? decodeUtf8(bytes) : null;
}

/** Resolve a relative reference (`../media/a.png`) against a part's folder. */
export function resolveZipPath(baseFile: string, target: string): string {
  if (target.startsWith("/")) return target.slice(1);
  const parts = baseFile.split("/");
  parts.pop();
  for (const segment of target.split("/")) {
    if (segment === "..") parts.pop();
    else if (segment !== "." && segment !== "") parts.push(segment);
  }
  return parts.join("/");
}

export interface ZipTreeNode {
  readonly name: string;
  readonly path: string;
  readonly entry: ZipEntry | null;
  readonly children: ZipTreeNode[];
  /** Total uncompressed size of every file beneath (or the file's own size). */
  size: number;
  fileCount: number;
}

/** Build a folder tree from the flat entry list (folders sorted before files). */
export function buildZipTree(entries: ReadonlyArray<ZipEntry>): ZipTreeNode {
  const root: ZipTreeNode = {
    name: "",
    path: "",
    entry: null,
    children: [],
    size: 0,
    fileCount: 0,
  };
  const folders = new Map<string, ZipTreeNode>([["", root]]);
  const folderFor = (path: string): ZipTreeNode => {
    const existing = folders.get(path);
    if (existing) return existing;
    const slash = path.lastIndexOf("/");
    const parent = folderFor(slash === -1 ? "" : path.slice(0, slash));
    const node: ZipTreeNode = {
      name: slash === -1 ? path : path.slice(slash + 1),
      path,
      entry: null,
      children: [],
      size: 0,
      fileCount: 0,
    };
    parent.children.push(node);
    folders.set(path, node);
    return node;
  };

  for (const entry of entries) {
    const clean = entry.name.replace(/^\/+/, "").replace(/\/+$/, "");
    if (clean === "" || clean.split("/").some((segment) => segment === "..")) continue;
    if (entry.isDirectory) {
      folderFor(clean);
      continue;
    }
    const slash = clean.lastIndexOf("/");
    const parent = folderFor(slash === -1 ? "" : clean.slice(0, slash));
    parent.children.push({
      name: slash === -1 ? clean : clean.slice(slash + 1),
      path: clean,
      entry,
      children: [],
      size: entry.uncompressedSize,
      fileCount: 1,
    });
  }

  const finish = (node: ZipTreeNode) => {
    if (node.entry) return;
    node.size = 0;
    node.fileCount = 0;
    for (const child of node.children) {
      finish(child);
      node.size += child.size;
      node.fileCount += child.fileCount;
    }
    node.children.sort((a, b) => {
      const aFolder = a.entry === null;
      const bFolder = b.entry === null;
      if (aFolder !== bFolder) return aFolder ? -1 : 1;
      return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });
    });
  };
  finish(root);
  return root;
}
