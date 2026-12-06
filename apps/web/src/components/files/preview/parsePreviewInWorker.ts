import type { RgbaImage } from "@t3tools/shared/filePreview/image";
import type { ParsedPreview, ParsedPreviewKind } from "@t3tools/shared/filePreview/parse";

import PreviewWorker from "./filePreview.worker.ts?worker";
import type {
  PreviewWorkerRequest,
  PreviewWorkerResponse,
  PreviewWorkerResult,
} from "./filePreview.worker.ts";

/**
 * One shared preview worker, started on first use and stopped after a minute
 * idle so an open preview does not pin its memory forever.
 */

const IDLE_TIMEOUT_MS = 60_000;

let worker: Worker | null = null;
let idleTimer: ReturnType<typeof setTimeout> | null = null;
let nextId = 1;
const pending = new Map<
  number,
  { resolve: (result: PreviewWorkerResult) => void; reject: (error: Error) => void }
>();

function failAll(message: string) {
  for (const request of pending.values()) request.reject(new Error(message));
  pending.clear();
}

function ensureWorker(): Worker {
  if (idleTimer) {
    clearTimeout(idleTimer);
    idleTimer = null;
  }
  if (worker) return worker;
  const created = new PreviewWorker();
  created.addEventListener("message", (event: MessageEvent<PreviewWorkerResponse>) => {
    const request = pending.get(event.data.id);
    if (!request) return;
    pending.delete(event.data.id);
    if (event.data.ok) request.resolve(event.data.result);
    else request.reject(new Error(event.data.error));
    scheduleIdleStop();
  });
  created.addEventListener("error", () => {
    failAll("The preview reader stopped unexpectedly.");
    created.terminate();
    if (worker === created) worker = null;
  });
  worker = created;
  return created;
}

function scheduleIdleStop() {
  if (pending.size > 0 || idleTimer) return;
  idleTimer = setTimeout(() => {
    idleTimer = null;
    if (pending.size > 0) return;
    worker?.terminate();
    worker = null;
  }, IDLE_TIMEOUT_MS);
}

type RequestBody = PreviewWorkerRequest extends infer R
  ? R extends PreviewWorkerRequest
    ? Omit<R, "id">
    : never
  : never;

function request(body: RequestBody): Promise<PreviewWorkerResult> {
  const id = nextId++;
  const target = ensureWorker();
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    // Copied, not transferred: callers keep their bytes for re-parsing and
    // nested previews.
    // oxlint-disable-next-line unicorn/require-post-message-target-origin -- a Worker, not a window
    target.postMessage({ ...body, id } as PreviewWorkerRequest);
  });
}

export async function parsePreviewInWorker(
  kind: ParsedPreviewKind,
  bytes: Uint8Array,
  name: string,
): Promise<ParsedPreview> {
  const result = await request({ op: "parse", kind, name, bytes });
  if (result.op !== "parse") throw new Error("Unexpected preview result.");
  return result.preview;
}

export async function decodeTiffInWorker(bytes: Uint8Array): Promise<RgbaImage> {
  const result = await request({ op: "tiff", bytes });
  if (result.op !== "tiff") throw new Error("Unexpected preview result.");
  return result.image;
}
