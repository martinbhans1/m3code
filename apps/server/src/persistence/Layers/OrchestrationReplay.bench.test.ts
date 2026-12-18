// M3_BENCH_REPLAY=1 vp test --reporter=verbose --exclude "**/.claude/**" OrchestrationReplay.bench.test.ts
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import { OrchestrationEventStore } from "../Services/OrchestrationEventStore.ts";
import { OrchestrationEventStoreLive } from "./OrchestrationEventStore.ts";
import { SqlitePersistenceMemory } from "./Sqlite.ts";

if (process.env.M3_BENCH_REPLAY === "1") {
  it.live("compares collecting oversized replay with rejecting before decode", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const store = yield* OrchestrationEventStore;
      yield* sql`
      WITH RECURSIVE rows(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM rows WHERE n<256)
      INSERT INTO orchestration_events(event_id,aggregate_kind,stream_id,stream_version,event_type,occurred_at,actor_kind,payload_json,metadata_json)
      SELECT 'bench-'||n,'project','bench',n,'project.created','2026-01-01T00:00:00.000Z','server',
        json_object('projectId','bench','title','Benchmark','workspaceRoot',${"/" + "x".repeat(65536)},'defaultModelSelection',NULL,'scripts',json_array(),'createdAt','2026-01-01T00:00:00.000Z','updatedAt','2026-01-01T00:00:00.000Z'),'{}'
      FROM rows
    `;
      const baseline: number[] = [];
      const bounded: number[] = [];
      for (let i = 0; i < 10; i++) {
        const start = performance.now();
        const events = yield* Stream.runCollect(store.readFromSequence(0));
        const mid = performance.now();
        const rejection = yield* Effect.flip(
          Stream.runCollect(store.readReplay(0, 8 * 1024 * 1024)),
        );
        const end = performance.now();
        assert.equal(events.length, 256);
        assert.equal(rejection._tag, "ReplayBudgetExceeded");
        if (i > 0) {
          baseline.push(mid - start);
          bounded.push(end - mid);
        }
      }
      const median = (runs: number[]) => runs.sort((a, b) => a - b)[4]?.toFixed(3);
      yield* Effect.log({ baselineMs: median(baseline), boundedMs: median(bounded) });
    }).pipe(
      Effect.provide(OrchestrationEventStoreLive.pipe(Layer.provideMerge(SqlitePersistenceMemory))),
    ),
  );
} else {
  it.skip("set M3_BENCH_REPLAY=1 to run", () => {});
}
