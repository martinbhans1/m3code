import { describe, expect, it } from "@effect/vitest";

import { parseAntigravityUsage } from "./AntigravityUsage.ts";

// Captured from `agy usage --json` (agy 1.5.29), trimmed to the fields read.
const SAMPLE = JSON.stringify({
  status: "SUCCESS",
  command: {
    name: "usage",
    data: {
      groups: [
        {
          name: "Gemini Models",
          buckets: [
            {
              id: "gemini-weekly",
              window: "weekly",
              remaining_fraction: 0.8702806234359741,
              reset_time: "2026-12-19T08:01:49Z",
            },
            {
              id: "gemini-5h",
              window: "5h",
              remaining_fraction: 0.8418333530426025,
              reset_time: "2026-12-12T18:01:49Z",
            },
          ],
        },
        {
          name: "Claude and GPT models",
          buckets: [
            { id: "3p-weekly", window: "weekly", remaining_fraction: 1 },
            { id: "3p-5h", window: "5h", remaining_fraction: 1 },
          ],
        },
      ],
    },
  },
});

describe("parseAntigravityUsage", () => {
  it("turns remaining quota into used percent, 5-hour window first", () => {
    const usage = parseAntigravityUsage({ stdout: SAMPLE, capturedAt: "2026-12-12T14:00:00.000Z" });
    expect(usage?.available).toBe(true);
    expect(usage?.windows.map((w) => [w.id, w.label, w.windowMinutes])).toEqual([
      ["gemini-5h", "5h", 300],
      ["gemini-weekly", "Weekly", 10_080],
    ]);
    expect(usage?.windows[0]?.percent).toBeCloseTo(15.8, 1);
    expect(usage?.windows[1]?.percent).toBeCloseTo(13, 1);
    expect(usage?.windows[0]?.resetsAt).toBe("2026-12-12T18:01:49.000Z");
  });

  it("returns undefined for output it cannot read", () => {
    expect(
      parseAntigravityUsage({ stdout: "not json", capturedAt: "2026-12-12T14:00:00.000Z" }),
    ).toBeUndefined();
    expect(
      parseAntigravityUsage({ stdout: "{}", capturedAt: "2026-12-12T14:00:00.000Z" }),
    ).toBeUndefined();
  });
});
