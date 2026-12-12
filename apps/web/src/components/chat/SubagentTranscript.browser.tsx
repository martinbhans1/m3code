import "../../index.css";

import type { OrchestrationSubagentTranscript } from "@t3tools/contracts";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { cleanup, render } from "vitest-browser-react";

import { SubagentTranscript } from "./SubagentTranscript";

const transcript = (
  entries: OrchestrationSubagentTranscript["entries"],
  omittedEntries = 0,
): OrchestrationSubagentTranscript => ({ found: true, entries, omittedEntries });

describe("SubagentTranscript", () => {
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it("shows the brief, thinking, text and each tool call with what it returned", async () => {
    const load = vi.fn(async () =>
      transcript(
        [
          { kind: "prompt", at: null, text: "Find the double redirect." },
          { kind: "thinking", at: null, text: "Start at the auth guard." },
          {
            kind: "tool",
            at: null,
            toolUseId: "t1",
            name: "Grep",
            input: "redirect(",
            status: "completed",
            output: "src/auth.ts:12",
          },
          { kind: "text", at: null, text: "The guard runs twice." },
        ],
        4,
      ),
    );
    await render(<SubagentTranscript load={load} live={false} />);
    await expect.element(page.getByText("Find the double redirect.")).toBeVisible();
    await expect.element(page.getByText("Start at the auth guard.")).toBeVisible();
    await expect.element(page.getByText("The guard runs twice.")).toBeVisible();
    await expect.element(page.getByText("4 earlier steps not shown")).toBeVisible();
    await page.getByText("redirect(").click();
    await expect.element(page.getByText("src/auth.ts:12")).toBeVisible();
    expect(load).toHaveBeenCalledOnce();
  });

  it("keeps reading while the subagent runs", async () => {
    let calls = 0;
    const load = vi.fn(async () => {
      calls += 1;
      return transcript([{ kind: "text", at: null, text: `Step ${calls}` }]);
    });
    await render(<SubagentTranscript load={load} live />);
    await expect.element(page.getByText("Step 1")).toBeVisible();
    await expect.element(page.getByText("Step 2"), { timeout: 5_000 }).toBeVisible();
  });

  it("says when the provider keeps no record", async () => {
    await render(
      <SubagentTranscript
        load={async () => ({ found: false, entries: [], omittedEntries: 0 })}
        live={false}
      />,
    );
    await expect.element(page.getByText(/Its working is not available/)).toBeVisible();
  });
});
