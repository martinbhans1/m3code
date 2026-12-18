import { it, expect } from "vite-plus/test";
import {
  councilPrefix,
  delegateToken,
  expandDelegationPrompt,
  readCouncilPrefix,
} from "./delegationPrompt.ts";
it("leaves file references, ordinary mentions and quoted markup alone", () => {
  for (const text of [
    "@astra check @src/foo.ts",
    "/councils",
    "Explain `[delegate:x/y]`",
    "[delegate:invalid]",
    "```txt\n[delegate:x/y] check\n```",
    "> [worktree:x/y] review",
  ]) {
    expect(expandDelegationPrompt(text)).toBe(text);
  }
});
it("passes each explicit selection with a stable distinct request ID", () => {
  const text =
    delegateToken("codex/astra") + " review " + delegateToken("claude/opus", true) + " implement";
  const expanded = expandDelegationPrompt(text, "msg");
  expect(expanded).toContain('{"requestId":"msg-0","model":"codex/astra","envMode":"local"}');
  expect(expanded).toContain('{"requestId":"msg-1","model":"claude/opus","envMode":"worktree"}');
  expect(expanded).toContain(text);
});
it("preserves the exact panel and multiline question", () => {
  const models = ["codex/astra", "second/opus"];
  const question = "Which?\nExplain.";
  const prefix = councilPrefix(models);
  expect(readCouncilPrefix(prefix + question)).toEqual({ ids: models, length: prefix.length });
  const expanded = expandDelegationPrompt(prefix + question);
  expect(expanded).toContain(JSON.stringify(models));
  expect(expanded.endsWith(question)).toBe(true);
});
