import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE IF NOT EXISTS scheduled_tasks (
    id TEXT PRIMARY KEY,
    definition TEXT NOT NULL,
    token_hash TEXT UNIQUE,
    paused INTEGER NOT NULL DEFAULT 0,
    next_at INTEGER,
    lease_until INTEGER,
    last_sent INTEGER,
    error TEXT
  )`;
  yield* sql`CREATE INDEX IF NOT EXISTS scheduled_tasks_due
    ON scheduled_tasks(next_at) WHERE paused = 0 AND next_at IS NOT NULL`;
});
