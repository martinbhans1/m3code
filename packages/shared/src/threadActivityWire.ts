import {
  EventId,
  FOLLOWUP_ACTIVITY_KIND,
  HANDOFF_ACTIVITY_KIND,
  SECRET_REQUEST_REQUESTED_ACTIVITY_KIND,
  SECRET_REQUEST_RESOLVED_ACTIVITY_KIND,
  type OrchestrationThreadActivity,
  type TurnId,
} from "@t3tools/contracts";

import { isHtmlRenderToolName } from "./htmlRender.ts";

/**
 * What a conversation's activity log looks like on its way to a client.
 *
 * The log is nearly all of a conversation's weight: full tool inputs and
 * outputs, megabytes against a few kilobytes of messages. Clients show one line
 * per step, and only once the reader opens a finished turn. So the server sends
 * the fields a timeline reads, and for older turns a marker in place of the
 * steps; opening such a turn fetches them.
 */

// ── Turns whose steps were left out ───────────────────────────────────

/** Stands in for an older turn's steps until the reader opens that turn. */
export const DEFERRED_TURN_WORK_ACTIVITY_KIND = "turn.work-deferred";

/**
 * Kinds left out of older turns. Everything else is either live state (pending
 * questions, follow-ups, handoffs, background tasks) or a handful of rows.
 */
export const DEFERRABLE_ACTIVITY_KINDS = [
  "tool.started",
  "tool.updated",
  "tool.completed",
  "task.progress",
  "runtime.warning",
  "checkpoint.capture.failed",
  "context-window.updated",
] as const;

/** The deferrable kinds a timeline draws, so a turn with only others needs no marker. */
export const DEFERRABLE_VISIBLE_ACTIVITY_KINDS = DEFERRABLE_ACTIVITY_KINDS.filter(
  (kind) => kind !== "tool.started" && kind !== "context-window.updated",
);

/** Steps sent up front, counted in whole turns from the newest. */
export const RECENT_TURN_ACTIVITY_BUDGET = 96;

export interface TurnWorkSummary {
  readonly turnId: TurnId;
  readonly rowCount: number;
  readonly lastActivityAt: string;
  /** Null when nothing deferrable in the turn would be drawn. */
  readonly firstWorkAt: string | null;
  readonly lastWorkAt: string | null;
}

/**
 * The turns to send without their steps: everything past the budget, walking
 * back from the newest. The newest turn always goes out whole, as it may still
 * be running and drawn unfolded.
 */
export function selectDeferredTurns(
  turns: ReadonlyArray<TurnWorkSummary>,
  latestTurnId: TurnId | null,
): TurnWorkSummary[] {
  const newestFirst = turns.toSorted((left, right) =>
    right.lastActivityAt.localeCompare(left.lastActivityAt),
  );
  let remaining = RECENT_TURN_ACTIVITY_BUDGET;
  return newestFirst.filter((turn, index) => {
    remaining -= turn.rowCount;
    return index > 0 && turn.turnId !== latestTurnId && remaining < 0;
  });
}

/**
 * Markers at the first and last step of a deferred turn. Both ends matter: the
 * first places the turn's "Worked for ..." row, the last keeps its duration
 * right when the turn ended on a step rather than a message.
 */
export function makeDeferredTurnMarkers(turn: TurnWorkSummary): OrchestrationThreadActivity[] {
  if (turn.firstWorkAt === null) return [];
  const marker = (edge: "start" | "end", createdAt: string): OrchestrationThreadActivity => ({
    id: EventId.make(`deferred-work:${edge}:${turn.turnId}`),
    tone: "info",
    kind: DEFERRED_TURN_WORK_ACTIVITY_KIND,
    summary: "Loading steps...",
    payload: {},
    turnId: turn.turnId,
    createdAt,
  });
  return turn.lastWorkAt === null || turn.lastWorkAt === turn.firstWorkAt
    ? [marker("start", turn.firstWorkAt)]
    : [marker("start", turn.firstWorkAt), marker("end", turn.lastWorkAt)];
}

/** Log order, as every client and the database sort it. */
export function compareThreadActivities(
  left: OrchestrationThreadActivity,
  right: OrchestrationThreadActivity,
): number {
  if (left.sequence !== undefined && right.sequence !== undefined) {
    if (left.sequence !== right.sequence) return left.sequence - right.sequence;
  } else if (left.sequence !== undefined) {
    return 1;
  } else if (right.sequence !== undefined) {
    return -1;
  }
  return left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id);
}

/**
 * Put a turn's fetched steps where its markers were. Returns the same array
 * when the markers are gone: the turn was reverted or already filled in while
 * the request was out, and its steps must not come back.
 */
export function fillDeferredTurn(
  activities: ReadonlyArray<OrchestrationThreadActivity>,
  turnId: TurnId,
  loaded: ReadonlyArray<OrchestrationThreadActivity>,
): ReadonlyArray<OrchestrationThreadActivity> {
  const isMarker = (activity: OrchestrationThreadActivity) =>
    activity.kind === DEFERRED_TURN_WORK_ACTIVITY_KIND && activity.turnId === turnId;
  if (!activities.some(isMarker)) return activities;
  const present = new Set(activities.map((activity) => activity.id));
  return [
    ...activities.filter((activity) => !isMarker(activity)),
    ...loaded.filter((activity) => !present.has(activity.id)),
  ].toSorted(compareThreadActivities);
}

// ── Retention ─────────────────────────────────────────────────────────

/**
 * Activity kinds clients derive *live state* from rather than just transcript
 * history: follow-up chips, pending approvals and questions, secret requests.
 *
 * These must survive the trim below, however far back they were raised: a
 * pending follow-up is pending until it is acted on, and a chip that quietly
 * disappears because the conversation got long reads as work being lost. They
 * run to a handful of rows per thread, so keeping all of them is free.
 */
const STATEFUL_ACTIVITY_KINDS: ReadonlySet<string> = new Set([
  FOLLOWUP_ACTIVITY_KIND,
  // A handoff carries no turn id, so turn-based retention would drop it and
  // take the "continued in" card and the header backlink with it.
  HANDOFF_ACTIVITY_KIND,
  SECRET_REQUEST_REQUESTED_ACTIVITY_KIND,
  SECRET_REQUEST_RESOLVED_ACTIVITY_KIND,
  "approval.requested",
  "approval.resolved",
  "user-input.requested",
  "user-input.resolved",
  // Dropping a marker would drop the only way to open that turn's steps.
  DEFERRED_TURN_WORK_ACTIVITY_KIND,
]);

/**
 * Trim a thread's activities to `maxActivities`, dropping whole turns from the
 * oldest end and keeping every state-bearing activity. Input and output are
 * oldest-first.
 *
 * Trimming by turn rather than by row is what makes the result readable: a
 * row-count window cuts the oldest surviving turn in half, so the top of the
 * transcript is a tool call with no request and a result with no tool call.
 */
export function capThreadActivities(
  activities: ReadonlyArray<OrchestrationThreadActivity>,
  maxActivities: number,
): OrchestrationThreadActivity[] {
  if (activities.length <= maxActivities) {
    return [...activities];
  }

  const countByTurn = new Map<TurnId | null, number>();
  for (const { turnId } of activities) {
    countByTurn.set(turnId, (countByTurn.get(turnId) ?? 0) + 1);
  }

  // Walk back from the newest, taking whole turns while they fit.
  const retainedTurns = new Set<TurnId | null>();
  let budget = maxActivities;
  for (const { turnId } of activities.toReversed()) {
    if (retainedTurns.has(turnId)) {
      continue;
    }
    const turnSize = countByTurn.get(turnId) ?? 0;
    if (turnSize > budget) {
      break;
    }
    retainedTurns.add(turnId);
    budget -= turnSize;
  }

  // One turn larger than the whole budget: keep its tail rather than nothing.
  const tailStart =
    retainedTurns.size === 0 ? activities.length - maxActivities : activities.length;
  return activities.filter(
    (activity, index) =>
      index >= tailStart ||
      retainedTurns.has(activity.turnId) ||
      STATEFUL_ACTIVITY_KINDS.has(activity.kind),
  );
}

// ── Payloads ──────────────────────────────────────────────────────────

const MAX_DETAIL_CHARS = 20_000;
/** Clients summarise raw output by its first line. */
const MAX_RAW_OUTPUT_CHARS = 4_000;
const CHANGED_FILE_KEYS = [
  "path",
  "filePath",
  "relativePath",
  "filename",
  "newPath",
  "oldPath",
] as const;
const CHANGED_FILE_CONTAINER_KEYS = [
  "item",
  "result",
  "input",
  "data",
  "changes",
  "files",
  "edits",
  "patch",
  "patches",
  "operations",
] as const;
const CHANGED_FILE_MAX_DEPTH = 4;

type JsonRecord = Record<string, unknown>;

function asRecord(value: unknown): JsonRecord | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as JsonRecord) : null;
}

function pick(record: JsonRecord | null, keys: ReadonlyArray<string>): JsonRecord {
  const picked: JsonRecord = {};
  for (const key of keys) {
    if (record?.[key] !== undefined) picked[key] = record[key];
  }
  return picked;
}

/** Only the file paths, at the places clients look for a step's changed files. */
function pickChangedFiles(value: unknown, depth: number): unknown {
  if (depth > CHANGED_FILE_MAX_DEPTH) return undefined;
  if (Array.isArray(value)) {
    const entries = value
      .map((entry) => pickChangedFiles(entry, depth + 1))
      .filter((entry) => entry !== undefined);
    return entries.length > 0 ? entries : undefined;
  }
  const record = asRecord(value);
  if (!record) return undefined;
  const picked: JsonRecord = {};
  for (const key of CHANGED_FILE_KEYS) {
    if (typeof record[key] === "string") picked[key] = record[key];
  }
  for (const key of CHANGED_FILE_CONTAINER_KEYS) {
    const nested = pickChangedFiles(record[key], depth + 1);
    if (nested !== undefined) picked[key] = nested;
  }
  return Object.keys(picked).length > 0 ? picked : undefined;
}

function withCommand(target: JsonRecord, key: string, source: unknown): void {
  const command = pick(asRecord(source), ["command"]);
  if (command.command !== undefined) {
    target[key] = { ...asRecord(target[key]), ...command };
  }
}

function slimToolData(value: unknown, itemType: unknown): unknown {
  const data = asRecord(value);
  if (!data) return value;
  // A recorded follow-up can be missing its body, recovered from this call.
  if (typeof data.toolName === "string" && data.toolName.endsWith("suggest_followup")) return data;
  // The page itself is an attachment; only the result says which one.
  if (isHtmlRenderToolName(data.toolName)) return pick(data, ["toolName", "result"]);

  const slim: JsonRecord = {
    ...asRecord(pickChangedFiles(data, 0)),
    ...pick(data, ["toolName", "toolCallId", "kind", "command"]),
  };
  const rawOutput = asRecord(data.rawOutput);
  if (rawOutput) {
    const output = pick(rawOutput, ["totalFiles", "truncated", "content", "stdout"]);
    for (const key of ["content", "stdout"]) {
      const text = output[key];
      if (typeof text === "string") output[key] = text.trim().slice(0, MAX_RAW_OUTPUT_CHARS);
    }
    slim.rawOutput = output;
  }
  const item = asRecord(data.item);
  if (item && itemType === "image_view") {
    // Keep only the output reference. The result itself can be megabytes.
    slim.item = pick(item, ["type", "status", "savedPath", "path"]);
    if (item.failure) (slim.item as JsonRecord).failure = true;
  } else if (item && itemType === "mcp_tool_call") {
    // Shown in full when the step is opened.
    slim.item = item;
  } else if (item) {
    const slimItem: JsonRecord = { ...asRecord(slim.item), ...pick(item, ["command"]) };
    withCommand(slimItem, "input", item.input);
    withCommand(slimItem, "result", item.result);
    if (Object.keys(slimItem).length > 0) slim.item = slimItem;
  }
  return slim;
}

export function slimTimelinePayload(payload: unknown): unknown {
  const record = asRecord(payload);
  if (!record) return payload;
  const { data, detail, ...rest } = record;
  return {
    ...rest,
    // Structured detail is the provider's raw event; clients only show text.
    ...(typeof detail === "string" ? { detail: detail.slice(0, MAX_DETAIL_CHARS) } : {}),
    ...(data === undefined ? {} : { data: slimToolData(data, record.itemType) }),
  };
}

const SLIMMED_ACTIVITY_KINDS: ReadonlySet<string> = new Set([
  "tool.updated",
  "tool.completed",
  "runtime.warning",
  "checkpoint.capture.failed",
]);

function hasTokenCount(activity: OrchestrationThreadActivity): boolean {
  const usedTokens = asRecord(activity.payload)?.usedTokens;
  return typeof usedTokens === "number" && usedTokens >= 0;
}

/**
 * The same log without what no client reads: the bodies of tool calls, the
 * "started" half of each one, and all but the newest context-window reading.
 */
export function slimThreadActivities(
  activities: ReadonlyArray<OrchestrationThreadActivity>,
): OrchestrationThreadActivity[] {
  const latestContextWindow = activities.findLast(
    (activity) => activity.kind === "context-window.updated" && hasTokenCount(activity),
  );
  const slimmed: OrchestrationThreadActivity[] = [];
  for (const activity of activities) {
    if (activity.kind === "tool.started") continue;
    if (activity.kind === "context-window.updated" && activity !== latestContextWindow) continue;
    slimmed.push(
      SLIMMED_ACTIVITY_KINDS.has(activity.kind)
        ? { ...activity, payload: slimTimelinePayload(activity.payload) }
        : activity,
    );
  }
  return slimmed;
}
