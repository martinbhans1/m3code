/**
 * Which preview a file gets, decided from its name (and MIME type when the
 * name alone is not enough, as for chat attachments). Shared so the desktop
 * file panel, chat attachments and the phone agree on what each file is.
 */

export type FilePreviewKind =
  /** Plain text and source code: shown in the code viewer. */
  | "text"
  | "markdown"
  | "html"
  | "svg"
  | "mermaid"
  /** Raster images the platform decodes itself (PNG, JPEG, GIF, WebP, AVIF, BMP, ICO). */
  | "image"
  /** HEIC/HEIF photos, which browsers cannot decode natively. */
  | "heic"
  | "tiff"
  | "pdf"
  | "delimited"
  | "docx"
  | "xlsx"
  | "pptx"
  | "odt"
  | "ods"
  | "odp"
  | "rtf"
  | "epub"
  | "notebook"
  | "zip"
  | "sqlite"
  | "font";

const EXTENSION_KINDS: Record<string, FilePreviewKind> = {
  md: "markdown",
  mdx: "markdown",
  markdown: "markdown",
  html: "html",
  htm: "html",
  xhtml: "html",
  svg: "svg",
  mmd: "mermaid",
  mermaid: "mermaid",
  png: "image",
  jpg: "image",
  jpeg: "image",
  jfif: "image",
  gif: "image",
  webp: "image",
  avif: "image",
  bmp: "image",
  ico: "image",
  heic: "heic",
  heif: "heic",
  tif: "tiff",
  tiff: "tiff",
  pdf: "pdf",
  csv: "delimited",
  tsv: "delimited",
  tab: "delimited",
  docx: "docx",
  docm: "docx",
  dotx: "docx",
  xlsx: "xlsx",
  xlsm: "xlsx",
  xltx: "xlsx",
  pptx: "pptx",
  pptm: "pptx",
  potx: "pptx",
  odt: "odt",
  ott: "odt",
  ods: "ods",
  ots: "ods",
  odp: "odp",
  otp: "odp",
  rtf: "rtf",
  epub: "epub",
  ipynb: "notebook",
  zip: "zip",
  jar: "zip",
  whl: "zip",
  nupkg: "zip",
  vsix: "zip",
  sqlite: "sqlite",
  sqlite3: "sqlite",
  db: "sqlite",
  db3: "sqlite",
  ttf: "font",
  otf: "font",
  woff: "font",
  woff2: "font",
  ttc: "font",
};

const MIME_KINDS: Record<string, FilePreviewKind> = {
  "text/markdown": "markdown",
  "text/html": "html",
  "application/xhtml+xml": "html",
  "image/svg+xml": "svg",
  "image/heic": "heic",
  "image/heif": "heic",
  "image/tiff": "tiff",
  "application/pdf": "pdf",
  "text/csv": "delimited",
  "text/tab-separated-values": "delimited",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": "pptx",
  "application/vnd.oasis.opendocument.text": "odt",
  "application/vnd.oasis.opendocument.spreadsheet": "ods",
  "application/vnd.oasis.opendocument.presentation": "odp",
  "application/rtf": "rtf",
  "text/rtf": "rtf",
  "application/epub+zip": "epub",
  "application/x-ipynb+json": "notebook",
  "application/zip": "zip",
  "application/x-zip-compressed": "zip",
  "application/vnd.sqlite3": "sqlite",
  "application/x-sqlite3": "sqlite",
  "font/ttf": "font",
  "font/otf": "font",
  "font/woff": "font",
  "font/woff2": "font",
};

export function fileExtension(path: string): string {
  const name = path.split(/[?#]/, 1)[0]!.split(/[\\/]/).pop() ?? "";
  const dot = name.lastIndexOf(".");
  return dot <= 0 ? "" : name.slice(dot + 1).toLowerCase();
}

export function fileBaseName(path: string): string {
  return path.split(/[\\/]/).pop() ?? path;
}

export function filePreviewKind(path: string, mimeType?: string | null): FilePreviewKind {
  const byExtension = EXTENSION_KINDS[fileExtension(path)];
  if (byExtension) return byExtension;
  const mime = mimeType?.split(";", 1)[0]?.trim().toLowerCase();
  if (mime) {
    const byMime = MIME_KINDS[mime];
    if (byMime) return byMime;
    if (mime.startsWith("image/")) return "image";
  }
  return "text";
}

/**
 * Kinds whose preview needs the file's raw bytes rather than its text. The
 * text read is capped and refuses binary content, so these use the byte read.
 */
const BINARY_KINDS = new Set<FilePreviewKind>([
  "image",
  "heic",
  "tiff",
  "pdf",
  "delimited",
  "docx",
  "xlsx",
  "pptx",
  "odt",
  "ods",
  "odp",
  "rtf",
  "epub",
  "notebook",
  "zip",
  "sqlite",
  "font",
]);

export function previewNeedsBytes(kind: FilePreviewKind): boolean {
  return BINARY_KINDS.has(kind);
}

/** Kinds that still have a meaningful source view to toggle to. */
export function previewHasSource(kind: FilePreviewKind): boolean {
  return (
    kind === "markdown" ||
    kind === "html" ||
    kind === "svg" ||
    kind === "mermaid" ||
    kind === "delimited" ||
    kind === "notebook" ||
    kind === "rtf"
  );
}

export const FILE_PREVIEW_KIND_LABELS: Record<FilePreviewKind, string> = {
  text: "Text",
  markdown: "Markdown",
  html: "Web page",
  svg: "SVG image",
  mermaid: "Mermaid diagram",
  image: "Image",
  heic: "HEIC photo",
  tiff: "TIFF image",
  pdf: "PDF",
  delimited: "Table",
  docx: "Word document",
  xlsx: "Excel workbook",
  pptx: "PowerPoint presentation",
  odt: "OpenDocument text",
  ods: "OpenDocument spreadsheet",
  odp: "OpenDocument presentation",
  rtf: "Rich text",
  epub: "EPUB book",
  notebook: "Jupyter notebook",
  zip: "ZIP archive",
  sqlite: "SQLite database",
  font: "Font",
};

/** MIME type to hand a platform image decoder or blob for a given file name. */
export function imageMimeType(path: string): string {
  switch (fileExtension(path)) {
    case "jpg":
    case "jpeg":
    case "jfif":
      return "image/jpeg";
    case "gif":
      return "image/gif";
    case "webp":
      return "image/webp";
    case "avif":
      return "image/avif";
    case "bmp":
      return "image/bmp";
    case "ico":
      return "image/x-icon";
    case "svg":
      return "image/svg+xml";
    case "heic":
    case "heif":
      return "image/heic";
    case "tif":
    case "tiff":
      return "image/tiff";
    default:
      return "image/png";
  }
}
