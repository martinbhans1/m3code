// @effect-diagnostics nodeBuiltinImport:off
/**
 * Best-effort provider diagnostics. All streams for a directory share a bounded
 * batch, a rotation owner per thread and one timer only while work is pending.
 */
import fs from "node:fs";
import path from "node:path";

import type { ThreadId } from "@t3tools/contracts";
import { RotatingFileSink } from "@t3tools/shared/logging";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";

import { toSafeThreadAttachmentSegment } from "../../attachmentStore.ts";

const MAX_CACHED_SINKS = 128;
const MAX_PENDING_RECORDS = 512;
const MAX_PENDING_BYTES = 1024 * 1024;
const encodeUnknownJsonString = Schema.encodeUnknownEffect(Schema.UnknownFromJsonString);

export type EventNdjsonStream = "native" | "canonical" | "orchestration";

export interface EventNdjsonLogger {
  readonly filePath: string;
  write: (event: unknown, threadId: ThreadId | null) => Effect.Effect<void>;
  close: () => Effect.Effect<void>;
}

export interface EventNdjsonLoggerOptions {
  readonly stream: EventNdjsonStream;
  readonly maxBytes?: number;
  readonly maxFiles?: number;
  readonly batchWindowMs?: number;
}

function logWarning(message: string, context: Record<string, unknown>): Effect.Effect<void> {
  return Effect.logWarning(message, context).pipe(
    Effect.annotateLogs({ scope: "provider-observability" }),
  );
}

// The provider runtime still receives every event. Only redundant incremental
// diagnostics are skipped, before serialization, so final messages, tool
// results, failures and unknown/malformed event shapes stay inspectable.
const transientCanonical = new Set([
  "content.delta",
  "hook.progress",
  "item.updated",
  "task.progress",
  "tool.progress",
  "turn.proposed.delta",
]);
const transientMethods = new Set([
  "item/agentMessage/delta",
  "item/commandExecution/outputDelta",
  "item/fileChange/outputDelta",
  "item/plan/delta",
  "item/reasoning/summaryTextDelta",
  "item/reasoning/textDelta",
  "thread/realtime/outputAudio/delta",
  "thread/realtime/transcript/delta",
  "claude/stream_event/content_block_delta",
]);
function field(object: unknown, key: string): unknown {
  return object !== null && typeof object === "object" ? Reflect.get(object, key) : undefined;
}

function transient(stream: EventNdjsonStream, record: unknown): boolean {
  if (stream === "orchestration") return false;
  try {
    if (stream === "canonical") {
      const type = field(record, "type");
      return typeof type === "string" && transientCanonical.has(type);
    }
    const event = field(record, "event") ?? record;
    const method = field(event, "method");
    if (
      typeof method === "string" &&
      (transientMethods.has(method) ||
        method.startsWith("claude/stream_event/content_block_delta/"))
    )
      return true;
    const type = field(event, "type");
    if (type === "message.part.delta") return true;
    const payload = field(event, "payload");
    if (method === "session/update") {
      const update = field(field(payload, "update"), "sessionUpdate");
      return update === "agent_message_chunk" || update === "agent_thought_chunk";
    }
    if (type === "message.part.updated") {
      const part = field(field(field(payload, "properties"), "part"), "type");
      return part === "text" || part === "reasoning";
    }
    return false;
  } catch {
    return false;
  }
}

export const makeEventLogStore = Effect.fn("makeEventLogStore")(function* (
  filePath: string,
  options: Omit<EventNdjsonLoggerOptions, "stream"> = {},
) {
  const maxBytes = options.maxBytes ?? 10 * 1024 * 1024;
  const maxFiles = options.maxFiles ?? 10;
  const batchWindowMs = options.batchWindowMs ?? 200;
  const directory = path.dirname(filePath);
  const directoryReady = yield* Effect.try({
    try: () => fs.mkdirSync(directory, { recursive: true }),
    catch: (cause) => ({ _tag: "ProviderDirectoryError" as const, cause }),
  }).pipe(
    Effect.as(true),
    Effect.catch((error) =>
      logWarning("failed to create provider event log directory", { filePath, error }).pipe(
        Effect.as(false),
      ),
    ),
  );
  if (!directoryReady) return undefined;

  const scope = yield* Scope.make();
  const sinks = new Map<string, RotatingFileSink>();
  const pending = new Map<string, string[]>();
  let pendingBytes = 0;
  let count = 0;
  let scheduled = false;
  let closed = false;

  // A whole drain is synchronous with respect to writes and shutdown. Sinks
  // hold rotation sizes, not open descriptors. Eviction is safe because the
  // next sink reconstructs its size from disk.
  const flush = Effect.suspend(() => {
    const errors: unknown[] = [];
    for (const [segment, lines] of pending) {
      try {
        let sink = sinks.get(segment);
        if (sink) sinks.delete(segment);
        else {
          sink = new RotatingFileSink({
            filePath: path.join(directory, segment + ".log"),
            maxBytes,
            maxFiles,
            throwOnError: true,
          });
          const oldest = sinks.keys().next().value;
          if (oldest !== undefined && sinks.size >= MAX_CACHED_SINKS) sinks.delete(oldest);
        }
        sinks.set(segment, sink);
        for (const line of lines) sink.write(line);
      } catch (error) {
        sinks.delete(segment);
        errors.push(error);
      }
    }
    pending.clear();
    count = 0;
    pendingBytes = 0;
    return errors.length
      ? logWarning("provider event log batch flush failed", {
          filePath,
          failures: errors.length,
          error: errors[0],
        })
      : Effect.void;
  });

  const onTimer = Effect.sleep(batchWindowMs).pipe(
    Effect.andThen(
      Effect.suspend(() => {
        scheduled = false;
        return flush;
      }),
    ),
  );
  const close = Effect.fn("closeEventLogStore")(function* () {
    closed = true;
    yield* Scope.close(scope, Exit.void);
    yield* flush;
    sinks.clear();
  }, Effect.uninterruptible);

  function logger(stream: EventNdjsonStream): EventNdjsonLogger {
    const label = stream === "native" ? "NTIVE" : "CANON";
    const write = Effect.fnUntraced(function* (event: unknown, threadId: ThreadId | null) {
      if (closed || transient(stream, event)) return;
      const message = yield* encodeUnknownJsonString(event).pipe(
        Effect.catch((error) =>
          logWarning("failed to serialize provider event log record", { error }).pipe(
            Effect.as(undefined),
          ),
        ),
      );
      if (!message) return;
      const timestamp = DateTime.formatIso(yield* DateTime.now);
      if (closed) return;
      const segment =
        (threadId === null ? null : toSafeThreadAttachmentSegment(threadId)) ?? "_global";
      const line = "[" + timestamp + "] " + label + ": " + message + "\n";
      const lines = pending.get(segment);
      if (lines) lines.push(line);
      else pending.set(segment, [line]);
      count++;
      pendingBytes += Buffer.byteLength(line);
      if (batchWindowMs <= 0 || count >= MAX_PENDING_RECORDS || pendingBytes >= MAX_PENDING_BYTES) {
        yield* flush;
      } else if (!scheduled) {
        scheduled = true;
        yield* Effect.forkIn(onTimer, scope, { startImmediately: true });
      }
    }, Effect.uninterruptible);
    return { filePath, write, close };
  }
  return { logger, close };
});

export const makeEventNdjsonLogger = Effect.fn("makeEventNdjsonLogger")(function* (
  filePath: string,
  options: EventNdjsonLoggerOptions,
): Effect.fn.Return<EventNdjsonLogger | undefined> {
  const store = yield* makeEventLogStore(filePath, options);
  return store?.logger(options.stream);
});
