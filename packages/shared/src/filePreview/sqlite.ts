import { decodeUtf16, decodeUtf8 } from "./bytes.ts";

/**
 * A read-only SQLite file reader in plain TypeScript: walks the b-trees of
 * the database file directly, so the preview needs no WebAssembly build of
 * SQLite and runs the same in a browser and in React Native. It reads only the
 * pages a request touches, so paging through a large table stays cheap.
 *
 * It reads the main database file only. A database in WAL mode may have
 * recent writes still sitting in its `-wal` file; `walMode` says so.
 */

export type SqliteValue = null | number | string | { readonly blobBytes: number };

export interface SqliteTable {
  readonly name: string;
  readonly kind: "table" | "view";
  readonly sql: string;
  readonly columns: ReadonlyArray<string>;
  readonly rootPage: number;
  readonly withoutRowid: boolean;
  /** Index of the INTEGER PRIMARY KEY column that aliases the rowid, or -1. */
  readonly rowidColumn: number;
  /** For WITHOUT ROWID tables: record position → declared column index. */
  readonly storedOrder: ReadonlyArray<number> | null;
}

export interface SqliteRowPage {
  readonly columns: ReadonlyArray<string>;
  readonly rows: ReadonlyArray<ReadonlyArray<SqliteValue>>;
}

export class SqliteError extends Error {
  override readonly name = "SqliteError";
}

const HEADER = "SQLite format 3\u0000";

export function isSqlite(bytes: Uint8Array): boolean {
  if (bytes.length < 100) return false;
  for (let index = 0; index < HEADER.length; index += 1) {
    if (bytes[index] !== HEADER.charCodeAt(index)) return false;
  }
  return true;
}

const MAX_TREE_DEPTH = 40;

interface Cell {
  readonly payload: Uint8Array;
  readonly rowid: number;
}

export class SqliteReader {
  readonly pageSize: number;
  readonly usableSize: number;
  readonly encoding: "utf8" | "utf16le" | "utf16be";
  readonly walMode: boolean;
  readonly pageCount: number;
  private tablesCache: SqliteTable[] | null = null;
  private readonly rowCounts = new Map<string, number>();
  private readonly bytes: Uint8Array;

  constructor(bytes: Uint8Array) {
    this.bytes = bytes;
    if (!isSqlite(bytes)) throw new SqliteError("This is not a SQLite database.");
    const rawPageSize = (bytes[16]! << 8) | bytes[17]!;
    this.pageSize = rawPageSize === 1 ? 65536 : rawPageSize;
    if (this.pageSize < 512 || (this.pageSize & (this.pageSize - 1)) !== 0) {
      throw new SqliteError("This SQLite database has an invalid page size.");
    }
    this.usableSize = this.pageSize - bytes[20]!;
    const encoding =
      ((bytes[56]! << 24) | (bytes[57]! << 16) | (bytes[58]! << 8) | bytes[59]!) >>> 0;
    this.encoding = encoding === 2 ? "utf16le" : encoding === 3 ? "utf16be" : "utf8";
    this.walMode = bytes[18] === 2 || bytes[19] === 2;
    this.pageCount = Math.floor(bytes.length / this.pageSize);
  }

  private page(number: number): { readonly offset: number; readonly headerOffset: number } {
    if (number < 1 || number > this.pageCount) {
      throw new SqliteError("This SQLite database is truncated or damaged.");
    }
    const offset = (number - 1) * this.pageSize;
    return { offset, headerOffset: number === 1 ? offset + 100 : offset };
  }

  private readVarint(offset: number): { value: number; length: number } {
    let value = 0;
    for (let index = 0; index < 8; index += 1) {
      const byte = this.bytes[offset + index]!;
      value = value * 128 + (byte & 0x7f);
      if ((byte & 0x80) === 0) return { value, length: index + 1 };
    }
    value = value * 256 + this.bytes[offset + 8]!;
    return { value, length: 9 };
  }

  private uint16(offset: number) {
    return (this.bytes[offset]! << 8) | this.bytes[offset + 1]!;
  }

  private uint32(offset: number) {
    return (
      ((this.bytes[offset]! << 24) |
        (this.bytes[offset + 1]! << 16) |
        (this.bytes[offset + 2]! << 8) |
        this.bytes[offset + 3]!) >>>
      0
    );
  }

  /** Assemble a cell's full payload, following overflow pages when it spills. */
  private payload(offset: number, size: number, isTable: boolean): Uint8Array {
    const usable = this.usableSize;
    const maxLocal = isTable ? usable - 35 : Math.floor(((usable - 12) * 64) / 255) - 23;
    if (size <= maxLocal) return this.bytes.subarray(offset, offset + size);
    const minLocal = Math.floor(((usable - 12) * 32) / 255) - 23;
    const spill = minLocal + ((size - minLocal) % (usable - 4));
    const local = spill <= maxLocal ? spill : minLocal;
    const output = new Uint8Array(size);
    output.set(this.bytes.subarray(offset, offset + local), 0);
    let written = local;
    let overflow = this.uint32(offset + local);
    let guard = 0;
    while (written < size && overflow !== 0) {
      if (guard++ > this.pageCount)
        throw new SqliteError("This SQLite database has an overflow loop.");
      const { offset: pageOffset } = this.page(overflow);
      const chunk = Math.min(usable - 4, size - written);
      output.set(this.bytes.subarray(pageOffset + 4, pageOffset + 4 + chunk), written);
      written += chunk;
      overflow = this.uint32(pageOffset);
    }
    return output;
  }

  /**
   * Visit leaf cells of a b-tree in key order. `skip` leaves are passed over
   * by their cell counts without decoding; `visit` returns false to stop.
   */
  private walk(
    rootPage: number,
    state: { skip: number },
    visit: (cell: Cell) => boolean,
    depth = 0,
  ): boolean {
    if (depth > MAX_TREE_DEPTH) throw new SqliteError("This SQLite database's tree is too deep.");
    const { offset, headerOffset } = this.page(rootPage);
    const type = this.bytes[headerOffset]!;
    const cellCount = this.uint16(headerOffset + 3);
    const interior = type === 0x02 || type === 0x05;
    const pointerStart = headerOffset + (interior ? 12 : 8);
    const isTable = type === 0x05 || type === 0x0d;

    if (!interior) {
      if (type !== 0x0a && type !== 0x0d)
        throw new SqliteError("This SQLite database has a damaged page.");
      if (state.skip >= cellCount) {
        state.skip -= cellCount;
        return true;
      }
      for (let index = state.skip; index < cellCount; index += 1) {
        let cursor = offset + this.uint16(pointerStart + index * 2);
        const size = this.readVarint(cursor);
        cursor += size.length;
        let rowid = 0;
        if (isTable) {
          const key = this.readVarint(cursor);
          rowid = key.value;
          cursor += key.length;
        }
        if (!visit({ payload: this.payload(cursor, size.value, isTable), rowid })) return false;
      }
      state.skip = 0;
      return true;
    }

    for (let index = 0; index < cellCount; index += 1) {
      const cellOffset = offset + this.uint16(pointerStart + index * 2);
      if (!this.walk(this.uint32(cellOffset), state, visit, depth + 1)) return false;
      if (type === 0x02) {
        // Interior index cells carry a key of their own, in order after the left subtree.
        let cursor = cellOffset + 4;
        const size = this.readVarint(cursor);
        cursor += size.length;
        if (state.skip > 0) state.skip -= 1;
        else if (!visit({ payload: this.payload(cursor, size.value, false), rowid: 0 }))
          return false;
      }
    }
    return this.walk(this.uint32(headerOffset + 8), state, visit, depth + 1);
  }

  private countLeafCells(rootPage: number, depth = 0): number {
    if (depth > MAX_TREE_DEPTH) throw new SqliteError("This SQLite database's tree is too deep.");
    const { offset, headerOffset } = this.page(rootPage);
    const type = this.bytes[headerOffset]!;
    const cellCount = this.uint16(headerOffset + 3);
    if (type === 0x0a || type === 0x0d) return cellCount;
    if (type !== 0x02 && type !== 0x05)
      throw new SqliteError("This SQLite database has a damaged page.");
    let total = type === 0x02 ? cellCount : 0;
    for (let index = 0; index < cellCount; index += 1) {
      const cellOffset = offset + this.uint16(headerOffset + 12 + index * 2);
      total += this.countLeafCells(this.uint32(cellOffset), depth + 1);
    }
    return total + this.countLeafCells(this.uint32(headerOffset + 8), depth + 1);
  }

  private decodeText(bytes: Uint8Array): string {
    if (this.encoding === "utf8") return decodeUtf8(bytes);
    return decodeUtf16(bytes, this.encoding === "utf16le");
  }

  /** Decode a record into values, in stored order. */
  decodeRecord(payload: Uint8Array): SqliteValue[] {
    const view = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
    const readVarintAt = (offset: number) => {
      let value = 0;
      for (let index = 0; index < 8; index += 1) {
        const byte = payload[offset + index] ?? 0;
        value = value * 128 + (byte & 0x7f);
        if ((byte & 0x80) === 0) return { value, length: index + 1 };
      }
      return { value: value * 256 + (payload[offset + 8] ?? 0), length: 9 };
    };
    const headerSize = readVarintAt(0);
    const types: number[] = [];
    let cursor = headerSize.length;
    while (cursor < headerSize.value && cursor < payload.length) {
      const serial = readVarintAt(cursor);
      types.push(serial.value);
      cursor += serial.length;
    }
    const values: SqliteValue[] = [];
    let body = headerSize.value;
    for (const serial of types) {
      switch (serial) {
        case 0:
          values.push(null);
          break;
        case 1:
          values.push(view.getInt8(body));
          body += 1;
          break;
        case 2:
          values.push(view.getInt16(body));
          body += 2;
          break;
        case 3:
          values.push(
            (((payload[body]! << 16) | (payload[body + 1]! << 8) | payload[body + 2]!) << 8) >> 8,
          );
          body += 3;
          break;
        case 4:
          values.push(view.getInt32(body));
          body += 4;
          break;
        case 5:
          values.push(view.getInt16(body) * 0x1_0000_0000 + view.getUint32(body + 2));
          body += 6;
          break;
        case 6: {
          const high = view.getInt32(body);
          const low = view.getUint32(body + 4);
          // Within ±2^53 the number is exact; beyond, keep every digit as text.
          values.push(
            high >= -0x200000 && high < 0x200000
              ? high * 0x1_0000_0000 + low
              : ((BigInt(high) << BigInt(32)) | BigInt(low)).toString(),
          );
          body += 8;
          break;
        }
        case 7:
          values.push(view.getFloat64(body));
          body += 8;
          break;
        case 8:
          values.push(0);
          break;
        case 9:
          values.push(1);
          break;
        default: {
          if (serial < 12) {
            values.push(null);
            break;
          }
          const length = Math.floor((serial - (serial % 2 === 0 ? 12 : 13)) / 2);
          if (serial % 2 === 0) values.push({ blobBytes: length });
          else values.push(this.decodeText(payload.subarray(body, body + length)));
          body += length;
        }
      }
    }
    return values;
  }

  tables(): ReadonlyArray<SqliteTable> {
    if (this.tablesCache) return this.tablesCache;
    const tables: SqliteTable[] = [];
    this.walk(1, { skip: 0 }, (cell) => {
      const [type, name, , rootPage, sql] = this.decodeRecord(cell.payload);
      if ((type !== "table" && type !== "view") || typeof name !== "string") return true;
      const sqlText = typeof sql === "string" ? sql : "";
      const definition = parseTableDefinition(sqlText);
      tables.push({
        name,
        kind: type,
        sql: sqlText,
        columns: definition.columns,
        rootPage: typeof rootPage === "number" ? rootPage : 0,
        withoutRowid: definition.withoutRowid,
        rowidColumn: definition.rowidColumn,
        storedOrder: definition.withoutRowid ? definition.storedOrder : null,
      });
      return true;
    });
    // sqlite_schema itself, so the schema can be browsed too.
    tables.push({
      name: "sqlite_schema",
      kind: "table",
      sql: "CREATE TABLE sqlite_schema(type text, name text, tbl_name text, rootpage integer, sql text)",
      columns: ["type", "name", "tbl_name", "rootpage", "sql"],
      rootPage: 1,
      withoutRowid: false,
      rowidColumn: -1,
      storedOrder: null,
    });
    tables.sort((a, b) => {
      const aInternal = a.name.startsWith("sqlite_");
      const bInternal = b.name.startsWith("sqlite_");
      if (aInternal !== bInternal) return aInternal ? 1 : -1;
      if (a.kind !== b.kind) return a.kind === "table" ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
    this.tablesCache = tables;
    return tables;
  }

  private table(name: string): SqliteTable {
    const table = this.tables().find((candidate) => candidate.name === name);
    if (!table) throw new SqliteError(`There is no table named ${name}.`);
    return table;
  }

  rowCount(name: string): number {
    const cached = this.rowCounts.get(name);
    if (cached !== undefined) return cached;
    const table = this.table(name);
    const count =
      table.kind === "table" && table.rootPage > 0 ? this.countLeafCells(table.rootPage) : 0;
    this.rowCounts.set(name, count);
    return count;
  }

  readRows(name: string, offset: number, limit: number): SqliteRowPage {
    const table = this.table(name);
    const rows: SqliteValue[][] = [];
    if (table.kind !== "table" || table.rootPage <= 0 || limit <= 0) {
      return { columns: table.columns, rows };
    }
    const width = table.columns.length;
    this.walk(table.rootPage, { skip: Math.max(0, offset) }, (cell) => {
      const stored = this.decodeRecord(cell.payload);
      let row: SqliteValue[];
      if (table.storedOrder) {
        row = Array.from({ length: width }, () => null as SqliteValue);
        table.storedOrder.forEach((column, position) => {
          row[column] = stored[position] ?? null;
        });
      } else {
        row = width > 0 ? stored.slice(0, width) : stored;
        while (row.length < width) row.push(null);
        if (table.rowidColumn >= 0 && row[table.rowidColumn] === null)
          row[table.rowidColumn] = cell.rowid;
      }
      rows.push(row);
      return rows.length < limit;
    });
    const columns =
      table.columns.length > 0
        ? table.columns
        : Array.from({ length: rows[0]?.length ?? 0 }, (_, index) => `column ${index + 1}`);
    return { columns, rows };
  }
}

// ── CREATE TABLE parsing ───────────────────────────────────────────────────

function unquoteIdentifier(token: string): string {
  const first = token[0];
  if (first === '"' || first === "`") return token.slice(1, -1).replaceAll(first + first, first);
  if (first === "[") return token.slice(1, -1);
  if (first === "'") return token.slice(1, -1).replaceAll("''", "'");
  return token;
}

const IDENTIFIER = /^\s*("(?:[^"]|"")*"|`(?:[^`]|``)*`|\[[^\]]*\]|'(?:[^']|'')*'|[^\s(),]+)/;

/** Split on commas at parenthesis depth zero, ignoring quoted text. */
function splitTopLevel(source: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let quote: string | null = null;
  let start = 0;
  for (let index = 0; index < source.length; index += 1) {
    const character = source[index]!;
    if (quote) {
      if (character === quote) quote = null;
      continue;
    }
    if (character === '"' || character === "'" || character === "`") quote = character;
    else if (character === "[") quote = "]";
    else if (character === "(") depth += 1;
    else if (character === ")") depth -= 1;
    else if (character === "," && depth === 0) {
      parts.push(source.slice(start, index));
      start = index + 1;
    }
  }
  parts.push(source.slice(start));
  return parts;
}

export function parseTableDefinition(sql: string): {
  columns: string[];
  rowidColumn: number;
  withoutRowid: boolean;
  storedOrder: number[];
} {
  const open = sql.indexOf("(");
  const close = sql.lastIndexOf(")");
  const result = {
    columns: [] as string[],
    rowidColumn: -1,
    withoutRowid: false,
    storedOrder: [] as number[],
  };
  if (!/^\s*create\s+(?:temp\w*\s+)?table/i.test(sql) || open === -1 || close <= open)
    return result;
  result.withoutRowid = /\bwithout\s+rowid\b/i.test(sql.slice(close));
  const types: string[] = [];
  const primaryKey: number[] = [];
  let tablePrimaryKey: string[] | null = null;

  for (const rawPart of splitTopLevel(sql.slice(open + 1, close))) {
    const part = rawPart.trim();
    if (!part) continue;
    if (/^(?:constraint\b|primary\s+key\b|unique\b|check\b|foreign\s+key\b)/i.test(part)) {
      const keyMatch = /primary\s+key\s*\(([^)]*)\)/i.exec(part);
      if (keyMatch) {
        tablePrimaryKey = splitTopLevel(keyMatch[1]!).map((column) =>
          unquoteIdentifier(IDENTIFIER.exec(column)?.[1] ?? "").toLowerCase(),
        );
      }
      continue;
    }
    const nameMatch = IDENTIFIER.exec(part);
    if (!nameMatch) continue;
    const name = unquoteIdentifier(nameMatch[1]!);
    const rest = part.slice(nameMatch[0].length);
    const type =
      /^\s*([a-z_][\w\s]*?)(?=\s*(?:\(|constraint|primary|not|null|unique|check|default|collate|references|generated|as\b|$))/i
        .exec(rest)?.[1]
        ?.trim() ?? "";
    if (/\bprimary\s+key\b/i.test(rest)) primaryKey.push(result.columns.length);
    result.columns.push(name);
    types.push(type.toUpperCase());
  }

  if (tablePrimaryKey) {
    for (const keyColumn of tablePrimaryKey) {
      const index = result.columns.findIndex((column) => column.toLowerCase() === keyColumn);
      if (index >= 0 && !primaryKey.includes(index)) primaryKey.push(index);
    }
  }
  if (!result.withoutRowid && primaryKey.length === 1 && types[primaryKey[0]!] === "INTEGER") {
    result.rowidColumn = primaryKey[0]!;
  }
  if (result.withoutRowid) {
    const rest = result.columns
      .map((_, index) => index)
      .filter((index) => !primaryKey.includes(index));
    result.storedOrder = [...primaryKey, ...rest];
  }
  return result;
}

/** Display text for a cell value. */
export function formatSqliteValue(value: SqliteValue): string {
  if (value === null) return "NULL";
  if (typeof value === "object") {
    return `[blob: ${value.blobBytes.toLocaleString()} ${value.blobBytes === 1 ? "byte" : "bytes"}]`;
  }
  return String(value);
}
