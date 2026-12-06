import { INDEFINITE_SNOOZE_UNTIL } from "@t3tools/client-runtime";
import { describe, expect, it } from "vite-plus/test";

import { buildSnoozeContextMenuItems, resolveSnoozeContextMenuChoice } from "./ThreadSnooze.logic";

const NOW = Date.parse("2026-12-09T11:00:00.000Z");

describe("snooze context menu", () => {
  it("offers a Snooze submenu for an awake conversation, ending in a custom choice", () => {
    const [snooze] = buildSnoozeContextMenuItems({ snoozedUntil: null }, NOW);
    expect(snooze?.label).toBe("Snooze");
    const ids = snooze?.children?.map((item) => item.id) ?? [];
    expect(ids.at(-1)).toBe("snooze:custom");
    expect(ids).toContain(`snooze:preset:${INDEFINITE_SNOOZE_UNTIL}`);
    expect(ids).toContain("snooze:preset:2026-12-09T12:00:00.000Z");
  });

  it("offers Wake now for a snoozed conversation", () => {
    const items = buildSnoozeContextMenuItems({ snoozedUntil: "2026-12-10T08:00:00.000Z" }, NOW);
    expect(items).toEqual([{ id: "snooze:wake", label: "Wake now" }]);
  });

  it("maps clicks back to what to do, and ignores everything else", () => {
    expect(resolveSnoozeContextMenuChoice("snooze:preset:2026-12-09T12:00:00.000Z")).toEqual({
      kind: "snooze",
      snoozedUntil: "2026-12-09T12:00:00.000Z",
    });
    expect(resolveSnoozeContextMenuChoice("snooze:custom")).toEqual({ kind: "custom" });
    expect(resolveSnoozeContextMenuChoice("snooze:wake")).toEqual({ kind: "wake" });
    expect(resolveSnoozeContextMenuChoice("snooze:menu")).toBeNull();
    expect(resolveSnoozeContextMenuChoice("pin")).toBeNull();
    expect(resolveSnoozeContextMenuChoice(null)).toBeNull();
  });
});
