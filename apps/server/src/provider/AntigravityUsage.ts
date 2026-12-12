/**
 * Antigravity plan usage, read from `agy usage --json`.
 *
 * agy reports quota per model group ("Gemini Models", "Claude and GPT
 * models"), each with a 5-hour and a weekly bucket given as the fraction
 * *remaining*. M3 Code's meter shows percent *used*, shortest window first.
 * Only the Gemini group is surfaced: it is the group M3 Code's Gemini chats
 * draw from, and the meter has no notion of per-model-group windows.
 *
 * @module provider/AntigravityUsage
 */
import type { ServerProviderUsage, ServerProviderUsageWindow } from "@t3tools/contracts";

import {
  clampUsagePercent,
  isoStringToIsoDateTime,
  makeUsageWindow,
  readFiniteNumber,
  readNonEmptyString,
  readRecord,
} from "./providerUsage.ts";

const WINDOW_SPECS: Record<
  string,
  { readonly label: string; readonly minutes: number; readonly order: number }
> = {
  "5h": { label: "5h", minutes: 300, order: 0 },
  weekly: { label: "Weekly", minutes: 10_080, order: 1 },
};

function pickGeminiGroup(groups: ReadonlyArray<unknown>): Record<string, unknown> | undefined {
  const records = groups.map(readRecord).filter((group) => group !== undefined);
  return (
    records.find((group) => /gemini/i.test(readNonEmptyString(group["name"]) ?? "")) ?? records[0]
  );
}

/** Parse `agy usage --json` stdout. Returns undefined when it carries no quota. */
export function parseAntigravityUsage(input: {
  readonly stdout: string;
  readonly capturedAt: string;
}): ServerProviderUsage | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(input.stdout);
  } catch {
    return undefined;
  }
  const data = readRecord(readRecord(readRecord(parsed)?.["command"])?.["data"]);
  const groups = data?.["groups"];
  if (!Array.isArray(groups)) return undefined;
  const group = pickGeminiGroup(groups);
  const buckets = group?.["buckets"];
  if (!Array.isArray(buckets)) return undefined;

  const windows: Array<ServerProviderUsageWindow & { readonly order: number }> = [];
  for (const rawBucket of buckets) {
    const bucket = readRecord(rawBucket);
    const windowKey = readNonEmptyString(bucket?.["window"]);
    const spec = windowKey ? WINDOW_SPECS[windowKey] : undefined;
    if (!bucket || !spec) continue;
    const remaining = readFiniteNumber(bucket["remaining_fraction"]);
    windows.push({
      ...makeUsageWindow({
        id: readNonEmptyString(bucket["id"]) ?? windowKey!,
        label: spec.label,
        percent: remaining === undefined ? null : clampUsagePercent((1 - remaining) * 100),
        resetsAt: isoStringToIsoDateTime(bucket["reset_time"]),
        windowMinutes: spec.minutes,
      }),
      order: spec.order,
    });
  }
  if (windows.length === 0) return undefined;

  return {
    available: true,
    planLabel: null,
    windows: windows
      .toSorted((a, b) => a.order - b.order)
      .map(({ order: _order, ...window }) => window),
    capturedAt: input.capturedAt,
    source: "probe",
  };
}
