import { INDEFINITE_SNOOZE_UNTIL } from "@t3tools/client-runtime";
import { describe, expect, it } from "vite-plus/test";

import { splitHomeThreads, threadActivityMs } from "./threadSnooze";

const NOW = Date.parse("2026-12-09T12:00:00.000Z");

function thread(id: string, fields: Partial<Record<string, string | null>> = {}) {
  return {
    id,
    createdAt: "2026-12-01T09:00:00.000Z",
    updatedAt: "2026-12-01T09:00:00.000Z",
    snoozedUntil: null as string | null,
    snoozeWokeAt: null as string | null,
    ...fields,
  };
}

describe("threadActivityMs", () => {
  it("puts a conversation that just woke above one with older real activity", () => {
    const woken = thread("woken", { snoozeWokeAt: "2026-12-09T11:59:00.000Z" });
    const busy = thread("busy", { updatedAt: "2026-12-09T11:00:00.000Z" });
    const order = [busy, woken].toSorted(
      (left, right) => threadActivityMs(right, NOW) - threadActivityMs(left, NOW),
    );
    expect(order.map((entry) => entry.id)).toEqual(["woken", "busy"]);
  });

  it("treats a wake time that has passed as the wake, before the server says so", () => {
    const due = thread("due", { snoozedUntil: "2026-12-09T11:30:00.000Z" });
    expect(threadActivityMs(due, NOW)).toBe(Date.parse("2026-12-09T11:30:00.000Z"));
  });
});

describe("splitHomeThreads", () => {
  const awake = thread("awake");
  const later = thread("later", { snoozedUntil: "2026-12-10T08:00:00.000Z" });
  const soon = thread("soon", { snoozedUntil: "2026-12-09T13:00:00.000Z" });
  const forever = thread("forever", { snoozedUntil: INDEFINITE_SNOOZE_UNTIL });

  it("moves snoozed conversations out of the list, soonest to wake first", () => {
    const { listed, snoozed } = splitHomeThreads([later, awake, forever, soon], {
      nowMs: NOW,
      searching: false,
    });
    expect(listed.map((entry) => entry.id)).toEqual(["awake"]);
    expect(snoozed.map((entry) => entry.id)).toEqual(["soon", "later", "forever"]);
  });

  it("keeps snoozed conversations findable while searching", () => {
    const { listed, snoozed } = splitHomeThreads([awake, soon], { nowMs: NOW, searching: true });
    expect(listed.map((entry) => entry.id)).toEqual(["awake", "soon"]);
    expect(snoozed).toEqual([]);
  });
});
