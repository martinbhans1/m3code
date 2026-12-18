import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

// Only new projections use this reference. Old rows remain self-contained,
// so opening a large existing database requires no payload rewrite.
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`ALTER TABLE projection_thread_activities ADD COLUMN payload_event_sequence INTEGER REFERENCES orchestration_events(sequence)`;
});
