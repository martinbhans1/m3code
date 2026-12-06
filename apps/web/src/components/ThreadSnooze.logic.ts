import {
  isThreadSnoozed,
  resolveSnoozePresets,
  type SnoozePreset,
  type ThreadSnoozeFields,
} from "@t3tools/client-runtime";
import type { ContextMenuItem } from "@t3tools/contracts";

/** Ids the snooze entries use in a context menu, prefixed so they never collide. */
const SNOOZE_ITEM_PREFIX = "snooze:";
const SNOOZE_CUSTOM_ID = `${SNOOZE_ITEM_PREFIX}custom`;
const SNOOZE_WAKE_ID = `${SNOOZE_ITEM_PREFIX}wake`;

/** A menu row: the preset's name, with when it would wake alongside. */
export function snoozePresetMenuLabel(preset: SnoozePreset): string {
  return preset.detail ? `${preset.label} (${preset.detail})` : preset.label;
}

/**
 * The snooze entry for a conversation's context menu: a "Snooze" submenu while
 * it is awake, "Wake now" while it is snoozed.
 */
export function buildSnoozeContextMenuItems(
  thread: ThreadSnoozeFields,
  nowMs: number,
): ContextMenuItem[] {
  if (isThreadSnoozed(thread, nowMs)) {
    return [{ id: SNOOZE_WAKE_ID, label: "Wake now" }];
  }
  return [
    {
      id: `${SNOOZE_ITEM_PREFIX}menu`,
      label: "Snooze",
      children: [
        ...resolveSnoozePresets({ now: nowMs }).map((preset) => ({
          id: `${SNOOZE_ITEM_PREFIX}preset:${preset.snoozedUntil}`,
          label: snoozePresetMenuLabel(preset),
        })),
        { id: SNOOZE_CUSTOM_ID, label: "Custom date and time…" },
      ],
    },
  ];
}

export type SnoozeMenuChoice =
  | { readonly kind: "snooze"; readonly snoozedUntil: string }
  | { readonly kind: "custom" }
  | { readonly kind: "wake" };

/** What a clicked context menu id asks for, or null when it is not a snooze entry. */
export function resolveSnoozeContextMenuChoice(clicked: string | null): SnoozeMenuChoice | null {
  if (clicked === null || !clicked.startsWith(SNOOZE_ITEM_PREFIX)) return null;
  if (clicked === SNOOZE_WAKE_ID) return { kind: "wake" };
  if (clicked === SNOOZE_CUSTOM_ID) return { kind: "custom" };
  const presetPrefix = `${SNOOZE_ITEM_PREFIX}preset:`;
  if (clicked.startsWith(presetPrefix)) {
    return { kind: "snooze", snoozedUntil: clicked.slice(presetPrefix.length) };
  }
  return null;
}
