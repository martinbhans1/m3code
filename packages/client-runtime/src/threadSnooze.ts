// @effect-diagnostics globalDate:off
// Wall-clock snooze maths needs the device's local calendar and Intl formatting,
// which is exactly what Date provides; there is no Effect clock in this path.
/**
 * Snoozing, as every client sees it: the menu of wake times, the wall-clock
 * maths behind them, and how a snooze shapes the conversation list.
 *
 * The server owns the wake-up itself (it fires with no client open). Clients
 * only decide what to offer, what to hide, and where a woken conversation
 * sorts, and they all decide it here so desktop and phone never disagree.
 */
import { INDEFINITE_SNOOZE_UNTIL, isIndefiniteSnooze } from "@t3tools/shared/threadDisposition";

export { INDEFINITE_SNOOZE_UNTIL, isIndefiniteSnooze };

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;

/** The hour "tomorrow morning" and "next week" wake at, in the user's time zone. */
export const SNOOZE_MORNING_HOUR = 9;

/**
 * Before this hour it is still "last night": a snooze for "tomorrow morning"
 * set at 00:30 means the morning about to come, not the one after it.
 */
const SNOOZE_NIGHT_ENDS_HOUR = 5;

// ── Wall clock ──────────────────────────────────────────────────────────

/** A calendar date and time of day in some time zone. Month is 1-12. */
interface WallClock {
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly hour: number;
  readonly minute: number;
  /** 0 = Sunday. */
  readonly weekday: number;
}

const WEEKDAY_INDEX: Readonly<Record<string, number>> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

const zonedFormatters = new Map<string, Intl.DateTimeFormat>();

function zonedFormatter(timeZone: string): Intl.DateTimeFormat {
  let formatter = zonedFormatters.get(timeZone);
  if (formatter === undefined) {
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      weekday: "short",
    });
    zonedFormatters.set(timeZone, formatter);
  }
  return formatter;
}

/**
 * The wall clock at an instant. Without a time zone this is the device's own,
 * read through Date's local getters, which every JS engine supports; a named
 * zone goes through Intl and is what makes the maths testable anywhere.
 */
function wallClockAt(ms: number, timeZone: string | undefined): WallClock {
  if (timeZone === undefined) {
    const date = new Date(ms);
    return {
      year: date.getFullYear(),
      month: date.getMonth() + 1,
      day: date.getDate(),
      hour: date.getHours(),
      minute: date.getMinutes(),
      weekday: date.getDay(),
    };
  }
  const parts: Record<string, string> = {};
  for (const part of zonedFormatter(timeZone).formatToParts(ms)) {
    parts[part.type] = part.value;
  }
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    // Some engines render midnight as "24" even with h23.
    hour: Number(parts.hour) % 24,
    minute: Number(parts.minute),
    weekday: WEEKDAY_INDEX[parts.weekday ?? ""] ?? 0,
  };
}

/** How far a zone's wall clock runs ahead of UTC at an instant, in ms. */
function zoneOffsetMs(ms: number, timeZone: string): number {
  const wall = wallClockAt(ms, timeZone);
  const asUtc = Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute);
  return asUtc - Math.floor(ms / MINUTE_MS) * MINUTE_MS;
}

/**
 * The instant a wall-clock time happens. A time skipped by a DST jump lands
 * just after the jump; a repeated one resolves to its first occurrence.
 */
function instantOfWallClock(
  wall: Pick<WallClock, "year" | "month" | "day" | "hour" | "minute">,
  timeZone: string | undefined,
): number {
  if (timeZone === undefined) {
    return new Date(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute).getTime();
  }
  const guess = Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute);
  const firstOffset = zoneOffsetMs(guess, timeZone);
  const candidate = guess - firstOffset;
  const secondOffset = zoneOffsetMs(candidate, timeZone);
  return secondOffset === firstOffset ? candidate : guess - secondOffset;
}

/**
 * Calendar-day advance. Adding 24h instead lands on the wrong day across a DST
 * change, so the date is advanced as a date and the time is re-resolved.
 */
function addCalendarDays(
  wall: Pick<WallClock, "year" | "month" | "day">,
  days: number,
): Pick<WallClock, "year" | "month" | "day"> {
  const shifted = new Date(Date.UTC(wall.year, wall.month - 1, wall.day + days));
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth() + 1,
    day: shifted.getUTCDate(),
  };
}

// ── Presets ─────────────────────────────────────────────────────────────

export type SnoozePresetId =
  | "one-hour"
  | "three-hours"
  | "tomorrow-morning"
  | "next-week"
  | "indefinite";

export interface SnoozePreset {
  readonly id: SnoozePresetId;
  readonly label: string;
  /** When it would wake, for the right-hand side of a menu row ("Tue 09:00"). Empty for indefinite. */
  readonly detail: string;
  /** ISO wake time to send with thread.snooze. */
  readonly snoozedUntil: string;
}

export interface SnoozeClockOptions {
  /** The current instant. */
  readonly now: Date | number;
  /** IANA zone the wall-clock presets are in. Defaults to the device's. */
  readonly timeZone?: string | undefined;
  /** Locale for the human-readable labels. Defaults to the device's. */
  readonly locale?: string | undefined;
}

const toMs = (now: Date | number) => (typeof now === "number" ? now : now.getTime());

/** When "tomorrow morning" is, from `now`. */
export function tomorrowMorningAt(options: SnoozeClockOptions): number {
  const nowMs = toMs(options.now);
  const wall = wallClockAt(nowMs, options.timeZone);
  const date = wall.hour < SNOOZE_NIGHT_ENDS_HOUR ? wall : addCalendarDays(wall, 1);
  return instantOfWallClock({ ...date, hour: SNOOZE_MORNING_HOUR, minute: 0 }, options.timeZone);
}

/** When "next week" is: the coming Monday morning (a week on, if today is Monday). */
export function nextWeekMorningAt(options: SnoozeClockOptions): number {
  const nowMs = toMs(options.now);
  const wall = wallClockAt(nowMs, options.timeZone);
  const daysUntilMonday = (1 - wall.weekday + 7) % 7 || 7;
  const date = addCalendarDays(wall, daysUntilMonday);
  return instantOfWallClock({ ...date, hour: SNOOZE_MORNING_HOUR, minute: 0 }, options.timeZone);
}

/**
 * The wake times offered in every snooze menu, soonest first. "Next week" is
 * dropped when it is the same moment as "tomorrow morning" (on a Sunday).
 */
export function resolveSnoozePresets(options: SnoozeClockOptions): ReadonlyArray<SnoozePreset> {
  const nowMs = toMs(options.now);
  const at = (ms: number) => new Date(ms).toISOString();
  const tomorrow = tomorrowMorningAt(options);
  const nextWeek = nextWeekMorningAt(options);
  const presets: SnoozePreset[] = [
    {
      id: "one-hour",
      label: "1 hour",
      detail: formatSnoozeWake(at(nowMs + HOUR_MS), options),
      snoozedUntil: at(nowMs + HOUR_MS),
    },
    {
      id: "three-hours",
      label: "3 hours",
      detail: formatSnoozeWake(at(nowMs + 3 * HOUR_MS), options),
      snoozedUntil: at(nowMs + 3 * HOUR_MS),
    },
    {
      id: "tomorrow-morning",
      label: "Tomorrow morning",
      detail: formatSnoozeWake(at(tomorrow), options),
      snoozedUntil: at(tomorrow),
    },
  ];
  if (nextWeek !== tomorrow) {
    presets.push({
      id: "next-week",
      label: "Next week",
      detail: formatSnoozeWake(at(nextWeek), options),
      snoozedUntil: at(nextWeek),
    });
  }
  presets.push({
    id: "indefinite",
    label: "Indefinitely",
    detail: "",
    snoozedUntil: INDEFINITE_SNOOZE_UNTIL,
  });
  return presets;
}

/**
 * A wake time the user typed: a local date ("2026-12-24") and time ("09:30").
 * Null when either is malformed, the date does not exist, or it is not in the
 * future, so callers can keep the confirm button disabled.
 */
export function resolveCustomSnoozeUntil(
  input: { readonly date: string; readonly time: string },
  options: SnoozeClockOptions,
): string | null {
  const dateMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(input.date.trim());
  const timeMatch = /^(\d{1,2}):(\d{2})$/.exec(input.time.trim());
  if (!dateMatch || !timeMatch) return null;
  const year = Number(dateMatch[1]);
  const month = Number(dateMatch[2]);
  const day = Number(dateMatch[3]);
  const hour = Number(timeMatch[1]);
  const minute = Number(timeMatch[2]);
  if (month < 1 || month > 12 || hour > 23 || minute > 59) return null;
  // Reject rolled-over dates ("2026-02-30") rather than silently moving them.
  const normalized = addCalendarDays({ year, month, day }, 0);
  if (normalized.year !== year || normalized.month !== month || normalized.day !== day) {
    return null;
  }
  const wakeMs = instantOfWallClock({ year, month, day, hour, minute }, options.timeZone);
  if (!Number.isFinite(wakeMs) || wakeMs <= toMs(options.now)) return null;
  return new Date(wakeMs).toISOString();
}

/** "YYYY-MM-DD" and "HH:MM" for an instant, for prefilling a date/time input. */
export function snoozeInputValues(
  ms: number,
  timeZone?: string,
): { readonly date: string; readonly time: string } {
  const wall = wallClockAt(ms, timeZone);
  const pad = (value: number, width = 2) => String(value).padStart(width, "0");
  return {
    date: `${pad(wall.year, 4)}-${pad(wall.month)}-${pad(wall.day)}`,
    time: `${pad(wall.hour)}:${pad(wall.minute)}`,
  };
}

// ── Labels ──────────────────────────────────────────────────────────────

/**
 * When a snooze ends, as a person says it: "15:45" today, "tomorrow 09:00",
 * "Mon 09:00" within the week, "24 Dec 09:00" beyond it, "until you wake it"
 * for an indefinite snooze.
 */
export function formatSnoozeWake(snoozedUntil: string, options: SnoozeClockOptions): string {
  if (isIndefiniteSnooze(snoozedUntil)) return "until you wake it";
  const wakeMs = Date.parse(snoozedUntil);
  if (Number.isNaN(wakeMs)) return "";
  const nowMs = toMs(options.now);
  const { timeZone, locale } = options;
  const time = new Date(wakeMs).toLocaleTimeString(locale, {
    hour: "numeric",
    minute: "2-digit",
    ...(timeZone ? { timeZone } : {}),
  });
  const wakeDay = wallClockAt(wakeMs, timeZone);
  const today = wallClockAt(nowMs, timeZone);
  const dayIndex = (wall: Pick<WallClock, "year" | "month" | "day">) =>
    Date.UTC(wall.year, wall.month - 1, wall.day) / (24 * HOUR_MS);
  const daysAway = dayIndex(wakeDay) - dayIndex(today);
  if (daysAway <= 0) return time;
  if (daysAway === 1) return `tomorrow ${time}`;
  if (daysAway < 7) {
    const weekday = new Date(wakeMs).toLocaleDateString(locale, {
      weekday: "short",
      ...(timeZone ? { timeZone } : {}),
    });
    return `${weekday} ${time}`;
  }
  const date = new Date(wakeMs).toLocaleDateString(locale, {
    day: "numeric",
    month: "short",
    ...(wakeDay.year !== today.year ? { year: "numeric" } : {}),
    ...(timeZone ? { timeZone } : {}),
  });
  return `${date} ${time}`;
}

// ── The list ────────────────────────────────────────────────────────────

/** The snooze fields of a thread shell, optional because older servers omit them. */
export interface ThreadSnoozeFields {
  readonly snoozedUntil?: string | null | undefined;
  readonly snoozeWokeAt?: string | null | undefined;
}

/**
 * Whether a conversation belongs in the Snoozed section right now. A wake time
 * that has passed reads as awake even before the server's wake event arrives,
 * so a client that was offline at the moment never shows a stale snooze.
 */
export function isThreadSnoozed(thread: ThreadSnoozeFields, nowMs: number): boolean {
  if (thread.snoozedUntil == null) return false;
  const wakeMs = Date.parse(thread.snoozedUntil);
  // An unreadable wake time never hides a conversation.
  if (Number.isNaN(wakeMs)) return false;
  return wakeMs > nowMs;
}

/**
 * Split a list into the conversations to show and the snoozed ones. Awake
 * threads keep their order; snoozed ones are ordered by who wakes first, with
 * indefinite snoozes last.
 */
export function partitionSnoozedThreads<T extends ThreadSnoozeFields>(
  threads: ReadonlyArray<T>,
  nowMs: number,
): { readonly awake: T[]; readonly snoozed: T[] } {
  const awake: T[] = [];
  const snoozed: T[] = [];
  for (const thread of threads) {
    (isThreadSnoozed(thread, nowMs) ? snoozed : awake).push(thread);
  }
  snoozed.sort((left, right) => Date.parse(left.snoozedUntil!) - Date.parse(right.snoozedUntil!));
  return { awake, snoozed };
}

/**
 * The moment a woken conversation counts as active from. Fed into the list
 * sort as if it were fresh activity, so a conversation coming back from a
 * snooze lands at the top under whichever sort the user picked. Also covers a
 * wake time that passed before the server's wake event arrived.
 */
export function snoozeWakeActivityMs(thread: ThreadSnoozeFields, nowMs?: number): number | null {
  if (thread.snoozeWokeAt != null) {
    const wokeMs = Date.parse(thread.snoozeWokeAt);
    if (!Number.isNaN(wokeMs)) return wokeMs;
  }
  if (nowMs !== undefined && thread.snoozedUntil != null) {
    const wakeMs = Date.parse(thread.snoozedUntil);
    if (!Number.isNaN(wakeMs) && wakeMs <= nowMs) return wakeMs;
  }
  return null;
}

/** A list sort timestamp, lifted by a snooze wake that happened after it. */
export function withSnoozeWake(sortMs: number, thread: ThreadSnoozeFields, nowMs?: number): number {
  const wokeMs = snoozeWakeActivityMs(thread, nowMs);
  return wokeMs !== null && wokeMs > sortMs ? wokeMs : sortMs;
}

/**
 * Milliseconds until the next snoozed conversation in a list wakes, so a list
 * can re-render at that moment instead of polling. Null when nothing wakes.
 */
export function msUntilNextSnoozeWake(
  threads: ReadonlyArray<ThreadSnoozeFields>,
  nowMs: number,
): number | null {
  let next: number | null = null;
  for (const thread of threads) {
    if (!isThreadSnoozed(thread, nowMs) || isIndefiniteSnooze(thread.snoozedUntil!)) continue;
    const remaining = Date.parse(thread.snoozedUntil!) - nowMs;
    if (next === null || remaining < next) next = remaining;
  }
  return next;
}
