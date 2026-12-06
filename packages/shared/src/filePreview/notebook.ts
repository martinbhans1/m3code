import { decodeText } from "./bytes.ts";

/**
 * Jupyter notebooks (.ipynb, nbformat 4 and the older 3) reduced to cells with
 * their outputs. Outputs keep only what both platforms can show safely: text,
 * PNG/JPEG/GIF pictures, SVG markup, Markdown and errors. HTML outputs fall
 * back to their plain-text representation.
 */

export type NotebookOutput =
  | { readonly kind: "text"; readonly text: string; readonly stream?: "stdout" | "stderr" }
  | { readonly kind: "image"; readonly mimeType: string; readonly base64: string }
  | { readonly kind: "svg"; readonly svg: string }
  | { readonly kind: "markdown"; readonly markdown: string }
  | {
      readonly kind: "error";
      readonly name: string;
      readonly message: string;
      readonly traceback: string;
    };

export interface NotebookCell {
  readonly kind: "markdown" | "code" | "raw";
  readonly source: string;
  readonly executionCount: number | null;
  readonly outputs: ReadonlyArray<NotebookOutput>;
}

export interface NotebookModel {
  readonly language: string;
  readonly cells: ReadonlyArray<NotebookCell>;
}

/** Notebooks can embed megabytes of output per cell; keep each text output bounded. */
const MAX_OUTPUT_TEXT = 200_000;

function joinSource(value: unknown): string {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.filter((part) => typeof part === "string").join("");
  return "";
}

// oxlint-disable-next-line no-control-regex
const ANSI_PATTERN = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;

export function stripAnsi(text: string): string {
  return text.replace(ANSI_PATTERN, "");
}

function bounded(text: string): string {
  return text.length > MAX_OUTPUT_TEXT
    ? `${text.slice(0, MAX_OUTPUT_TEXT)}\n… (output truncated)`
    : text;
}

function convertOutput(output: Record<string, unknown>): NotebookOutput | null {
  const type = output.output_type;
  if (type === "stream") {
    const stream = output.name === "stderr" ? "stderr" : "stdout";
    return { kind: "text", text: bounded(stripAnsi(joinSource(output.text))), stream };
  }
  if (type === "error" || type === "pyerr") {
    const traceback = Array.isArray(output.traceback)
      ? output.traceback.filter((line): line is string => typeof line === "string").join("\n")
      : "";
    return {
      kind: "error",
      name: String(output.ename ?? "Error"),
      message: String(output.evalue ?? ""),
      traceback: bounded(stripAnsi(traceback)),
    };
  }
  // nbformat 4 keeps rich output in `data`; nbformat 3 put it on the output itself.
  const data = (output.data && typeof output.data === "object" ? output.data : output) as Record<
    string,
    unknown
  >;
  for (const mimeType of ["image/png", "image/jpeg", "image/gif"]) {
    const value = data[mimeType] ?? data[mimeType.split("/")[1]!];
    const base64 = joinSource(value).replace(/\s+/g, "");
    if (base64) return { kind: "image", mimeType, base64 };
  }
  const svg = joinSource(data["image/svg+xml"] ?? data.svg);
  if (svg) return { kind: "svg", svg };
  const markdown = joinSource(data["text/markdown"]);
  if (markdown) return { kind: "markdown", markdown: bounded(markdown) };
  const text = joinSource(data["text/plain"] ?? data.text);
  if (text) return { kind: "text", text: bounded(stripAnsi(text)) };
  return null;
}

export function parseNotebook(source: string): NotebookModel {
  let parsed: unknown;
  try {
    parsed = JSON.parse(source);
  } catch {
    throw new Error("This notebook is not valid JSON.");
  }
  if (!parsed || typeof parsed !== "object") throw new Error("This is not a Jupyter notebook.");
  const notebook = parsed as Record<string, unknown>;
  const metadata = (notebook.metadata ?? {}) as Record<string, unknown>;
  const languageInfo = (metadata.language_info ?? {}) as Record<string, unknown>;
  const kernelSpec = (metadata.kernelspec ?? {}) as Record<string, unknown>;
  const language = String(languageInfo.name ?? kernelSpec.language ?? "python");

  const rawCells: unknown[] = Array.isArray(notebook.cells)
    ? notebook.cells
    : Array.isArray(notebook.worksheets)
      ? (notebook.worksheets as Array<Record<string, unknown>>).flatMap((sheet) =>
          Array.isArray(sheet.cells) ? sheet.cells : [],
        )
      : [];
  if (!Array.isArray(notebook.cells) && !Array.isArray(notebook.worksheets)) {
    throw new Error("This is not a Jupyter notebook.");
  }

  const cells: NotebookCell[] = [];
  for (const raw of rawCells) {
    if (!raw || typeof raw !== "object") continue;
    const cell = raw as Record<string, unknown>;
    const type = cell.cell_type;
    const kind =
      type === "markdown" || type === "heading" ? "markdown" : type === "code" ? "code" : "raw";
    let cellSource = joinSource(cell.source ?? cell.input);
    if (type === "heading") cellSource = `${"#".repeat(Number(cell.level ?? 1))} ${cellSource}`;
    const outputs = Array.isArray(cell.outputs)
      ? cell.outputs.flatMap((output) => {
          if (!output || typeof output !== "object") return [];
          const converted = convertOutput(output as Record<string, unknown>);
          return converted ? [converted] : [];
        })
      : [];
    const count = cell.execution_count ?? cell.prompt_number;
    cells.push({
      kind,
      source: cellSource,
      executionCount: typeof count === "number" ? count : null,
      outputs,
    });
  }
  return { language, cells };
}

export function parseNotebookBytes(bytes: Uint8Array): NotebookModel {
  return parseNotebook(decodeText(bytes));
}
