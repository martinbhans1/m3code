import "../../index.css";

import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { cleanup, render } from "vitest-browser-react";

import type { BackgroundTask } from "../../backgroundWork";
import { BackgroundWorkBar } from "./BackgroundWorkBar";

const startedAt = new Date(Date.now() - 120_000).toISOString();
const task = (taskId: string, title: string): BackgroundTask => ({
  taskId,
  kind: "agent",
  title,
  model: null,
  startedAt,
  lastActivityAt: startedAt,
  steps: [
    { at: startedAt, text: "Reading the failing test" },
    { at: startedAt, text: "Running the type check" },
  ],
  currentActivity: null,
});

describe("BackgroundWorkBar", () => {
  afterEach(() => cleanup());

  it("opens to each helper, and each helper opens to its steps", async () => {
    await render(
      <BackgroundWorkBar
        work={{ running: [task("a1", "Fix backend"), task("a2", "Fix frontend")], interrupted: [] }}
        turnIsRunning={false}
        canResume
        onResume={() => {}}
      />,
    );
    await page.getByRole("button", { name: /Waiting on 2 subagents/ }).click();
    await page.getByRole("button", { name: /Fix backend/ }).click();
    await expect.element(page.getByText("Reading the failing test")).toBeVisible();
  });

  it("shows what each subagent says it is doing now over its last raw step", async () => {
    await render(
      <BackgroundWorkBar
        work={{
          running: [
            {
              ...task("a1", "Fix backend"),
              currentActivity: { at: startedAt, text: "Tracing the login redirect" },
            },
          ],
          interrupted: [],
        }}
        turnIsRunning={false}
        canResume
        onResume={() => {}}
      />,
    );
    await page.getByRole("button", { name: /Waiting on 1 subagent/ }).click();
    await expect
      .element(page.getByTestId("background-task-now"))
      .toHaveTextContent(/^Tracing the login redirect/);
  });

  it("stops one subagent from its row, and offers no stop when the provider cannot", async () => {
    const onStopTask = vi.fn(async (_taskId: string) => {});
    const bar = (stop: typeof onStopTask | undefined) => (
      <BackgroundWorkBar
        work={{ running: [task("a1", "Fix backend"), task("a2", "Fix frontend")], interrupted: [] }}
        turnIsRunning
        canResume
        onResume={() => {}}
        onStopTask={stop}
      />
    );
    const view = await render(bar(undefined));
    await page.getByRole("button", { name: /2 subagents running/ }).click();
    expect(document.querySelector('[aria-label^="Stop subagent"]')).toBeNull();

    await view.rerender(bar(onStopTask));
    await page.getByRole("button", { name: "Stop subagent: Fix frontend" }).click();
    expect(onStopTask).toHaveBeenCalledExactlyOnceWith("a2");
  });

  it("opens a subagent onto its whole working when the provider can read it", async () => {
    const onLoadTranscript = vi.fn(async (taskId: string) => ({
      found: true,
      entries: [{ kind: "text" as const, at: null, text: `Working of ${taskId}` }],
      omittedEntries: 0,
    }));
    await render(
      <BackgroundWorkBar
        work={{ running: [task("a1", "Fix backend")], interrupted: [] }}
        turnIsRunning
        canResume
        onResume={() => {}}
        onLoadTranscript={onLoadTranscript}
      />,
    );
    await page.getByRole("button", { name: /1 subagent running/ }).click();
    await page.getByRole("button", { name: /Fix backend/ }).click();
    await expect.element(page.getByText("Working of a1")).toBeVisible();
    expect(onLoadTranscript).toHaveBeenCalledWith("a1");
  });

  it("says why a stop failed", async () => {
    await render(
      <BackgroundWorkBar
        work={{ running: [task("a1", "Fix backend")], interrupted: [] }}
        turnIsRunning
        canResume
        onResume={() => {}}
        onStopTask={async () => {
          throw new Error("Session is gone");
        }}
      />,
    );
    await page.getByRole("button", { name: /1 subagent running/ }).click();
    await page.getByRole("button", { name: "Stop subagent: Fix backend" }).click();
    await expect.element(page.getByRole("alert")).toHaveTextContent("Session is gone");
  });

  it("names the model each subagent runs on", async () => {
    await render(
      <BackgroundWorkBar
        work={{
          running: [{ ...task("a1", "Fix backend"), model: "claude-opus-5-5" }],
          interrupted: [],
        }}
        turnIsRunning={false}
        canResume
        onResume={() => {}}
      />,
    );
    await page.getByRole("button", { name: /Waiting on 1 subagent/ }).click();
    await expect.element(page.getByTitle("claude-opus-5-5")).toHaveTextContent("Opus 5.5");
  });

  it("ignores short and foreground commands", async () => {
    const command = { ...task("b1", "Run checks"), kind: "command" as const };
    const fresh = { ...command, taskId: "b2", startedAt: new Date().toISOString() };
    const bar = (running: BackgroundTask[], turnIsRunning: boolean) => (
      <BackgroundWorkBar
        work={{ running, interrupted: [] }}
        turnIsRunning={turnIsRunning}
        canResume
        onResume={() => {}}
      />
    );
    const view = await render(bar([fresh], false));
    expect(document.querySelector("button")).toBeNull();
    await view.rerender(bar([command], true));
    expect(document.querySelector("button")).toBeNull();
    await view.rerender(bar([command], false));
    await expect.element(page.getByText("1 command running in the background")).toBeVisible();
  });

  it("says nothing is running after a cut-off and offers to pick it up", async () => {
    const onResume = vi.fn();
    await render(
      <BackgroundWorkBar
        work={{ running: [], interrupted: [task("a1", "Fix backend")] }}
        turnIsRunning={false}
        canResume
        onResume={onResume}
      />,
    );
    await expect
      .element(page.getByText(/1 subagent stopped before finishing. Nothing is running./))
      .toBeVisible();
    await page.getByRole("button", { name: "Pick up the work" }).click();
    expect(onResume).toHaveBeenCalledOnce();
  });
});
