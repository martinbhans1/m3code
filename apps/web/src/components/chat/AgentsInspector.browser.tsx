import "../../index.css";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { cleanup, render } from "vitest-browser-react";
import type { SidebarThreadSummary } from "~/types";

const fixture = vi.hoisted(() => ({
  dispatchCommand: vi.fn(async (_command: unknown) => {}),
  stopSubagent: vi.fn(async (_target: unknown) => {}),
  release: vi.fn(),
  retain: vi.fn(),
}));
vi.mock("~/environmentApi", () => ({ readEnvironmentApi: () => ({ orchestration: fixture }) }));
vi.mock("~/environments/runtime/service", () => ({
  retainThreadDetailSubscription: fixture.retain,
}));
vi.mock("~/store", () => ({
  useStore: (selector: (state: unknown) => unknown) => selector({}),
  selectSidebarThreadSummaryByRef: () => parent,
}));
vi.mock("~/storeSelectors", () => ({
  createThreadSelectorByRef: (ref: { threadId: string } | null) => () =>
    ref ? details.get(ref.threadId) : undefined,
}));
import { ActiveSideChats, AgentsInspector } from "./AgentsInspector";

const environmentId = EnvironmentId.make("local");
const createdAt = new Date(Date.now() - 2000).toISOString();
function summary(id: string, title: string, sideChat: boolean): SidebarThreadSummary {
  return {
    id: ThreadId.make(id),
    environmentId,
    title,
    sideChat,
    runningSubagentCount: 0,
    session: {
      provider: "claudeAgent",
      status: "running",
      orchestrationStatus: "running",
      updatedAt: createdAt,
      activeTurnId: "turn-" + id,
    },
  } as SidebarThreadSummary;
}
const parent = { ...summary("main", "Main thread", false), runningSubagentCount: 1 };
const side = { ...summary("child", "Check client", true), hasPendingApprovals: true };
const idle = { ...summary("idle", "Finished job", true), session: null };
const details = new Map(
  [parent, side].map(
    (summary) =>
      [
        summary.id as string,
        {
          ...summary,
          modelSelection: { model: "test-model" },
          messages: [],
          activities: [
            {
              kind: summary.sideChat ? "approval.requested" : "task.started",
              createdAt,
              payload: summary.sideChat
                ? { requestKind: "command", requestId: "review", detail: "check-client" }
                : { taskId: "worker", taskType: "local_agent", detail: "Inspect worker" },
            },
          ],
        },
      ] as const,
  ),
);

describe("Agents inspector", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    fixture.retain.mockReturnValue(fixture.release);
  });
  afterEach(() => cleanup());
  const button = (name: string) => page.getByRole("button", { name });
  it("opens the active child, follows shell updates and clears terminal or removed jobs", async () => {
    const open = vi.fn();
    const job = summary("gemini", "Delegate \u00b7 gemini-4-neon \u00b7 Save invoices", true);
    const view = (...sideChats: SidebarThreadSummary[]) => (
      <ActiveSideChats sideChats={sideChats} onOpenSideChat={open} />
    );
    const screen = await render(view(job, idle));
    await expect.element(page.getByText("gemini-4-neon")).toBeVisible();
    await button("Open " + job.title + ", Running").click();
    expect(open).toHaveBeenCalledExactlyOnceWith(job.id);
    await screen.rerender(view(job, side));
    expect(document.querySelector("button")?.textContent).toContain("Approval needed");
    await screen.rerender(view({ ...job, hasPendingUserInput: true }));
    await expect.element(page.getByText("Input needed")).toBeVisible();
    await screen.rerender(view(job));
    await expect.element(page.getByText("Running")).toBeVisible();
    const completed = {
      ...job,
      latestTurn: {
        turnId: job.session!.activeTurnId,
        state: "completed",
      } as SidebarThreadSummary["latestTurn"],
    };
    await screen.rerender(view(completed));
    expect(document.querySelector('[aria-label="Active side chats"]')).toBeNull();
    await screen.rerender(
      view({
        ...completed,
        session: { ...job.session!, activeTurnId: side.session!.activeTurnId },
      }),
    );
    await expect.element(page.getByText("Running")).toBeVisible();
    for (const status of ["ready", "closed", "error"] as const) {
      await screen.rerender(view({ ...job, session: { ...job.session!, status } }));
      expect(document.querySelector('[aria-label="Active side chats"]')).toBeNull();
    }
    await screen.rerender(view({ ...job, archivedAt: createdAt }, { ...side, doneAt: createdAt }));
    expect(document.querySelector("button")).toBeNull();
    await screen.rerender(view(job));
    await screen.rerender(view());
    expect(document.querySelector("button")).toBeNull();
    expect(fixture.retain).not.toHaveBeenCalled();
  });
  async function show() {
    const onOpenSideChat = vi.fn();
    await render(
      <AgentsInspector
        parentRef={{ environmentId, threadId: parent.id }}
        sideChats={[side, idle]}
        onOpenSideChat={onOpenSideChat}
      />,
    );
    expect(fixture.retain).not.toHaveBeenCalled();
    await button("Agents and side chats").click();
    await expect.element(page.getByText("Main thread")).toBeVisible();
    return onOpenSideChat;
  }
  it("retains only active side chats while open and opens the right chat", async () => {
    const open = await show();
    expect(fixture.retain).toHaveBeenCalledExactlyOnceWith(environmentId, side.id);
    await button("Open Check client").click();
    expect(open).toHaveBeenCalledExactlyOnceWith(side.id);
    expect(fixture.release).toHaveBeenCalledOnce();
  });
  it("routes decisions, interruptions and native agent controls to their owner", async () => {
    await show();
    await expect.element(page.getByText("check-client")).toBeVisible();
    await button("Approve once").click();
    expect(fixture.dispatchCommand).toHaveBeenCalledWith(
      expect.objectContaining({
        threadId: side.id,
        type: "thread.approval.respond",
        requestId: "review",
        decision: "accept",
      }),
    );
    await button("Stop turn in Check client").click();
    expect(fixture.dispatchCommand).toHaveBeenCalledWith(
      expect.objectContaining({
        threadId: side.id,
        type: "thread.turn.interrupt",
        turnId: "turn-child",
      }),
    );
    await button("Stop subagent: Inspect worker").click();
    expect(fixture.stopSubagent).toHaveBeenCalledExactlyOnceWith({
      threadId: parent.id,
      taskId: "worker",
    });
  });
  it("keeps failed commands visible and allows a retry", async () => {
    fixture.dispatchCommand.mockRejectedValueOnce(new Error("Request failed"));
    await show();
    await button("Stop turn in Main thread").click();
    await expect.element(page.getByRole("alert")).toHaveTextContent("Request failed");
    await button("Stop turn in Main thread").click();
    expect(fixture.dispatchCommand).toHaveBeenCalledTimes(2);
  });
});
