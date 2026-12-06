import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

/**
 * Marks a thread as a side chat of the conversation in `source_thread_id`, so
 * the sidebar can keep it beside that conversation instead of listing it.
 *
 * Kept fresh by refreshThreadShellSummary from the `thread.handoff` activity
 * (direction "sideChatOf") that starting a side chat records. Side chats did
 * not exist before this column, so there is nothing to backfill.
 */
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const columns = yield* sql<{ readonly name: string }>`
    PRAGMA table_info(projection_threads)
  `;

  if (columns.some((column) => column.name === "is_side_chat")) {
    return;
  }

  yield* sql`
    ALTER TABLE projection_threads
    ADD COLUMN is_side_chat INTEGER NOT NULL DEFAULT 0
  `;
});
