import { EventId, TurnId, type OrchestrationThreadActivity } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  capThreadActivities,
  DEFERRED_TURN_WORK_ACTIVITY_KIND,
  fillDeferredTurn,
  makeDeferredTurnMarkers,
  RECENT_TURN_ACTIVITY_BUDGET,
  selectDeferredTurns,
  slimThreadActivities,
  type TurnWorkSummary,
} from "./threadActivityWire.ts";

const at = (second: number) => `2026-01-01T00:00:${String(second).padStart(2, "0")}.000Z`;

const activity = (
  id: string,
  kind: string,
  second: number,
  payload: unknown = {},
  turnId = "turn-1",
): OrchestrationThreadActivity => ({
  id: EventId.make(id),
  tone: "tool",
  kind,
  summary: id,
  payload,
  turnId: TurnId.make(turnId),
  createdAt: at(second),
});

const turn = (id: string, rowCount: number, second: number): TurnWorkSummary => ({
  turnId: TurnId.make(id),
  rowCount,
  lastActivityAt: at(second),
  firstWorkAt: at(second),
  lastWorkAt: at(second),
});

describe("selectDeferredTurns", () => {
  it("keeps whole turns from the newest until the budget is spent", () => {
    const half = RECENT_TURN_ACTIVITY_BUDGET / 2;
    const deferred = selectDeferredTurns(
      [turn("a", 1, 1), turn("b", half, 2), turn("c", half, 3)],
      null,
    );
    expect(deferred.map((entry) => entry.turnId)).toEqual(["a"]);
  });

  it("never defers the newest or the latest turn, however large", () => {
    const huge = RECENT_TURN_ACTIVITY_BUDGET * 10;
    const deferred = selectDeferredTurns(
      [turn("old", 5, 1), turn("latest", huge, 2), turn("background", huge, 3)],
      TurnId.make("latest"),
    );
    expect(deferred.map((entry) => entry.turnId)).toEqual(["old"]);
  });
});

describe("makeDeferredTurnMarkers", () => {
  it("marks nothing for a turn with no step to draw", () => {
    expect(
      makeDeferredTurnMarkers({ ...turn("a", 3, 1), firstWorkAt: null, lastWorkAt: null }),
    ).toEqual([]);
  });
});

describe("fillDeferredTurn", () => {
  const markers = makeDeferredTurnMarkers({ ...turn("turn-1", 2, 5), firstWorkAt: at(1) });

  it("puts the steps where the markers were, without doubling rows already there", () => {
    const kept = activity("kept", "tool.completed", 3);
    const later = activity("later", "tool.completed", 9, {}, "turn-2");
    const filled = fillDeferredTurn([...markers, kept, later], TurnId.make("turn-1"), [
      activity("step", "tool.completed", 2),
      kept,
    ]);
    expect(filled.map((entry) => entry.id)).toEqual(["step", "kept", "later"]);
  });

  it("leaves a turn that was reverted while its steps loaded alone", () => {
    const activities = [activity("other", "tool.completed", 1, {}, "turn-2")];
    expect(
      fillDeferredTurn(activities, TurnId.make("turn-1"), [activity("step", "tool.completed", 2)]),
    ).toBe(activities);
  });
});

describe("capThreadActivities", () => {
  it("keeps the markers of turns it trims around", () => {
    const steps = [1, 2, 3].map((second) => activity(`step-${second}`, "tool.completed", second));
    const capped = capThreadActivities(
      [...makeDeferredTurnMarkers(turn("old", 1, 0)), ...steps],
      2,
    );
    expect(capped.map((entry) => entry.kind)).toEqual([
      DEFERRED_TURN_WORK_ACTIVITY_KIND,
      "tool.completed",
      "tool.completed",
    ]);
  });
});

describe("slimThreadActivities", () => {
  const slimPayload = (payload: unknown) =>
    slimThreadActivities([activity("a", "tool.completed", 1, payload)])[0]?.payload;

  it("drops tool output but keeps the command, title and changed files", () => {
    const big = "x".repeat(50_000);
    expect(
      slimPayload({
        itemType: "file_change",
        title: "Edit",
        detail: "src/a.ts",
        data: {
          toolName: "Edit",
          toolCallId: "call-1",
          input: { filePath: "src/a.ts", content: big },
          result: { content: big, files: [{ path: "src/b.ts", patch: big }] },
          item: { input: { command: "ls", env: big }, aggregatedOutput: big },
        },
      }),
    ).toEqual({
      itemType: "file_change",
      title: "Edit",
      detail: "src/a.ts",
      data: {
        toolName: "Edit",
        toolCallId: "call-1",
        input: { filePath: "src/a.ts" },
        result: { files: [{ path: "src/b.ts" }] },
        item: { input: { command: "ls" } },
      },
    });
  });

  it("keeps what pages and follow-ups are read back from", () => {
    const followup = { toolName: "mcp__x__suggest_followup", input: { body: "why" }, result: {} };
    expect(slimPayload({ data: followup })).toEqual({ data: followup });
    const result = { content: "{}" };
    expect(
      slimPayload({ data: { toolName: "mcp__x__html_render", input: { html: "<p>" }, result } }),
    ).toEqual({ data: { toolName: "mcp__x__html_render", result } });
  });

  it("keeps only the newest usable context-window reading, and no started rows", () => {
    const slimmed = slimThreadActivities([
      activity("old", "context-window.updated", 1, { usedTokens: 1 }),
      activity("started", "tool.started", 2),
      activity("new", "context-window.updated", 3, { usedTokens: 2 }),
      activity("broken", "context-window.updated", 4, {}),
    ]);
    expect(slimmed.map((entry) => entry.id)).toEqual(["new"]);
  });
});
