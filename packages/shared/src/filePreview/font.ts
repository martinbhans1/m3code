import { decodeUtf16 } from "./bytes.ts";
import { inflateBounded } from "./zip.ts";

/**
 * Font file metadata (family, style, version, glyph count) read from the
 * `name` and `maxp` tables of TrueType/OpenType files, WOFF and collections.
 * WOFF2 needs a Brotli decoder for its tables, so only its format is known.
 */

export type FontFormat = "truetype" | "opentype" | "woff" | "woff2" | "collection";

export interface FontInfo {
  readonly format: FontFormat;
  readonly family: string | null;
  readonly subfamily: string | null;
  readonly fullName: string | null;
  readonly version: string | null;
  readonly designer: string | null;
  readonly glyphCount: number | null;
  /** Number of faces in a collection (.ttc); 1 otherwise. */
  readonly faceCount: number;
}

const tag = (bytes: Uint8Array, offset: number) =>
  String.fromCharCode(bytes[offset]!, bytes[offset + 1]!, bytes[offset + 2]!, bytes[offset + 3]!);

export function fontFormat(bytes: Uint8Array): FontFormat | null {
  if (bytes.length < 12) return null;
  const signature = tag(bytes, 0);
  if (signature === "wOFF") return "woff";
  if (signature === "wOF2") return "woff2";
  if (signature === "ttcf") return "collection";
  if (signature === "OTTO") return "opentype";
  if (
    signature === "true" ||
    (bytes[0] === 0 && bytes[1] === 1 && bytes[2] === 0 && bytes[3] === 0)
  ) {
    return "truetype";
  }
  return null;
}

/** Table directory of one sfnt face: tag → table bytes. */
function sfntTables(bytes: Uint8Array, faceOffset: number): Map<string, Uint8Array> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tables = new Map<string, Uint8Array>();
  const count = view.getUint16(faceOffset + 4);
  for (let index = 0; index < count; index += 1) {
    const record = faceOffset + 12 + index * 16;
    if (record + 16 > bytes.length) break;
    const offset = view.getUint32(record + 8);
    const length = view.getUint32(record + 12);
    if (offset + length > bytes.length) continue;
    tables.set(tag(bytes, record), bytes.subarray(offset, offset + length));
  }
  return tables;
}

function woffTables(bytes: Uint8Array): Map<string, Uint8Array> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tables = new Map<string, Uint8Array>();
  const count = view.getUint16(12);
  for (let index = 0; index < count; index += 1) {
    const record = 44 + index * 20;
    if (record + 20 > bytes.length) break;
    const name = tag(bytes, record);
    if (name !== "name" && name !== "maxp") continue;
    const offset = view.getUint32(record + 4);
    const compressedLength = view.getUint32(record + 8);
    const originalLength = view.getUint32(record + 12);
    if (offset + compressedLength > bytes.length) continue;
    const data = bytes.subarray(offset, offset + compressedLength);
    // Compressed tables are zlib streams: skip the 2-byte header, inflate the rest.
    tables.set(
      name,
      compressedLength < originalLength
        ? inflateBounded(data.subarray(2), 4 * 1024 * 1024, "This font table")
        : data,
    );
  }
  return tables;
}

function readNames(table: Uint8Array | undefined): Map<number, string> {
  const names = new Map<number, string>();
  if (!table || table.length < 6) return names;
  const view = new DataView(table.buffer, table.byteOffset, table.byteLength);
  const count = view.getUint16(2);
  const storage = view.getUint16(4);
  // Prefer Windows/Unicode English records, then Mac Roman.
  const ranked = new Map<number, { rank: number; value: string }>();
  for (let index = 0; index < count; index += 1) {
    const record = 6 + index * 12;
    if (record + 12 > table.length) break;
    const platform = view.getUint16(record);
    const language = view.getUint16(record + 4);
    const nameId = view.getUint16(record + 6);
    const length = view.getUint16(record + 8);
    const offset = storage + view.getUint16(record + 10);
    if (offset + length > table.length) continue;
    const raw = table.subarray(offset, offset + length);
    let rank: number;
    let value: string;
    if (platform === 3 || platform === 0) {
      rank = platform === 3 && language === 0x409 ? 0 : 1;
      value = decodeUtf16(raw, false);
    } else if (platform === 1) {
      rank = 2;
      value = String.fromCharCode(...raw);
    } else {
      continue;
    }
    const existing = ranked.get(nameId);
    if (!existing || rank < existing.rank) ranked.set(nameId, { rank, value: value.trim() });
  }
  for (const [id, { value }] of ranked) if (value) names.set(id, value);
  return names;
}

export function readFontInfo(bytes: Uint8Array): FontInfo {
  const format = fontFormat(bytes);
  if (!format) throw new Error("This is not a font file this preview recognises.");
  const empty = {
    family: null,
    subfamily: null,
    fullName: null,
    version: null,
    designer: null,
    glyphCount: null,
  };
  if (format === "woff2") return { format, ...empty, faceCount: 1 };

  let tables: Map<string, Uint8Array>;
  let faceCount = 1;
  if (format === "woff") {
    tables = woffTables(bytes);
  } else if (format === "collection") {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    faceCount = view.getUint32(8);
    tables = sfntTables(bytes, view.getUint32(12));
  } else {
    tables = sfntTables(bytes, 0);
  }
  const names = readNames(tables.get("name"));
  const maxp = tables.get("maxp");
  const glyphCount =
    maxp && maxp.length >= 6
      ? new DataView(maxp.buffer, maxp.byteOffset, maxp.byteLength).getUint16(4)
      : null;
  return {
    format,
    family: names.get(16) ?? names.get(1) ?? null,
    subfamily: names.get(17) ?? names.get(2) ?? null,
    fullName: names.get(4) ?? null,
    version: names.get(5)?.replace(/^Version\s+/i, "") ?? null,
    designer: names.get(9) ?? names.get(8) ?? null,
    glyphCount,
    faceCount,
  };
}

/** A pangram-plus sample shown in previews. */
export const FONT_SAMPLE_TEXT = "The quick brown fox jumps over the lazy dog";
export const FONT_SAMPLE_GLYPHS =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZ abcdefghijklmnopqrstuvwxyz 0123456789 !?&@";
