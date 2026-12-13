import { ThreadId } from "@t3tools/contracts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import { SqlitePersistenceMemory } from "../../persistence/Layers/Sqlite.ts";
import { RepositoryIdentityResolverLive } from "../../project/Layers/RepositoryIdentityResolver.ts";
import { ProjectionSnapshotQuery } from "../Services/ProjectionSnapshotQuery.ts";
import { ORCHESTRATION_PROJECTOR_NAMES } from "./ProjectionPipeline.ts";
import { OrchestrationProjectionSnapshotQueryLive } from "./ProjectionSnapshotQuery.ts";

const encode = Schema.encodeSync(Schema.UnknownFromJsonString);
const layer = OrchestrationProjectionSnapshotQueryLive.pipe(
  Layer.provideMerge(RepositoryIdentityResolverLive),
  Layer.provideMerge(SqlitePersistenceMemory),
  Layer.provideMerge(NodeServices.layer),
);

it.live(
  "measures short reconnects against a populated SQLite projection",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const query = yield* ProjectionSnapshotQuery;
      const now = "2026-01-01T00:00:00.000Z";
      yield* sql`INSERT INTO projection_projects(project_id,title,workspace_root,default_model_selection_json,scripts_json,created_at,updated_at)
    VALUES ('p','Bench','/workspace','{"instanceId":"codex","model":"gpt-5-codex"}','[]',${now},${now})`;
      yield* sql`WITH RECURSIVE series(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM series WHERE n<1000)
    INSERT INTO projection_threads(thread_id,project_id,title,model_selection_json,runtime_mode,interaction_mode,created_at,updated_at)
    SELECT 't-'||n,'p','Conversation '||n,'{"instanceId":"codex","model":"gpt-5-codex"}','full-access','default',${now},${now} FROM series`;
      yield* sql`WITH RECURSIVE series(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM series WHERE n<101)
    INSERT INTO orchestration_events(sequence,event_id,aggregate_kind,stream_id,stream_version,event_type,occurred_at,actor_kind,payload_json,metadata_json)
    SELECT n,'e-'||n,'thread','t-'||(n%3+1),n,'thread.activity-appended',${now},'provider','{}','{}' FROM series`;
      for (const projector of Object.values(ORCHESTRATION_PROJECTOR_NAMES)) {
        yield* sql`INSERT INTO projection_state(projector,last_applied_sequence,updated_at) VALUES(${projector},101,${now})`;
      }

      const delta = query.getShellDelta;
      for (const mode of ["snapshot", "resume"]) {
        const samples: number[] = [];
        for (let i = 0; i < 13; i++) {
          const start = performance.now();
          const item =
            mode === "snapshot"
              ? { kind: "snapshot" as const, snapshot: yield* query.getShellSnapshot() }
              : yield* delta(1);
          const bytes = Buffer.byteLength(encode(item));
          if (i >= 2) samples.push(performance.now() - start);
          assert.isNotNull(item);
          if (item?.kind === "snapshot") assert.equal(item.snapshot.threads.length, 1000);
          else
            assert.deepEqual(
              item?.events.map((e) => e.sequence),
              [99, 100, 101],
            );
          if (i === 12)
            yield* Effect.log("M3 reconnect", {
              mode,
              bytes,
              medianMs: samples.toSorted((a, b) => a - b)[5],
            });
        }
      }
      const detail = yield* query.getThreadStreamSnapshot(ThreadId.make("t-3"), "timeline");
      assert.equal(detail.snapshotSequence, 101);
      assert.equal(detail.thread._tag, "Some");
      assert.deepEqual((yield* delta(101))?.events, []);
      assert.isNull(yield* delta(102));
      yield* sql`UPDATE projection_threads SET archived_at=${now} WHERE thread_id='t-3'`;
      assert.deepEqual((yield* delta(100))?.events, [
        { kind: "thread-removed", threadId: ThreadId.make("t-3"), sequence: 101 },
      ]);
      yield* sql`UPDATE orchestration_events SET aggregate_kind='project' WHERE sequence=100`;
      assert.isNull(yield* delta(99));
      yield* sql`DELETE FROM orchestration_events WHERE sequence=100`;
      assert.isNull(yield* delta(99));
    }).pipe(Effect.provide(layer)),
  15000,
);
