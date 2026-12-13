import { createHash, randomBytes, randomUUID } from "node:crypto";
import { ScheduledTaskDefinition, type ScheduledTaskList } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/unstable/sql/SqlClient";

const storedTask = Schema.fromJsonString(ScheduledTaskDefinition);
export const decodeTask = Schema.decodeUnknownEffect(storedTask);
const encodeTask = Schema.encodeEffect(storedTask);
const digest = (token: string) => createHash("sha256").update(token).digest("hex");

export const createTask = Effect.fn("ScheduledTasks.create")(function* (
  definition: ScheduledTaskDefinition,
) {
  const sql = yield* SqlClient.SqlClient;
  const id = randomUUID();
  const token =
    definition.trigger.kind === "webhook" ? randomBytes(32).toString("base64url") : null;
  const firstAt = definition.trigger.kind === "webhook" ? null : definition.trigger.firstAt;
  yield* sql`INSERT INTO scheduled_tasks(id, definition, token_hash, next_at)
    VALUES (${id}, ${yield* encodeTask(definition)}, ${token ? digest(token) : null}, ${firstAt})`;
  return { id, token };
});

interface TaskRow {
  id: string;
  definition: string;
  paused: number;
  nextAt: number | null;
  lastSent: number | null;
  error: string | null;
}

export const listTasks = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<TaskRow>`SELECT id, definition, paused, next_at AS nextAt,
    last_sent AS lastSent, error FROM scheduled_tasks ORDER BY rowid DESC`;
  return yield* Effect.forEach(rows, (row) =>
    decodeTask(row.definition).pipe(
      Effect.map(
        (definition) =>
          ({ ...row, definition, paused: Boolean(row.paused) }) satisfies ScheduledTaskList[number],
      ),
    ),
  );
});

export const manageTask = Effect.fn("ScheduledTasks.manage")(function* (
  id: string,
  action: "pause" | "resume" | "delete",
) {
  const sql = yield* SqlClient.SqlClient;
  if (action === "delete") {
    yield* sql`DELETE FROM scheduled_tasks WHERE id = ${id}`;
  } else {
    yield* sql`UPDATE scheduled_tasks SET paused = ${action === "pause" ? 1 : 0} WHERE id = ${id}`;
  }
});

// Admit one pending trigger per task and throttle retries. The external caller
// cannot change the project, provider, permissions or saved prompt.
export const triggerWebhook = Effect.fn("ScheduledTasks.trigger")(function* (
  token: string,
  now: number,
) {
  const sql = yield* SqlClient.SqlClient;
  const hash = digest(token);
  const rows = yield* sql`UPDATE scheduled_tasks SET next_at = ${now}
    WHERE token_hash = ${hash} AND paused = 0 AND next_at IS NULL
      AND (last_sent IS NULL OR last_sent <= ${now - 60000})
    RETURNING id`;
  if (rows.length) return 202;
  const exists =
    yield* sql`SELECT id FROM scheduled_tasks WHERE token_hash = ${hash} AND paused = 0`;
  return exists.length ? 429 : 401;
});

export const dueTasks = Effect.fn("ScheduledTasks.due")(function* (now: number) {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql<{ id: string; due: number }>`SELECT id, next_at AS due FROM scheduled_tasks
    WHERE paused = 0 AND next_at <= ${now} AND (lease_until IS NULL OR lease_until <= ${now})
    ORDER BY next_at LIMIT 16`;
});

// A second local backend can share state.sqlite. Claim the individual run
// atomically and leave its due time intact until both commands are accepted.
export const claimTask = Effect.fn("ScheduledTasks.claim")(function* (
  id: string,
  due: number,
  now: number,
) {
  const sql = yield* SqlClient.SqlClient;
  const until = now + 120000;
  const [row] = yield* sql<{ definition: string }>`UPDATE scheduled_tasks SET lease_until = ${until}
    WHERE id = ${id} AND paused = 0 AND next_at = ${due} AND next_at <= ${now}
      AND (lease_until IS NULL OR lease_until <= ${now})
    RETURNING definition`;
  return row ? { id, due, until, definition: row.definition } : null;
});

export const finishTask = Effect.fn("ScheduledTasks.finish")(function* (
  claim: { id: string; due: number; until: number },
  now: number,
  intervalMinutes: number | null,
  error: string | null,
) {
  const sql = yield* SqlClient.SqlClient;
  // Missed intervals collapse into one catch-up run, anchored to the original cadence.
  const interval = intervalMinutes === null ? null : intervalMinutes * 60000;
  const next =
    interval === null
      ? null
      : claim.due + Math.max(1, Math.floor((now - claim.due) / interval) + 1) * interval;
  yield* sql`UPDATE scheduled_tasks SET next_at = ${next}, lease_until = NULL,
    last_sent = COALESCE(${error === null ? now : null}, last_sent), error = ${error}
    WHERE id = ${claim.id} AND next_at = ${claim.due} AND lease_until = ${claim.until}`;
});
