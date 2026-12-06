import { decodeText } from "./bytes.ts";
import { readRelationships } from "./docx.ts";
import {
  attribute,
  childElements,
  decodeXmlEntities,
  findDescendant,
  findDescendants,
  firstChild,
  isElement,
  localName,
  parseXml,
  prefixedAttribute,
  textContent,
  type XmlElement,
} from "./xml.ts";
import { readZip, readZipText, type ZipArchive } from "./zip.ts";

/**
 * Spreadsheets (Excel, OpenDocument, CSV/TSV) reduce to a grid of display
 * strings per sheet. The grid views on web and phone are virtualised, so the
 * caps here bound memory, not rendering.
 */

export interface SheetModel {
  readonly name: string;
  /** Row-major display text; rows may be shorter than `columnCount`. */
  readonly rows: ReadonlyArray<ReadonlyArray<string>>;
  readonly columnCount: number;
  /** Column widths in CSS pixels where the file specifies them, else null. */
  readonly columnWidths: ReadonlyArray<number | null> | null;
  readonly truncated: boolean;
}

export interface WorkbookModel {
  readonly sheets: ReadonlyArray<SheetModel>;
}

export const SHEET_MAX_CELLS = 2_000_000;
export const SHEET_MAX_COLUMNS = 1024;

/** `A` → 0, `AA` → 26. */
export function columnIndexFromLetters(letters: string): number {
  let index = 0;
  for (let position = 0; position < letters.length; position += 1) {
    index = index * 26 + (letters.toUpperCase().charCodeAt(position) - 64);
  }
  return index - 1;
}

/** 0 → `A`, 26 → `AA`. */
export function columnLetters(index: number): string {
  let value = index + 1;
  let letters = "";
  while (value > 0) {
    const remainder = (value - 1) % 26;
    letters = String.fromCharCode(65 + remainder) + letters;
    value = Math.floor((value - 1) / 26);
  }
  return letters;
}

/** Grid accumulator that enforces the caps and trims empty trailing rows and columns. */
class SheetBuilder {
  private readonly rows: string[][] = [];
  private cells = 0;
  private maxColumn = -1;
  truncated = false;

  set(rowIndex: number, columnIndex: number, value: string): boolean {
    if (value === "") return true;
    if (columnIndex >= SHEET_MAX_COLUMNS) {
      this.truncated = true;
      return true;
    }
    if (this.cells >= SHEET_MAX_CELLS) {
      this.truncated = true;
      return false;
    }
    let row = this.rows[rowIndex];
    if (!row) {
      row = [];
      this.rows[rowIndex] = row;
    }
    while (row.length < columnIndex) row.push("");
    row[columnIndex] = value;
    this.cells += 1;
    if (columnIndex > this.maxColumn) this.maxColumn = columnIndex;
    return true;
  }

  build(name: string, columnWidths: ReadonlyArray<number | null> | null): SheetModel {
    const rows: string[][] = [];
    for (let index = 0; index < this.rows.length; index += 1) rows.push(this.rows[index] ?? []);
    const columnCount = this.maxColumn + 1;
    return {
      name,
      rows,
      columnCount,
      columnWidths: columnWidths ? columnWidths.slice(0, columnCount) : null,
      truncated: this.truncated,
    };
  }
}

// ── Delimited text ──────────────────────────────────────────────────────────

export function sniffDelimiter(text: string, fileName?: string): string {
  if (fileName && /\.(?:tsv|tab)$/i.test(fileName)) return "\t";
  const sample = text.slice(0, 64 * 1024).split(/\r?\n/, 20);
  let best = ",";
  let bestScore = 0;
  for (const candidate of [",", "\t", ";", "|"]) {
    const counts = sample
      .filter((line) => line.length > 0)
      .map((line) => line.split(candidate).length - 1);
    if (counts.length === 0) continue;
    const consistent = counts.filter((count) => count > 0 && count === counts[0]).length;
    const score = consistent * 1000 + (counts[0] ?? 0);
    if (score > bestScore) {
      best = candidate;
      bestScore = score;
    }
  }
  return best;
}

/** RFC 4180 CSV (quoted fields, doubled quotes, embedded newlines) with any delimiter. */
export function parseDelimited(
  text: string,
  options?: { readonly delimiter?: string; readonly name?: string },
): SheetModel {
  const delimiter = options?.delimiter ?? sniffDelimiter(text, options?.name);
  const builder = new SheetBuilder();
  let row = 0;
  let column = 0;
  let index = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  const length = text.length;
  const delimiterCode = delimiter.charCodeAt(0);
  let field = "";
  let keepGoing = true;

  while (index < length && keepGoing) {
    const code = text.charCodeAt(index);
    if (code === 34 && field === "") {
      // Quoted field.
      index += 1;
      let value = "";
      while (index < length) {
        const quote = text.indexOf('"', index);
        if (quote === -1) {
          value += text.slice(index);
          index = length;
          break;
        }
        value += text.slice(index, quote);
        if (text.charCodeAt(quote + 1) === 34) {
          value += '"';
          index = quote + 2;
        } else {
          index = quote + 1;
          break;
        }
      }
      field = value;
      // Anything between the closing quote and the delimiter is kept verbatim.
      while (index < length) {
        const next = text.charCodeAt(index);
        if (next === delimiterCode || next === 10 || next === 13) break;
        field += text[index];
        index += 1;
      }
      continue;
    }
    if (code === delimiterCode) {
      keepGoing = builder.set(row, column, field);
      field = "";
      column += 1;
      index += 1;
      continue;
    }
    if (code === 10 || code === 13) {
      keepGoing = builder.set(row, column, field);
      field = "";
      column = 0;
      row += 1;
      index += code === 13 && text.charCodeAt(index + 1) === 10 ? 2 : 1;
      continue;
    }
    // Plain run up to the next special character.
    let end = index + 1;
    while (end < length) {
      const next = text.charCodeAt(end);
      if (next === delimiterCode || next === 10 || next === 13) break;
      end += 1;
    }
    field += text.slice(index, end);
    index = end;
  }
  if (keepGoing && (field !== "" || column > 0)) builder.set(row, column, field);
  return builder.build(options?.name ?? "Sheet", null);
}

export function parseDelimitedBytes(bytes: Uint8Array, name?: string): WorkbookModel {
  return { sheets: [parseDelimited(decodeText(bytes), name ? { name } : {})] };
}

// ── Excel (Office Open XML) ────────────────────────────────────────────────

const BUILTIN_DATE_FORMATS = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 45, 46, 47]);
const BUILTIN_PERCENT_FORMATS = new Set([9, 10]);

type NumberStyle = "general" | "date" | "time" | "datetime" | "percent";

function classifyFormatCode(code: string): NumberStyle {
  const stripped = code.replace(/"[^"]*"|\[[^\]]*\]|\\./g, "");
  if (/%/.test(stripped)) return "percent";
  const hasDate = /[dy]/i.test(stripped) || /m{3,}/i.test(stripped);
  const hasTime = /[hs]/i.test(stripped);
  if (hasDate && hasTime) return "datetime";
  if (hasDate) return "date";
  if (hasTime) return "time";
  // A lone `m` (or `mm`) is a month unless next to hours or seconds.
  if (/m/i.test(stripped)) return "date";
  return "general";
}

function readCellStyles(archive: ZipArchive): NumberStyle[] {
  const source = readZipText(archive, "xl/styles.xml");
  if (!source) return [];
  const root = parseXml(source);
  const customFormats = new Map<number, string>();
  const numFmts = firstChild(root, "numFmts");
  if (numFmts) {
    for (const format of childElements(numFmts, "numFmt")) {
      customFormats.set(
        Number(attribute(format, "numFmtId")),
        attribute(format, "formatCode") ?? "",
      );
    }
  }
  const cellXfs = firstChild(root, "cellXfs");
  if (!cellXfs) return [];
  return childElements(cellXfs, "xf").map((xf) => {
    const id = Number(attribute(xf, "numFmtId") ?? 0);
    const custom = customFormats.get(id);
    if (custom !== undefined) return classifyFormatCode(custom);
    if (BUILTIN_DATE_FORMATS.has(id))
      return id >= 18 && id <= 21 ? "time" : id === 22 ? "datetime" : "date";
    if (BUILTIN_PERCENT_FORMATS.has(id)) return "percent";
    return "general";
  });
}

const pad2 = (value: number) => String(value).padStart(2, "0");

/** Days since 1970-01-01 → [year, month, day] in the proleptic Gregorian calendar. */
function civilFromDays(daysSinceEpoch: number): [number, number, number] {
  const z = daysSinceEpoch + 719468;
  const era = Math.floor(z / 146097);
  const dayOfEra = z - era * 146097;
  const yearOfEra = Math.floor(
    (dayOfEra -
      Math.floor(dayOfEra / 1460) +
      Math.floor(dayOfEra / 36524) -
      Math.floor(dayOfEra / 146096)) /
      365,
  );
  const dayOfYear =
    dayOfEra - (365 * yearOfEra + Math.floor(yearOfEra / 4) - Math.floor(yearOfEra / 100));
  const monthIndex = Math.floor((5 * dayOfYear + 2) / 153);
  const day = dayOfYear - Math.floor((153 * monthIndex + 2) / 5) + 1;
  const month = monthIndex < 10 ? monthIndex + 3 : monthIndex - 9;
  return [yearOfEra + era * 400 + (month <= 2 ? 1 : 0), month, day];
}

/** Excel serial date → ISO-like text, in the workbook's own clock (no time zone). */
export function formatExcelSerial(serial: number, style: NumberStyle, date1904: boolean): string {
  const days = serial + (date1904 ? 1462 : 0);
  const totalSeconds = Math.round(days * 86400);
  const wholeDays = Math.floor(totalSeconds / 86400);
  const secondOfDay = totalSeconds - wholeDays * 86400;
  // Day 0 is 1899-12-30 (-25569 from the Unix epoch); Excel's 1900 system
  // counts a non-existent 29 Feb 1900, so serials before it are one day later.
  const [year, month, day] = civilFromDays(wholeDays - 25569 + (days < 60 && !date1904 ? 1 : 0));
  const datePart = `${year}-${pad2(month)}-${pad2(day)}`;
  const seconds = secondOfDay % 60;
  const timePart = `${pad2(Math.floor(secondOfDay / 3600))}:${pad2(Math.floor(secondOfDay / 60) % 60)}${seconds ? `:${pad2(seconds)}` : ""}`;
  if (style === "date") return datePart;
  if (style === "time") return timePart;
  return `${datePart} ${timePart}`;
}

export function formatNumber(value: number): string {
  if (!Number.isFinite(value)) return String(value);
  if (Number.isInteger(value)) return String(value);
  return String(Number(value.toPrecision(15)));
}

function formatNumericCell(raw: string, style: NumberStyle, date1904: boolean): string {
  const value = Number(raw);
  if (!Number.isFinite(value)) return raw;
  if (style === "percent") return `${formatNumber(value * 100)}%`;
  if (style === "date" || style === "time" || style === "datetime") {
    return formatExcelSerial(value, style, date1904);
  }
  return formatNumber(value);
}

function readSharedStrings(archive: ZipArchive): string[] {
  const source = readZipText(archive, "xl/sharedStrings.xml");
  if (!source) return [];
  const strings: string[] = [];
  // Scan rather than build a tree: shared-string tables can be very large.
  const itemPattern = /<(?:\w+:)?si\b[^>]*>([\s\S]*?)<\/(?:\w+:)?si>|<(?:\w+:)?si\b[^>]*\/>/g;
  let match: RegExpExecArray | null;
  while ((match = itemPattern.exec(source)) !== null) {
    strings.push(extractRichText(match[1] ?? ""));
  }
  return strings;
}

/** Text of `<t>` runs, ignoring phonetic (`rPh`) annotations. */
function extractRichText(inner: string): string {
  const withoutPhonetic = inner.replace(/<(?:\w+:)?rPh\b[\s\S]*?<\/(?:\w+:)?rPh>/g, "");
  let text = "";
  const textPattern = /<(?:\w+:)?t\b[^>]*>([\s\S]*?)<\/(?:\w+:)?t>/g;
  let match: RegExpExecArray | null;
  while ((match = textPattern.exec(withoutPhonetic)) !== null) {
    text += decodeXmlEntities(match[1] ?? "");
  }
  return text;
}

const CELL_CLOSE_PATTERN = /<\/(?:\w+:)?c>/g;

function parseExcelSheet(
  source: string,
  name: string,
  sharedStrings: ReadonlyArray<string>,
  styles: ReadonlyArray<NumberStyle>,
  date1904: boolean,
): SheetModel {
  const builder = new SheetBuilder();

  let columnWidths: (number | null)[] | null = null;
  const colsMatch = /<(?:\w+:)?cols\b[^>]*>([\s\S]*?)<\/(?:\w+:)?cols>/.exec(source);
  if (colsMatch) {
    columnWidths = [];
    const colPattern = /<(?:\w+:)?col\b([^>]*)\/?>/g;
    let col: RegExpExecArray | null;
    while ((col = colPattern.exec(colsMatch[1] ?? "")) !== null) {
      const attrs = col[1] ?? "";
      const min = Number(/\bmin="(\d+)"/.exec(attrs)?.[1] ?? 0);
      const max = Math.min(Number(/\bmax="(\d+)"/.exec(attrs)?.[1] ?? 0), SHEET_MAX_COLUMNS);
      const width = Number(/\bwidth="([\d.]+)"/.exec(attrs)?.[1] ?? NaN);
      const hidden = /\bhidden="(?:1|true)"/.test(attrs);
      for (let index = min; index <= max; index += 1) {
        while (columnWidths.length < index - 1) columnWidths.push(null);
        columnWidths[index - 1] = hidden
          ? 0
          : Number.isFinite(width)
            ? Math.round(width * 7 + 5)
            : null;
      }
    }
  }

  const dataStart = source.search(/<(?:\w+:)?sheetData\b/);
  if (dataStart === -1) return builder.build(name, columnWidths);
  const cellPattern = /<(?:\w+:)?(row|c)\b([^>]*?)(\/?)>|<\/(?:\w+:)?sheetData>/g;
  cellPattern.lastIndex = dataStart;
  let rowIndex = -1;
  let nextColumn = 0;
  let match: RegExpExecArray | null;
  while ((match = cellPattern.exec(source)) !== null) {
    if (match[1] === undefined) break; // </sheetData>
    const attrs = match[2] ?? "";
    if (match[1] === "row") {
      const declared = /\br="(\d+)"/.exec(attrs);
      rowIndex = declared ? Number(declared[1]) - 1 : rowIndex + 1;
      nextColumn = 0;
      continue;
    }
    const reference = /\br="([A-Z]+)(\d+)"/i.exec(attrs);
    let columnIndex = nextColumn;
    if (reference) {
      columnIndex = columnIndexFromLetters(reference[1]!);
      rowIndex = Number(reference[2]) - 1;
    }
    nextColumn = columnIndex + 1;
    if (match[3] === "/") continue; // empty, styled-only cell

    CELL_CLOSE_PATTERN.lastIndex = cellPattern.lastIndex;
    const closeMatch = CELL_CLOSE_PATTERN.exec(source);
    const inner = source.slice(
      cellPattern.lastIndex,
      closeMatch ? closeMatch.index : source.length,
    );
    cellPattern.lastIndex = closeMatch ? closeMatch.index + closeMatch[0].length : source.length;

    const type = /\bt="(\w+)"/.exec(attrs)?.[1] ?? "n";
    const styleIndex = Number(/\bs="(\d+)"/.exec(attrs)?.[1] ?? 0);
    const rawValue = /<(?:\w+:)?v\b[^>]*>([\s\S]*?)<\/(?:\w+:)?v>/.exec(inner)?.[1];
    let display: string;
    switch (type) {
      case "s":
        display = sharedStrings[Number(rawValue)] ?? "";
        break;
      case "inlineStr":
        display = extractRichText(inner);
        break;
      case "str":
      case "e":
        display = decodeXmlEntities(rawValue ?? "");
        break;
      case "b":
        display = rawValue === "1" ? "TRUE" : "FALSE";
        break;
      case "d":
        display = decodeXmlEntities(rawValue ?? "");
        break;
      default:
        display =
          rawValue === undefined
            ? ""
            : formatNumericCell(rawValue.trim(), styles[styleIndex] ?? "general", date1904);
    }
    if (rowIndex < 0) rowIndex = 0;
    if (!builder.set(rowIndex, columnIndex, display)) break;
  }
  return builder.build(name, columnWidths);
}

export function parseXlsx(bytes: Uint8Array): WorkbookModel {
  const archive = readZip(bytes);
  const workbookSource = readZipText(archive, "xl/workbook.xml");
  if (!workbookSource) throw new Error("This Excel file has no workbook part.");
  const workbook = parseXml(workbookSource);
  const relationships = readRelationships(archive, "xl/workbook.xml");
  const properties = firstChild(workbook, "workbookPr");
  const date1904 = properties
    ? /^(?:1|true)$/.test(attribute(properties, "date1904") ?? "")
    : false;
  const sharedStrings = readSharedStrings(archive);
  const styles = readCellStyles(archive);
  const sheetsElement = firstChild(workbook, "sheets");
  const sheets: SheetModel[] = [];
  for (const sheet of sheetsElement ? childElements(sheetsElement, "sheet") : []) {
    const name = attribute(sheet, "name") ?? `Sheet ${sheets.length + 1}`;
    const relationship = relationships.targets.get(prefixedAttribute(sheet, "id") ?? "");
    if (!relationship || relationship.external) continue;
    const source = readZipText(archive, relationship.target);
    // Chart sheets and dialog sheets have no cell data.
    if (!source || !/<(?:\w+:)?worksheet\b/.test(source)) continue;
    sheets.push(parseExcelSheet(source, name, sharedStrings, styles, date1904));
  }
  return { sheets };
}

// ── OpenDocument spreadsheet ───────────────────────────────────────────────

function odsCellText(cell: XmlElement): string {
  const type = attribute(cell, "value-type");
  const paragraphs = childElements(cell, "p");
  if (paragraphs.length > 0) return paragraphs.map((paragraph) => odfText(paragraph)).join("\n");
  switch (type) {
    case "float":
    case "currency":
      return formatNumber(Number(attribute(cell, "value")));
    case "percentage":
      return `${formatNumber(Number(attribute(cell, "value")) * 100)}%`;
    case "date":
      return attribute(cell, "date-value") ?? "";
    case "time":
      return attribute(cell, "time-value") ?? "";
    case "boolean":
      return attribute(cell, "boolean-value") === "true" ? "TRUE" : "FALSE";
    default:
      return "";
  }
}

/** Text of an OpenDocument text element, expanding `text:s`, tabs and line breaks. */
export function odfText(element: XmlElement): string {
  let text = "";
  for (const child of element.children) {
    if (typeof child === "string") {
      text += child;
      continue;
    }
    switch (localName(child.name)) {
      case "s":
        text += " ".repeat(Math.max(1, Number(attribute(child, "c") ?? 1)));
        break;
      case "tab":
        text += "\t";
        break;
      case "line-break":
        text += "\n";
        break;
      case "note":
      case "annotation":
        break;
      default:
        text += odfText(child);
    }
  }
  return text;
}

const MAX_REPEAT = 10_000;

function parseOdsTable(table: XmlElement): SheetModel {
  const builder = new SheetBuilder();
  const name = attribute(table, "name") ?? "Sheet";
  const rows: XmlElement[] = [];
  const collectRows = (container: XmlElement) => {
    for (const child of container.children) {
      if (!isElement(child)) continue;
      const local = localName(child.name);
      if (local === "table-row") rows.push(child);
      else if (
        local === "table-rows" ||
        local === "table-header-rows" ||
        local === "table-row-group"
      ) {
        collectRows(child);
      }
    }
  };
  collectRows(table);

  let rowIndex = 0;
  outer: for (const row of rows) {
    const repeat = Math.max(1, Number(attribute(row, "number-rows-repeated") ?? 1));
    const values: { column: number; text: string }[] = [];
    let column = 0;
    for (const cell of row.children) {
      if (!isElement(cell)) continue;
      const local = localName(cell.name);
      if (local !== "table-cell" && local !== "covered-table-cell") continue;
      const columnRepeat = Math.max(1, Number(attribute(cell, "number-columns-repeated") ?? 1));
      const text = local === "table-cell" ? odsCellText(cell) : "";
      if (text !== "") {
        for (let offset = 0; offset < Math.min(columnRepeat, MAX_REPEAT); offset += 1) {
          values.push({ column: column + offset, text });
        }
      }
      column += columnRepeat;
      if (column >= SHEET_MAX_COLUMNS * 4) break;
    }
    // Trailing filler rows repeat a million times with nothing in them.
    if (values.length === 0) {
      rowIndex += repeat;
      continue;
    }
    for (let offset = 0; offset < Math.min(repeat, MAX_REPEAT); offset += 1) {
      for (const value of values) {
        if (!builder.set(rowIndex, value.column, value.text)) break outer;
      }
      rowIndex += 1;
    }
    if (repeat > MAX_REPEAT) rowIndex += repeat - MAX_REPEAT;
  }
  return builder.build(name, null);
}

export function parseOdsContent(content: XmlElement): WorkbookModel {
  const spreadsheet = findDescendant(content, "spreadsheet");
  const tables = spreadsheet ? findDescendants(spreadsheet, "table") : [];
  return {
    sheets: tables
      .filter((table) => table.name === "table:table" || localName(table.name) === "table")
      .map(parseOdsTable),
  };
}

export function readOdfContent(archive: ZipArchive): XmlElement {
  const source = readZipText(archive, "content.xml");
  if (!source) throw new Error("This OpenDocument file has no content.");
  return parseXml(source);
}

export function parseOds(bytes: Uint8Array): WorkbookModel {
  return parseOdsContent(readOdfContent(readZip(bytes)));
}

/** Text of the first matching element, for metadata lookups. */
export function elementText(root: XmlElement, name: string): string | null {
  const element = findDescendant(root, name);
  return element ? textContent(element).trim() || null : null;
}
