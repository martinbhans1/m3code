// @effect-diagnostics globalDate:off
import { describe, expect, it } from "vite-plus/test";

import {
  INDEFINITE_SNOOZE_UNTIL,
  isThreadSnoozed,
  msUntilNextSnoozeWake,
  nextWeekMorningAt,
  partitionSnoozedThreads,
  resolveCustomSnoozeUntil,
  resolveSnoozePresets,
  snoozeInputValues,
  tomorrowMorningAt,
  withSnoozeWake,
} from "./threadSnooze.ts";

const at = (iso: string) => Date.parse(iso);
const isoOf = (ms: number) => new Date(ms).toISOString();

describe("tomorrow morning", () => {
  it("is 09:00 the next day in the evening", () => {
    // 23:30 in Oslo (CET, UTC+1) on Tue 2026-12-08.
    const now = at("2026-12-08T22:30:00.000Z");
    expect(isoOf(tomorrowMorningAt({ now, timeZone: "Europe/Oslo" }))).toBe(
      "2026-12-09T08:00:00.000Z",
    );
  });

  it("just after midnight means the morning about to come, not the one after", () => {
    // 00:30 in Oslo on Wed 2026-12-09: the user has not slept yet.
    const now = at("2026-12-08T23:30:00.000Z");
    expect(isoOf(tomorrowMorningAt({ now, timeZone: "Europe/Oslo" }))).toBe(
      "2026-12-09T08:00:00.000Z",
    );
  });

  it("follows the wall clock of the chosen time zone, not UTC", () => {
    // The same instant is Tuesday evening in Los Angeles and Wednesday
    // afternoon in Auckland, so "tomorrow" is a different calendar day in each.
    const now = at("2026-12-09T03:00:00.000Z");
    // 19:00 Tue in LA (PST, UTC-8) -> Wed 09:00 PST = 17:00Z.
    expect(isoOf(tomorrowMorningAt({ now, timeZone: "America/Los_Angeles" }))).toBe(
      "2026-12-09T17:00:00.000Z",
    );
    // 16:00 Wed in Auckland (NZDT, UTC+13) -> Thu 09:00 NZDT = Wed 20:00Z.
    expect(isoOf(tomorrowMorningAt({ now, timeZone: "Pacific/Auckland" }))).toBe(
      "2026-12-09T20:00:00.000Z",
    );
  });

  it("lands on 09:00 local across a daylight-saving change", () => {
    // Sat 2026-03-28 20:00 in Oslo (CET); clocks go forward overnight, so
    // Sunday 09:00 is CEST (UTC+2) and only 12 hours away, not 13.
    const now = at("2026-03-28T19:00:00.000Z");
    expect(isoOf(tomorrowMorningAt({ now, timeZone: "Europe/Oslo" }))).toBe(
      "2026-03-29T07:00:00.000Z",
    );
  });

  it("uses the device zone when none is given", () => {
    const now = new Date(2026, 11, 8, 22, 15);
    const wake = new Date(tomorrowMorningAt({ now }));
    expect([wake.getFullYear(), wake.getMonth(), wake.getDate(), wake.getHours()]).toEqual([
      2026, 11, 9, 9,
    ]);
  });
});

describe("next week", () => {
  it("is the coming Monday at 09:00", () => {
    // Wed 2026-12-09 12:00 Oslo -> Mon 2026-12-14 09:00 CET.
    expect(
      isoOf(nextWeekMorningAt({ now: at("2026-12-09T11:00:00.000Z"), timeZone: "Europe/Oslo" })),
    ).toBe("2026-12-14T08:00:00.000Z");
  });

  it("on a Monday means the Monday after", () => {
    expect(
      isoOf(nextWeekMorningAt({ now: at("2026-12-14T11:00:00.000Z"), timeZone: "Europe/Oslo" })),
    ).toBe("2026-12-21T08:00:00.000Z");
  });
});

describe("resolveSnoozePresets", () => {
  it("offers 1 hour, 3 hours, tomorrow morning, next week and indefinitely", () => {
    const now = at("2026-12-09T11:00:00.000Z");
    const presets = resolveSnoozePresets({ now, timeZone: "Europe/Oslo", locale: "en-GB" });
    expect(presets.map((preset) => [preset.id, preset.snoozedUntil])).toEqual([
      ["one-hour", "2026-12-09T12:00:00.000Z"],
      ["three-hours", "2026-12-09T14:00:00.000Z"],
      ["tomorrow-morning", "2026-12-10T08:00:00.000Z"],
      ["next-week", "2026-12-14T08:00:00.000Z"],
      ["indefinite", INDEFINITE_SNOOZE_UNTIL],
    ]);
    expect(presets[2]?.detail).toBe("tomorrow 9:00");
  });

  it("drops next week on a Sunday, where it is the same moment as tomorrow morning", () => {
    const now = at("2026-12-13T11:00:00.000Z");
    const ids = resolveSnoozePresets({ now, timeZone: "Europe/Oslo" }).map((preset) => preset.id);
    expect(ids).toEqual(["one-hour", "three-hours", "tomorrow-morning", "indefinite"]);
  });
});

describe("resolveCustomSnoozeUntil", () => {
  const now = at("2026-12-09T11:00:00.000Z");
  const options = { now, timeZone: "Europe/Oslo" };

  it("reads a local date and time in the chosen zone", () => {
    expect(resolveCustomSnoozeUntil({ date: "2026-12-24", time: "09:30" }, options)).toBe(
      "2026-12-24T08:30:00.000Z",
    );
  });

  it("refuses times in the past, malformed input and dates that do not exist", () => {
    expect(resolveCustomSnoozeUntil({ date: "2026-12-09", time: "11:00" }, options)).toBeNull();
    expect(resolveCustomSnoozeUntil({ date: "2027-02-30", time: "09:00" }, options)).toBeNull();
    expect(resolveCustomSnoozeUntil({ date: "tomorrow", time: "09:00" }, options)).toBeNull();
    expect(resolveCustomSnoozeUntil({ date: "2026-12-24", time: "25:00" }, options)).toBeNull();
  });

  it("round-trips with the prefilled input values", () => {
    const values = snoozeInputValues(at("2026-12-24T08:30:00.000Z"), "Europe/Oslo");
    expect(values).toEqual({ date: "2026-12-24", time: "09:30" });
    expect(resolveCustomSnoozeUntil(values, options)).toBe("2026-12-24T08:30:00.000Z");
  });
});

describe("snoozed list", () => {
  const nowMs = at("2026-12-09T11:00:00.000Z");
  const awake = { id: "awake", snoozedUntil: null, snoozeWokeAt: null };
  const later = { id: "later", snoozedUntil: "2026-12-10T08:00:00.000Z", snoozeWokeAt: null };
  const soon = { id: "soon", snoozedUntil: "2026-12-09T12:00:00.000Z", snoozeWokeAt: null };
  const forever = { id: "forever", snoozedUntil: INDEFINITE_SNOOZE_UNTIL, snoozeWokeAt: null };
  const passed = { id: "passed", snoozedUntil: "2026-12-09T10:00:00.000Z", snoozeWokeAt: null };

  it("hides snoozed conversations and orders them by who wakes first", () => {
    const { awake: shown, snoozed } = partitionSnoozedThreads(
      [later, awake, forever, soon, passed],
      nowMs,
    );
    expect(shown.map((thread) => thread.id)).toEqual(["awake", "passed"]);
    expect(snoozed.map((thread) => thread.id)).toEqual(["soon", "later", "forever"]);
  });

  it("treats a wake time that has passed as awake before the server says so", () => {
    expect(isThreadSnoozed(passed, nowMs)).toBe(false);
    expect(isThreadSnoozed(soon, nowMs)).toBe(true);
    expect(isThreadSnoozed({ snoozedUntil: "garbage" }, nowMs)).toBe(false);
  });

  it("schedules a re-render for the next timed wake, ignoring indefinite snoozes", () => {
    expect(msUntilNextSnoozeWake([later, forever, soon, awake], nowMs)).toBe(60 * 60_000);
    expect(msUntilNextSnoozeWake([forever, awake], nowMs)).toBeNull();
  });

  it("a woken conversation sorts as if it had fresh activity", () => {
    const lastMessageMs = at("2026-12-01T10:00:00.000Z");
    const wokeAt = "2026-12-09T09:00:00.000Z";
    expect(withSnoozeWake(lastMessageMs, { snoozeWokeAt: wokeAt })).toBe(at(wokeAt));
    // Newer real activity wins over an older wake.
    const newerMs = at("2026-12-09T10:00:00.000Z");
    expect(withSnoozeWake(newerMs, { snoozeWokeAt: wokeAt })).toBe(newerMs);
    // A passed wake time counts even before the wake event lands, if asked.
    expect(withSnoozeWake(lastMessageMs, passed, nowMs)).toBe(at(passed.snoozedUntil));
    expect(withSnoozeWake(lastMessageMs, soon, nowMs)).toBe(lastMessageMs);
  });
});
