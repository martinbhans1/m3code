import { describe, expect, it } from "vite-plus/test";
import { ProviderInstanceId, ThreadId, TurnId } from "@t3tools/contracts";
import { resolveMobileThreadStatus } from "./threadStatus";

const now = Date.parse("2026-10-03T12:00:00Z");
const turn = {
  turnId: TurnId.make("turn"),
  state: "completed" as const,
  requestedAt: "2026-10-03T11:59:00Z",
  startedAt: "2026-10-03T11:59:00Z",
  completedAt: "2026-10-03T12:00:00Z",
  assistantMessageId: null,
};
const idle = {
  id: ThreadId.make("thread"),
  title: "Thread",
  modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
  session: null,
  latestTurn: null,
  updatedAt: "2026-10-03T12:00:00Z",
  hasPendingApprovals: false,
  hasPendingUserInput: false,
  interactionMode: "default",
  hasActionableProposedPlan: false,
};

describe("mobile status dots", () => {
  it("uses blue while working and yellow only after an hour without activity", () => {
    const running = {
      ...idle,
      latestTurn: { ...turn, state: "running" as const, completedAt: null },
    };
    expect(resolveMobileThreadStatus(running, now)?.color).toBe("#3b82f6");
    expect(resolveMobileThreadStatus(running, now + 3_600_001)?.color).toBe("#eab308");
  });
  it("prioritizes purple user requests over stale running state", () => {
    const stale = {
      ...idle,
      latestTurn: { ...turn, state: "running" as const, completedAt: null },
      updatedAt: "2026-10-03T10:00:00Z",
    };
    expect(resolveMobileThreadStatus({ ...stale, hasPendingUserInput: true }, now)?.color).toBe(
      "#a855f7",
    );
    expect(resolveMobileThreadStatus({ ...stale, hasPendingApprovals: true }, now)?.color).toBe(
      "#a855f7",
    );
  });
  it("shows unread completions in green, clears read completions, and leaves idle sessions quiet", () => {
    expect(resolveMobileThreadStatus({ ...idle, latestTurn: turn }, now)?.color).toBe("#22c55e");
    expect(
      resolveMobileThreadStatus({ ...idle, latestTurn: turn }, now, "2026-10-03T12:01:00Z"),
    ).toBeNull();
    expect(resolveMobileThreadStatus(idle, now)).toBeNull();
  });
  it("keeps actionable plans purple even after reading them", () => {
    expect(
      resolveMobileThreadStatus(
        { ...idle, latestTurn: turn, interactionMode: "plan", hasActionableProposedPlan: true },
        now,
        "2026-10-03T12:01:00Z",
      )?.color,
    ).toBe("#a855f7");
  });
});
