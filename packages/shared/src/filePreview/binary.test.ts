// @effect-diagnostics nodeBuiltinImport:off
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vite-plus/test";

import { readFontInfo } from "./font.ts";
import { decodeTiff, downscaleRgba, encodeBmp } from "./image.ts";
import { formatSqliteValue, isSqlite, parseTableDefinition, SqliteReader } from "./sqlite.ts";

function buildDatabase(setup: (database: DatabaseSync) => void, pageSize = 4096): Uint8Array {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "m3code-sqlite-preview-"));
  const file = path.join(directory, "test.db");
  try {
    const database = new DatabaseSync(file);
    database.exec(`PRAGMA page_size = ${pageSize}; PRAGMA journal_mode = DELETE;`);
    setup(database);
    database.close();
    return new Uint8Array(fs.readFileSync(file));
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

describe("SqliteReader", () => {
  const bytes = buildDatabase((database) => {
    database.exec(`
      CREATE TABLE people (id INTEGER PRIMARY KEY, name TEXT NOT NULL, score REAL, avatar BLOB, big INTEGER);
      CREATE TABLE "odd ""name""" (a, b);
      CREATE TABLE kv (k TEXT, v TEXT, PRIMARY KEY (k)) WITHOUT ROWID;
      CREATE VIEW top_people AS SELECT name FROM people WHERE score > 50;
      CREATE INDEX people_name ON people(name);
    `);
    const insert = database.prepare(
      "INSERT INTO people (name, score, avatar, big) VALUES (?, ?, ?, ?)",
    );
    database.exec("BEGIN");
    for (let index = 1; index <= 3000; index += 1) {
      insert.run(
        `person ${index}`,
        index / 2,
        index === 1 ? new Uint8Array(1) : null,
        index === 2 ? 9007199254740993n : -index,
      );
    }
    // A value large enough to spill onto overflow pages.
    insert.run("x".repeat(20_000), 0, new Uint8Array(10_000), 0);
    database.exec("COMMIT");
    database.exec(`INSERT INTO "odd ""name""" VALUES (1, 'one')`);
    database.exec("INSERT INTO kv VALUES ('b', 'second'), ('a', 'first')");
  });

  it("recognises the file and lists tables and views", () => {
    expect(isSqlite(bytes)).toBe(true);
    const reader = new SqliteReader(bytes);
    const names = reader.tables().map((table) => `${table.kind}:${table.name}`);
    expect(names).toEqual([
      "table:kv",
      'table:odd "name"',
      "table:people",
      "view:top_people",
      "table:sqlite_schema",
    ]);
    expect(reader.tables().find((table) => table.name === "people")!.columns).toEqual([
      "id",
      "name",
      "score",
      "avatar",
      "big",
    ]);
  });

  it("counts and pages rows across a multi-level tree", () => {
    const reader = new SqliteReader(bytes);
    expect(reader.rowCount("people")).toBe(3001);
    const first = reader.readRows("people", 0, 2);
    expect(first.rows).toEqual([
      [1, "person 1", 0.5, { blobBytes: 1 }, -1],
      [2, "person 2", 1, null, "9007199254740993"],
    ]);
    const later = reader.readRows("people", 2500, 1);
    expect(later.rows[0]!.slice(0, 2)).toEqual([2501, "person 2501"]);
  });

  it("follows overflow pages for large values", () => {
    const reader = new SqliteReader(bytes);
    const [row] = reader.readRows("people", 3000, 5).rows;
    expect(row![1]).toBe("x".repeat(20_000));
    expect(row![3]).toEqual({ blobBytes: 10_000 });
  });

  it("reads WITHOUT ROWID tables in declared column order", () => {
    const reader = new SqliteReader(bytes);
    expect(reader.readRows("kv", 0, 10).rows).toEqual([
      ["a", "first"],
      ["b", "second"],
    ]);
    expect(reader.readRows('odd "name"', 0, 10).rows).toEqual([[1, "one"]]);
  });

  it("returns no rows for views", () => {
    const reader = new SqliteReader(bytes);
    expect(reader.rowCount("top_people")).toBe(0);
    expect(reader.readRows("top_people", 0, 10).rows).toEqual([]);
  });

  it("rejects files that are not SQLite", () => {
    expect(() => new SqliteReader(new Uint8Array(200))).toThrow("not a SQLite database");
  });

  it("parses column definitions", () => {
    expect(
      parseTableDefinition(
        "CREATE TABLE t ([a b] INTEGER, `c` TEXT DEFAULT 'x,y', d, CONSTRAINT pk PRIMARY KEY (\"a b\"))",
      ),
    ).toMatchObject({ columns: ["a b", "c", "d"], rowidColumn: 0, withoutRowid: false });
  });

  it("formats values for display", () => {
    expect(formatSqliteValue(null)).toBe("NULL");
    expect(formatSqliteValue({ blobBytes: 1 })).toBe("[blob: 1 byte]");
    expect(formatSqliteValue(1.5)).toBe("1.5");
  });
});

/** A minimal TrueType file with `name` and `maxp` tables. */
function buildFont(): Uint8Array {
  const utf16 = (text: string) => {
    const bytes = new Uint8Array(text.length * 2);
    for (let index = 0; index < text.length; index += 1) {
      bytes[index * 2] = text.charCodeAt(index) >> 8;
      bytes[index * 2 + 1] = text.charCodeAt(index) & 0xff;
    }
    return bytes;
  };
  const records = [
    [1, "Preview Sans"],
    [2, "Bold"],
    [4, "Preview Sans Bold"],
    [5, "Version 2.001"],
  ] as const;
  const strings = records.map(([, value]) => utf16(value));
  const nameLength =
    6 + records.length * 12 + strings.reduce((sum, value) => sum + value.length, 0);
  const name = new Uint8Array(nameLength);
  const nameView = new DataView(name.buffer);
  nameView.setUint16(2, records.length);
  nameView.setUint16(4, 6 + records.length * 12);
  let stringOffset = 0;
  records.forEach(([id], index) => {
    const record = 6 + index * 12;
    nameView.setUint16(record, 3);
    nameView.setUint16(record + 2, 1);
    nameView.setUint16(record + 4, 0x409);
    nameView.setUint16(record + 6, id);
    nameView.setUint16(record + 8, strings[index]!.length);
    nameView.setUint16(record + 10, stringOffset);
    name.set(strings[index]!, 6 + records.length * 12 + stringOffset);
    stringOffset += strings[index]!.length;
  });
  const maxp = new Uint8Array(6);
  new DataView(maxp.buffer).setUint16(4, 321);

  const tables = [
    ["maxp", maxp],
    ["name", name],
  ] as const;
  const headerLength = 12 + tables.length * 16;
  const total = headerLength + tables.reduce((sum, [, data]) => sum + data.length, 0);
  const font = new Uint8Array(total);
  const view = new DataView(font.buffer);
  view.setUint32(0, 0x00010000);
  view.setUint16(4, tables.length);
  let offset = headerLength;
  tables.forEach(([tag, data], index) => {
    const record = 12 + index * 16;
    for (let position = 0; position < 4; position += 1)
      font[record + position] = tag.charCodeAt(position);
    view.setUint32(record + 8, offset);
    view.setUint32(record + 12, data.length);
    font.set(data, offset);
    offset += data.length;
  });
  return font;
}

describe("readFontInfo", () => {
  it("reads names and glyph count from a TrueType font", () => {
    expect(readFontInfo(buildFont())).toEqual({
      format: "truetype",
      family: "Preview Sans",
      subfamily: "Bold",
      fullName: "Preview Sans Bold",
      version: "2.001",
      designer: null,
      glyphCount: 321,
      faceCount: 1,
    });
  });

  it("recognises WOFF2 without decoding it", () => {
    const woff2 = new Uint8Array(48);
    woff2.set([0x77, 0x4f, 0x46, 0x32]);
    expect(readFontInfo(woff2)).toMatchObject({ format: "woff2", family: null });
  });
});

/** A 2×1 uncompressed RGB TIFF: one red pixel, one blue pixel. */
function buildTiff(): Uint8Array {
  const entries: Array<[tag: number, type: number, count: number, value: number]> = [
    [256, 3, 1, 2], // width
    [257, 3, 1, 1], // height
    [258, 3, 3, 0], // bits per sample → offset patched below
    [259, 3, 1, 1], // no compression
    [262, 3, 1, 2], // RGB
    [273, 4, 1, 0], // strip offset → patched
    [277, 3, 1, 3], // samples per pixel
    [278, 3, 1, 1], // rows per strip
    [279, 4, 1, 6], // strip byte count
  ];
  const ifdOffset = 8;
  const ifdLength = 2 + entries.length * 12 + 4;
  const bitsOffset = ifdOffset + ifdLength;
  const pixelOffset = bitsOffset + 6;
  const bytes = new Uint8Array(pixelOffset + 6);
  const view = new DataView(bytes.buffer);
  bytes.set([0x49, 0x49, 42, 0]);
  view.setUint32(4, ifdOffset, true);
  view.setUint16(ifdOffset, entries.length, true);
  entries.forEach(([tag, type, count, value], index) => {
    const entry = ifdOffset + 2 + index * 12;
    view.setUint16(entry, tag, true);
    view.setUint16(entry + 2, type, true);
    view.setUint32(entry + 4, count, true);
    const resolved = tag === 258 ? bitsOffset : tag === 273 ? pixelOffset : value;
    if (type === 3 && count === 1) view.setUint16(entry + 8, resolved, true);
    else view.setUint32(entry + 8, resolved, true);
  });
  for (let index = 0; index < 3; index += 1) view.setUint16(bitsOffset + index * 2, 8, true);
  bytes.set([255, 0, 0, 0, 0, 255], pixelOffset);
  return bytes;
}

describe("image decoding", () => {
  it("decodes an RGB TIFF to RGBA", () => {
    const image = decodeTiff(buildTiff());
    expect(image.width).toBe(2);
    expect(image.height).toBe(1);
    expect([...image.rgba]).toEqual([255, 0, 0, 255, 0, 0, 255, 255]);
  });

  it("encodes a top-down 32-bit BMP", () => {
    const bmp = encodeBmp({ width: 1, height: 1, rgba: new Uint8ClampedArray([10, 20, 30, 40]) });
    expect(String.fromCharCode(bmp[0]!, bmp[1]!)).toBe("BM");
    expect([...bmp.subarray(bmp.length - 4)]).toEqual([30, 20, 10, 40]);
  });

  it("downscales to a maximum dimension", () => {
    const image = { width: 4, height: 2, rgba: new Uint8ClampedArray(32) };
    expect(downscaleRgba(image, 2)).toMatchObject({ width: 2, height: 1 });
  });
});
