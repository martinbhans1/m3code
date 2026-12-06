import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

/**
 * Adds snoozing: when a conversation should come back (`snoozed_until`), when
 * it was put away (`snoozed_at`), and when it last woke (`snooze_woke_at`),
 * which is what lifts a woken conversation to the top of the list.
 *
 * The wake time lives in the projection rather than only in a timer so the
 * server can re-arm every pending wake after a restart.
 *
 * Nothing to backfill: no conversation was snoozed before this existed.
 */
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const columns = yield* sql<{ readonly name: string }>`
    PRAGMA table_info(projection_threads)
  `;
  const has = (name: string) => columns.some((column) => column.name === name);

  if (!has("snoozed_until")) {
    yield* sql`
      ALTER TABLE projection_threads
      ADD COLUMN snoozed_until TEXT
    `;
  }
  if (!has("snoozed_at")) {
    yield* sql`
      ALTER TABLE projection_threads
      ADD COLUMN snoozed_at TEXT
    `;
  }
  if (!has("snooze_woke_at")) {
    yield* sql`
      ALTER TABLE projection_threads
      ADD COLUMN snooze_woke_at TEXT
    `;
  }
});
