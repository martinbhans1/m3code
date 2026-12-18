import { EventId, TurnId, type OrchestrationThreadActivity } from "@t3tools/contracts";
import { createWorkLogSelector } from "../../session-logic";
export type Sample = { time: number; ms: number; version: string; build: string; bytes?: number };
const key = "m3.performance.v1";
export function readSamples(): Sample[] {
  try {
    const rows: unknown = JSON.parse(localStorage.getItem(key) ?? "[]");
    return Array.isArray(rows)
      ? rows
          .slice(0, 20)
          .filter(
            (r) =>
              r &&
              Number.isFinite(r.time) &&
              Number.isFinite(r.ms) &&
              typeof r.version === "string" &&
              typeof r.build === "string" &&
              (r.bytes === undefined || Number.isFinite(r.bytes)),
          )
      : [];
  } catch {
    return [];
  }
}
export function saveSamples(rows: Sample[]) {
  try {
    localStorage.setItem(key, JSON.stringify(rows));
    return true;
  } catch {
    return false;
  }
}
export async function runWorkLogSample() {
  const events = Array.from(
    { length: 5011 },
    (_, i): OrchestrationThreadActivity => ({
      id: EventId.make("bench-" + i),
      sequence: i,
      createdAt: new Date(1700000000000 + i).toISOString(),
      turnId: TurnId.make("turn-" + Math.floor(i / 100)),
      kind: "tool.completed",
      tone: "tool",
      summary: "Ran command",
      payload: {
        itemType: "command_execution",
        data: { toolCallId: "git-" + i, item: { command: ["git", "status"] } },
      },
    }),
  );
  const select = createWorkLogSelector();
  select(events.slice(0, 5000));
  const samples: number[] = [];
  for (let i = 1; i <= 11; i++) {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    const input = events.slice(0, 5000 + i);
    const start = performance.now();
    select(input);
    if (i > 2) samples.push(performance.now() - start);
  }
  return samples.toSorted((a, b) => a - b)[4]!;
}
