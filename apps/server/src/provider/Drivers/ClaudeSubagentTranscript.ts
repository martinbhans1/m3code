/**
 * A Claude subagent's own working — its brief, text, thinking and tool calls —
 * read from the transcript Claude Code writes for it on disk.
 *
 * Claude Code appends every message a subagent produces to
 * `<store>/<encoded cwd>/<session id>/subagents/agent-<task id>.jsonl` as it
 * goes, so one reader serves a subagent that is still running, one that has
 * finished, and one from before an app restart. Nothing of it passes through
 * the thread's event log: a subagent can run for an hour and write megabytes,
 * and only the person who opens it pays for reading it.
 *
 * @module ClaudeSubagentTranscript
 */
import type {
  ClaudeSettings,
  OrchestrationSubagentTranscript,
  OrchestrationSubagentTranscriptEntry,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { encodeClaudeProjectDirName, resolveClaudeSessionStorePath } from "./ClaudeHome.ts";

/** Entries kept, newest last; older ones are counted, not sent. */
export const SUBAGENT_TRANSCRIPT_MAX_ENTRIES = 300;
const MAX_TEXT_CHARS = 4_000;
const MAX_TOOL_OUTPUT_CHARS = 1_500;
const MAX_TOOL_INPUT_CHARS = 300;

export const EMPTY_SUBAGENT_TRANSCRIPT: OrchestrationSubagentTranscript = {
  found: false,
  entries: [],
  omittedEntries: 0,
};

/** Task ids name a file, so only plain ids are ever turned into a path. */
const SAFE_TASK_ID = /^[A-Za-z0-9_-]{1,128}$/;
const SAFE_SESSION_ID = /^[A-Za-z0-9-]{1,128}$/;

function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/** The one argument that says what a tool call is about. */
const TOOL_INPUT_KEYS = [
  "command",
  "file_path",
  "path",
  "pattern",
  "url",
  "query",
  "description",
  "prompt",
] as const;

function summarizeToolInput(input: unknown): string {
  const record = asRecord(input);
  if (!record) return "";
  for (const key of TOOL_INPUT_KEYS) {
    const value = record[key];
    if (typeof value === "string" && value.trim()) {
      return clip(value.trim(), MAX_TOOL_INPUT_CHARS);
    }
  }
  try {
    return clip(JSON.stringify(record), MAX_TOOL_INPUT_CHARS);
  } catch {
    return "";
  }
}

function toolResultText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((block) => {
      const record = asRecord(block);
      return record?.type === "text" && typeof record.text === "string" ? record.text : "";
    })
    .filter((text) => text.length > 0)
    .join("\n");
}

type MutableToolEntry = {
  kind: "tool";
  at: string | null;
  toolUseId: string;
  name: string;
  input: string;
  status: "running" | "completed" | "failed";
  output: string | null;
};

/**
 * Turns a subagent transcript (JSON lines) into readable steps. Lines that are
 * not conversation (attachments, request bookkeeping) are skipped, and so is a
 * last line still being written.
 */
export function parseClaudeSubagentTranscript(
  jsonl: string,
  maxEntries: number = SUBAGENT_TRANSCRIPT_MAX_ENTRIES,
): OrchestrationSubagentTranscript {
  const entries: Array<OrchestrationSubagentTranscriptEntry | MutableToolEntry> = [];
  const tools = new Map<string, MutableToolEntry>();

  for (const line of jsonl.split("\n")) {
    if (!line.trim()) continue;
    let record: Record<string, unknown> | undefined;
    try {
      record = asRecord(JSON.parse(line));
    } catch {
      continue;
    }
    if (!record || (record.type !== "user" && record.type !== "assistant")) continue;
    if (record.isMeta === true) continue;
    const at = typeof record.timestamp === "string" ? record.timestamp : null;
    const content = asRecord(record.message)?.content;

    if (record.type === "user") {
      if (typeof content === "string") {
        if (content.trim()) {
          entries.push({ kind: "prompt", at, text: clip(content.trim(), MAX_TEXT_CHARS) });
        }
        continue;
      }
      if (!Array.isArray(content)) continue;
      for (const block of content) {
        const item = asRecord(block);
        if (item?.type === "tool_result" && typeof item.tool_use_id === "string") {
          const tool = tools.get(item.tool_use_id);
          if (!tool) continue;
          tool.status = item.is_error === true ? "failed" : "completed";
          const output = toolResultText(item.content).trim();
          tool.output = output ? clip(output, MAX_TOOL_OUTPUT_CHARS) : null;
        } else if (item?.type === "text" && typeof item.text === "string" && item.text.trim()) {
          entries.push({ kind: "prompt", at, text: clip(item.text.trim(), MAX_TEXT_CHARS) });
        }
      }
      continue;
    }

    if (!Array.isArray(content)) continue;
    for (const block of content) {
      const item = asRecord(block);
      if (!item) continue;
      if (item.type === "text" && typeof item.text === "string" && item.text.trim()) {
        entries.push({ kind: "text", at, text: clip(item.text.trim(), MAX_TEXT_CHARS) });
      } else if (
        item.type === "thinking" &&
        typeof item.thinking === "string" &&
        item.thinking.trim()
      ) {
        entries.push({ kind: "thinking", at, text: clip(item.thinking.trim(), MAX_TEXT_CHARS) });
      } else if (item.type === "tool_use" && typeof item.id === "string") {
        const tool: MutableToolEntry = {
          kind: "tool",
          at,
          toolUseId: item.id,
          name: typeof item.name === "string" ? item.name : "Tool",
          input: summarizeToolInput(item.input),
          status: "running",
          output: null,
        };
        tools.set(item.id, tool);
        entries.push(tool);
      }
    }
  }

  const omittedEntries = Math.max(0, entries.length - maxEntries);
  return {
    found: true,
    entries: omittedEntries > 0 ? entries.slice(omittedEntries) : entries,
    omittedEntries,
  };
}

/**
 * Finds the transcript file. The thread's current session is tried first; a
 * subagent from an earlier session of the same thread (one replaced after a
 * failed resume) is found by looking through the workspace's other sessions.
 * Agent ids are random, so a match elsewhere is the same subagent.
 */
const findClaudeSubagentTranscriptPath = Effect.fn("findClaudeSubagentTranscriptPath")(
  function* (input: {
    readonly config: Pick<ClaudeSettings, "homePath">;
    readonly environment: NodeJS.ProcessEnv | undefined;
    readonly cwd: string | undefined;
    readonly sessionId: string | undefined;
    readonly taskId: string;
  }): Effect.fn.Return<string | undefined, never, FileSystem.FileSystem | Path.Path> {
    if (!SAFE_TASK_ID.test(input.taskId)) return undefined;
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const store = yield* resolveClaudeSessionStorePath(input.config, input.environment);
    const sessionId =
      input.sessionId && SAFE_SESSION_ID.test(input.sessionId) ? input.sessionId : undefined;
    const fileName = `agent-${input.taskId}.jsonl`;
    const exists = (candidate: string) =>
      fileSystem.exists(candidate).pipe(Effect.orElseSucceed(() => false));
    const firstExisting = Effect.fn("firstExisting")(function* (candidates: ReadonlyArray<string>) {
      for (const candidate of candidates) {
        if (yield* exists(candidate)) return candidate;
      }
      return undefined;
    });
    const listDir = (dir: string) =>
      fileSystem.readDirectory(dir).pipe(Effect.orElseSucceed((): Array<string> => []));

    if (input.cwd) {
      const projectDir = path.join(store, encodeClaudeProjectDirName(input.cwd));
      if (sessionId) {
        const direct = path.join(projectDir, sessionId, "subagents", fileName);
        if (yield* exists(direct)) return direct;
      }
      const sessions = yield* listDir(projectDir);
      const found = yield* firstExisting(
        sessions
          .filter((name) => SAFE_SESSION_ID.test(name))
          .map((name) => path.join(projectDir, name, "subagents", fileName)),
      );
      if (found) return found;
    }
    if (!sessionId) return undefined;
    // Without a workspace, the session id alone still names one folder.
    const projects = yield* listDir(store);
    return yield* firstExisting(
      projects.map((name) => path.join(store, name, sessionId, "subagents", fileName)),
    );
  },
);

/**
 * Reads transcripts and remembers the last few by file size and change time,
 * so a view that polls a quiet subagent costs a `stat`, not a re-parse.
 */
export const makeClaudeSubagentTranscriptReader = Effect.fn("makeClaudeSubagentTranscriptReader")(
  function* (options: {
    readonly config: Pick<ClaudeSettings, "homePath">;
    readonly environment: NodeJS.ProcessEnv | undefined;
  }) {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const cache = new Map<
      string,
      { readonly stamp: string; readonly transcript: OrchestrationSubagentTranscript }
    >();
    const CACHE_SIZE = 16;

    return Effect.fn("readClaudeSubagentTranscript")(function* (input: {
      readonly cwd: string | undefined;
      readonly sessionId: string | undefined;
      readonly taskId: string;
    }) {
      const filePath = yield* findClaudeSubagentTranscriptPath({
        ...options,
        ...input,
      }).pipe(
        Effect.provideService(FileSystem.FileSystem, fileSystem),
        Effect.provideService(Path.Path, path),
      );
      if (!filePath) return EMPTY_SUBAGENT_TRANSCRIPT;
      const info = yield* fileSystem.stat(filePath).pipe(Effect.option);
      if (info._tag === "None") return EMPTY_SUBAGENT_TRANSCRIPT;
      const mtime = info.value.mtime._tag === "Some" ? info.value.mtime.value.getTime() : 0;
      const stamp = `${String(info.value.size)}:${mtime}`;
      const cached = cache.get(filePath);
      if (cached && cached.stamp === stamp) {
        cache.delete(filePath);
        cache.set(filePath, cached);
        return cached.transcript;
      }
      const text = yield* fileSystem.readFileString(filePath).pipe(Effect.option);
      if (text._tag === "None") return EMPTY_SUBAGENT_TRANSCRIPT;
      const transcript = parseClaudeSubagentTranscript(text.value);
      cache.delete(filePath);
      cache.set(filePath, { stamp, transcript });
      while (cache.size > CACHE_SIZE) {
        const oldest = cache.keys().next().value;
        if (oldest === undefined) break;
        cache.delete(oldest);
      }
      return transcript;
    });
  },
);
