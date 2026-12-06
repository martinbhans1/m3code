import { filePreviewKind, type FilePreviewKind } from "@t3tools/shared/filePreview";

/**
 * Small decisions the phone's file previews make, kept free of React Native so
 * they can be tested on their own.
 */

/** Kinds whose header offers a Preview / Source switch on the phone. */
export function previewOffersSourceToggle(kind: FilePreviewKind): boolean {
  return kind === "markdown" || kind === "svg" || kind === "mermaid" || kind === "delimited";
}

/** Kinds the phone reads as text (the capped text read is enough for them). */
export function previewReadsText(kind: FilePreviewKind): boolean {
  return (
    kind === "text" ||
    kind === "markdown" ||
    kind === "html" ||
    kind === "svg" ||
    kind === "mermaid"
  );
}

/**
 * Whether a chat attachment is drawn inline as a picture. Only images the
 * phone decodes itself qualify; HEIC, TIFF and every other file get a chip
 * that opens the full preview instead of a broken image.
 */
export function attachmentShowsInline(attachment: {
  readonly type: "image" | "file";
  readonly name: string;
  readonly mimeType: string;
}): boolean {
  return (
    attachment.type === "image" && filePreviewKind(attachment.name, attachment.mimeType) === "image"
  );
}

/** "2 attachments" for a queued message, whatever mix of files and pictures it carries. */
export function attachmentCountLabel(count: number): string {
  return `${count} ${count === 1 ? "attachment" : "attachments"}`;
}

/**
 * An absolute path for the signed-URL request. The server takes paths
 * relative to the conversation's folder, or absolute ones inside it; joining
 * keeps a link resolved against another project root pointing at the same file.
 */
export function joinWorkspacePath(cwd: string, relativePath: string): string {
  const separator = cwd.includes("\\") && !cwd.includes("/") ? "\\" : "/";
  const base = cwd.replace(/[\\/]+$/, "");
  const relative = relativePath.replace(/^\.?[\\/]+/, "").replace(/[\\/]/g, separator);
  if (relative.length === 0) return base;
  return `${base}${separator}${relative}`;
}

/** NUL bytes in the first stretch of a file mean it is not text. */
export function looksBinary(bytes: Uint8Array, sampleLength = 8192): boolean {
  const end = Math.min(bytes.length, sampleLength);
  for (let index = 0; index < end; index += 1) {
    if (bytes[index] === 0) return true;
  }
  return false;
}

/** A positive integer from a route parameter, or null. */
export function parseByteSizeParam(value: string | null | undefined): number | null {
  if (!value) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
}

/** File extension for a cached copy of a preview's bytes, so the OS picks the right decoder. */
export function cacheFileExtension(name: string, fallback: string): string {
  const match = name.match(/\.([a-z0-9]{1,8})$/i);
  return match ? match[1]!.toLowerCase() : fallback;
}
