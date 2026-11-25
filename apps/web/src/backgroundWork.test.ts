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
    sessionStatus: "ready" | "stopped" = "ready",
    latestUserMessageAt: string | null = at(0),
  ) => deriveBackgroundWork({ activities, sessionStatus, latestUserMessageAt });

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

  it("drops the notice once the user has written again", () => {
    expect(derive([started("a1", 2)], "stopped", at(20)).interrupted).toEqual([]);
  });

  it("ignores tasks that are not background work, such as Codex plans", () => {
    expect(derive([started("p1", 2, "plan")]).running).toEqual([]);
  });
});
