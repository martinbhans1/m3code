import { EventId, type OrchestrationThreadActivity } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { deriveBackgroundWork, summarizeBackgroundWork } from "./backgroundWork";

let sequence = 0;
const activity = (
  kind: string,
  createdAt: string,
  payload: Record<string, unknown>,
): OrchestrationThreadActivity => ({
  id: EventId.make(`event-${++sequence}`),
  tone: "info",
  kind,
  summary: kind,
  payload,
  turnId: null,
  createdAt,
});
const at = (minute: number) => `2026-11-25T09:${String(minute).padStart(2, "0")}:00.000Z`;
const started = (taskId: string, minute: number, taskType = "local_agent") =>
  activity("task.started", at(minute), { taskId, taskType, detail: `Title ${taskId}` });

describe("deriveBackgroundWork", () => {
  const derive = (
    activities: OrchestrationThreadActivity[],
    sessionStatus: "ready" | "stopped" | "error" = "ready",
    latestUserMessageAt: string | null = at(0),
    now = Date.parse(at(30)),
  ) => deriveBackgroundWork({ activities, sessionStatus, latestUserMessageAt, now });

  it("lists what is still running, agents first, with the latest step", () => {
    const work = derive([
      started("b1", 1, "local_bash"),
      started("a1", 2),
      started("a2", 3),
      activity("task.progress", at(4), { taskId: "a1", detail: "Running the tests" }),
      activity("task.completed", at(5), { taskId: "a2", status: "completed" }),
    ]);
    expect(work.running.map((task) => task.taskId)).toEqual(["a1", "b1"]);
    expect(work.running[0]?.lastActivityAt).toBe(at(4));
    expect(work.running[0]?.steps).toEqual([{ at: at(4), text: "Running the tests" }]);
    expect(summarizeBackgroundWork(work.running)).toBe("1 subagent and 1 command");
    expect(work.interrupted).toEqual([]);
  });

  it("keeps the subagent's latest own summary as what it is doing now", () => {
    const work = derive([
      started("a1", 1),
      activity("task.progress", at(2), { taskId: "a1", detail: "Bash" }),
      activity("task.progress", at(3), {
        taskId: "a1",
        detail: "Reading the auth module",
        summary: "Reading the auth module",
      }),
      activity("task.progress", at(4), { taskId: "a1", detail: "Grep" }),
    ]);
    expect(work.running[0]?.currentActivity).toEqual({
      at: at(3),
      text: "Reading the auth module",
    });
    expect(derive([started("a2", 1)]).running[0]?.currentActivity).toBeNull();
  });

  it("picks up the model a subagent runs on from its progress", () => {
    const work = derive([
      started("a1", 1),
      activity("task.progress", at(2), {
        taskId: "a1",
        detail: "Reading",
        model: "claude-opus-5-5",
      }),
      activity("task.progress", at(3), { taskId: "a1", detail: "Writing" }),
    ]);
    expect(work.running[0]?.model).toBe("claude-opus-5-5");
    expect(derive([started("a2", 1)]).running[0]?.model).toBeNull();
  });

  it("reports agents as cut off, not running, once the session is gone", () => {
    const work = derive([started("a1", 2), started("b1", 3, "local_bash")], "stopped");
    expect(work.running).toEqual([]);
    expect(work.interrupted.map((task) => task.taskId)).toEqual(["a1"]);
  });

  it("stays cut off when a new session starts in its place", () => {
    const work = derive([
      started("a1", 2),
      activity("task.completed", at(9), { taskId: "a1", status: "stopped", endedBy: "session" }),
    ]);
    expect(work.running).toEqual([]);
    expect(work.interrupted).toHaveLength(1);
  });

  it("counts an agent that was resumed under the id it already finished with", () => {
    const done = activity("task.completed", at(3), { taskId: "a1", status: "completed" });
    expect(derive([started("a1", 2), done, started("a1", 4)]).running).toHaveLength(1);
    const lost = activity("task.completed", at(3), {
      taskId: "a1",
      status: "stopped",
      endedBy: "session",
    });
    const resumed = derive([started("a1", 2), lost, started("a1", 4)]);
    expect(resumed.running).toHaveLength(1);
    expect(resumed.interrupted).toEqual([]);
  });

  it("keeps helpers running through a failed turn", () => {
    expect(derive([started("a1", 2)], "error").running).toHaveLength(1);
  });

  it("stops believing work that has been silent past the limit", () => {
    const work = derive([started("a1", 2)], "ready", at(0), Date.parse(at(2)) + 5 * 3_600_000);
    expect(work.running).toEqual([]);
    expect(work.interrupted).toHaveLength(1);
  });

  it("drops a command lost long ago while newer work is running", () => {
    const now = Date.parse("2026-11-25T14:10:00.000Z");
    const fresh = {
      ...started("a1", 2),
      createdAt: "2026-11-25T14:00:00.000Z",
    };
    const work = derive([started("b1", 1, "local_bash"), fresh], "ready", at(0), now);
    expect(work.running.map((task) => task.taskId)).toEqual(["a1"]);
  });

  it("still reports a cut-off that came after the user asked how it was going", () => {
    const exit = activity("task.completed", at(25), {
      taskId: "a1",
      status: "stopped",
      endedBy: "session",
      endedOn: "session.exited",
    });
    expect(derive([started("a1", 2), exit], "stopped", at(20)).interrupted).toHaveLength(1);
    expect(derive([started("a1", 2), exit], "stopped", at(26)).interrupted).toEqual([]);
  });

  it("does not raise work that was lost days ago", () => {
    const now = Date.parse(at(2)) + 4 * 24 * 3_600_000;
    expect(derive([started("a1", 2)], "stopped", at(0), now).interrupted).toEqual([]);
  });

  it("drops the notice once the user has written again", () => {
    expect(derive([started("a1", 2)], "stopped", at(20)).interrupted).toEqual([]);
  });

  it("ignores tasks that are not background work, such as Codex plans", () => {
    expect(derive([started("p1", 2, "plan")]).running).toEqual([]);
  });
});
