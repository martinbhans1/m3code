import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { encodeClaudeProjectDirName } from "./ClaudeHome.ts";
import {
  makeClaudeSubagentTranscriptReader,
  parseClaudeSubagentTranscript,
} from "./ClaudeSubagentTranscript.ts";

const line = (value: unknown) => JSON.stringify(value);
const TRANSCRIPT = [
  line({
    type: "user",
    timestamp: "2026-12-12T07:05:52.000Z",
    message: { role: "user", content: "Find why login redirects twice." },
  }),
  line({ type: "attachment", attachment: { type: "skill_listing" } }),
  line({ type: "api-request", params: {} }),
  line({
    type: "assistant",
    timestamp: "2026-12-12T07:05:53.000Z",
    message: { content: [{ type: "thinking", thinking: "" }] },
  }),
  line({
    type: "assistant",
    timestamp: "2026-12-12T07:05:54.000Z",
    message: { content: [{ type: "thinking", thinking: "Start with the auth module." }] },
  }),
  line({
    type: "assistant",
    timestamp: "2026-12-12T07:05:55.000Z",
    message: {
      content: [{ type: "tool_use", id: "toolu_1", name: "Grep", input: { pattern: "redirect(" } }],
    },
  }),
  line({
    type: "assistant",
    timestamp: "2026-12-12T07:05:55.500Z",
    message: {
      content: [{ type: "tool_use", id: "toolu_2", name: "Bash", input: { command: "pnpm test" } }],
    },
  }),
  line({
    type: "user",
    isMeta: true,
    message: { content: [{ type: "text", text: "<system-reminder>noise</system-reminder>" }] },
  }),
  line({
    type: "user",
    timestamp: "2026-12-12T07:05:56.000Z",
    message: {
      content: [
        {
          type: "tool_result",
          tool_use_id: "toolu_1",
          content: [{ type: "text", text: "src/auth.ts:12: redirect(" }],
        },
        { type: "tool_result", tool_use_id: "toolu_2", is_error: true, content: "exit 1" },
      ],
    },
  }),
  line({
    type: "assistant",
    timestamp: "2026-12-12T07:05:57.000Z",
    message: { content: [{ type: "text", text: "The guard runs twice." }] },
  }),
  // The CLI is still writing this one.
  '{"type":"assistant","message":{"content":[{"type":"te',
].join("\n");

describe("parseClaudeSubagentTranscript", () => {
  it("reads the brief, thinking, tool calls with their outcome, and text, in order", () => {
    const transcript = parseClaudeSubagentTranscript(TRANSCRIPT);
    assert.isTrue(transcript.found);
    assert.equal(transcript.omittedEntries, 0);
    assert.deepEqual(transcript.entries, [
      {
        kind: "prompt",
        at: "2026-12-12T07:05:52.000Z",
        text: "Find why login redirects twice.",
      },
      { kind: "thinking", at: "2026-12-12T07:05:54.000Z", text: "Start with the auth module." },
      {
        kind: "tool",
        at: "2026-12-12T07:05:55.000Z",
        toolUseId: "toolu_1",
        name: "Grep",
        input: "redirect(",
        status: "completed",
        output: "src/auth.ts:12: redirect(",
      },
      {
        kind: "tool",
        at: "2026-12-12T07:05:55.500Z",
        toolUseId: "toolu_2",
        name: "Bash",
        input: "pnpm test",
        status: "failed",
        output: "exit 1",
      },
      { kind: "text", at: "2026-12-12T07:05:57.000Z", text: "The guard runs twice." },
    ]);
  });

  it("keeps the newest entries and counts the rest", () => {
    const transcript = parseClaudeSubagentTranscript(TRANSCRIPT, 2);
    assert.equal(transcript.omittedEntries, 3);
    assert.deepEqual(
      transcript.entries.map((entry) => entry.kind),
      ["tool", "text"],
    );
  });

  it("shows a tool still running until its result arrives", () => {
    const transcript = parseClaudeSubagentTranscript(
      line({
        type: "assistant",
        message: {
          content: [{ type: "tool_use", id: "t", name: "Read", input: { file_path: "a" } }],
        },
      }),
    );
    assert.equal(transcript.entries[0]?.kind === "tool" && transcript.entries[0].status, "running");
  });
});

describe("makeClaudeSubagentTranscriptReader", () => {
  it.effect("finds a subagent under the thread's session, or any session of its workspace", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const configDir = yield* fileSystem.makeTempDirectoryScoped({ prefix: "claude-subagent-" });
      const cwd = "C:\\work\\repo";
      const sessionDir = path.join(
        configDir,
        "projects",
        encodeClaudeProjectDirName(cwd),
        "11111111-2222-3333-4444-555555555555",
        "subagents",
      );
      yield* fileSystem.makeDirectory(sessionDir, { recursive: true });
      yield* fileSystem.writeFileString(path.join(sessionDir, "agent-a1b2.jsonl"), TRANSCRIPT);

      const read = yield* makeClaudeSubagentTranscriptReader({
        config: { homePath: "" },
        environment: { CLAUDE_CONFIG_DIR: configDir },
      });
      const live = yield* read({
        cwd,
        sessionId: "11111111-2222-3333-4444-555555555555",
        taskId: "a1b2",
      });
      assert.equal(live.entries.length, 5);
      // The thread has since moved to another session; the old one still holds it.
      const moved = yield* read({
        cwd,
        sessionId: "99999999-2222-3333-4444-555555555555",
        taskId: "a1b2",
      });
      assert.equal(moved.entries.length, 5);
      const noCwd = yield* read({
        cwd: undefined,
        sessionId: "11111111-2222-3333-4444-555555555555",
        taskId: "a1b2",
      });
      assert.isTrue(noCwd.found);

      assert.isFalse((yield* read({ cwd, sessionId: undefined, taskId: "missing" })).found);
      // A task id is never allowed to walk out of the store.
      assert.isFalse((yield* read({ cwd, sessionId: undefined, taskId: "../../x" })).found);
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});
