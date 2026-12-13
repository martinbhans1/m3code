import { env } from "node:process";
import { EventId, MessageId, TurnId, type OrchestrationThreadActivity } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";
import { deriveTimelineEntries, createWorkLogSelector } from "./session-logic";

// From apps/web in PowerShell:
// $env:M3_WORK_LOG_BENCH="1"; vp test run src/session-logic.perf.test.ts --reporter=verbose --silent=false
// Baseline b31ffc240a uses the same fixture. On that revision, import
// deriveWorkLogEntries instead of createWorkLogSelector and add
// const createWorkLogSelector = () => deriveWorkLogEntries;
// Time only the web selectors, excluding fixture construction and React/DOM work.
// No wall-clock assertions: shared machines have unpredictable contention.
function activity(index: number, paired: boolean): OrchestrationThreadActivity {
  const tool = paired ? Math.floor(index / 2) : index;
  return {
    id: EventId.make(`event-${index}`),
    sequence: index,
    createdAt: new Date(1_700_000_000_000 + index).toISOString(),
    turnId: TurnId.make(`turn-${Math.floor(index / 100)}`),
    kind: paired && index % 2 === 0 ? "tool.updated" : "tool.completed",
    tone: "tool",
    summary: "Ran command",
    payload: {
      itemType: "command_execution",
      title: "Ran command",
      data: { toolCallId: `git-${tool}`, item: { command: ["git", "status"] } },
    },
  };
}

function median(samples: number[]): number {
  return Number(samples.toSorted((a, b) => a - b)[Math.floor(samples.length / 2)]!.toFixed(2));
}

it.runIf(env.M3_WORK_LOG_BENCH === "1")(
  "profiles a stream with 9,900 prior tool events",
  () => {
    for (const paired of [false, true]) {
      const events = Array.from({ length: 9_900 }, (_, index) => activity(index, paired));
      const cold: number[] = [];
      for (let i = 0; i < 7; i++) {
        const fresh = events.map((event) => ({ ...event }));
        const start = performance.now();
        const result = createWorkLogSelector()(fresh);
        const elapsed = performance.now() - start;
        expect(result).toHaveLength(paired ? 4_950 : 9_900);
        if (i >= 2) cold.push(elapsed);
      }
      const deriveWorkLogEntries = createWorkLogSelector();
      let rows = deriveWorkLogEntries(events);
      const append: number[] = [];
      let reused = 0;
      for (let i = 0; i < 18; i++) {
        const snapshot = [...events, activity(events.length, false)];
        const start = performance.now();
        const updated = deriveWorkLogEntries(snapshot);
        const elapsed = performance.now() - start;
        if (i >= 3) append.push(elapsed);
        expect(updated).toHaveLength(rows.length + 1);
        if (i === 0) reused = rows.filter((row, j) => row === updated[j]).length;
        events.push(snapshot.at(-1)!);
        rows = updated;
      }
      const text: number[] = [];
      for (let i = 0; i < 33; i++) {
        const start = performance.now();
        const timeline = deriveTimelineEntries(
          [
            {
              id: MessageId.make("stream"),
              role: "assistant",
              streaming: true,
              text: "x".repeat(i),
              createdAt: "2026-01-01T00:00:00.000Z",
            },
          ],
          [],
          rows,
        );
        const elapsed = performance.now() - start;
        if (i >= 3) text.push(elapsed);
        expect(timeline.at(-1)?.kind).toBe("message");
        expect(timeline).toHaveLength(rows.length + 1);
      }
      console.log({
        paired,
        reused,
        coldMs: median(cold),
        appendMs: median(append),
        textMs: median(text),
      });
    }
  },
  60_000,
);
