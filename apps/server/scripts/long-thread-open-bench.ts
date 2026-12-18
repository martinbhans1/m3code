/**
 * node apps/server/scripts/long-thread-open-bench.ts
 * Isolated in-memory database. Exercise event storage and projection, then open
 * the same recent timeline requested by mobile and web. SQL traffic measured
 * separately from the seven timed reads, with two untimed warmups. Add
 * --legacy to measure opening older self-contained activity rows.
 */
import { strict as assert } from "node:assert";
import { StatementSync } from "node:sqlite";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { EventId, ThreadId, TurnId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import { ServerConfig } from "../src/config.ts";
import { OrchestrationProjectionPipelineLive } from "../src/orchestration/Layers/ProjectionPipeline.ts";
import { OrchestrationProjectionSnapshotQueryLive } from "../src/orchestration/Layers/ProjectionSnapshotQuery.ts";
import { OrchestrationProjectionPipeline } from "../src/orchestration/Services/ProjectionPipeline.ts";
import { ProjectionSnapshotQuery } from "../src/orchestration/Services/ProjectionSnapshotQuery.ts";
import { OrchestrationEventStoreLive } from "../src/persistence/Layers/OrchestrationEventStore.ts";
import { OrchestrationEventStore } from "../src/persistence/Services/OrchestrationEventStore.ts";
import { SqlitePersistenceMemory } from "../src/persistence/Layers/Sqlite.ts";
import { RepositoryIdentityResolverLive } from "../src/project/Layers/RepositoryIdentityResolver.ts";

const runtime = Layer.merge(
  OrchestrationProjectionPipelineLive,
  OrchestrationProjectionSnapshotQueryLive,
).pipe(
  Layer.provideMerge(OrchestrationEventStoreLive),
  Layer.provide(RepositoryIdentityResolverLive),
  Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "m3-long-bench-" })),
  Layer.provideMerge(SqlitePersistenceMemory),
  Layer.provide(NodeServices.layer),
);
const encode = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const benchmark = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const pipeline = yield* OrchestrationProjectionPipeline;
  const store = yield* OrchestrationEventStore;
  const query = yield* ProjectionSnapshotQuery;
  const threadId = ThreadId.make("long");
  const size = sql<{
    bytes: number;
  }>`SELECT page_size * page_count AS bytes FROM pragma_page_size, pragma_page_count`;
  const before = (yield* size)[0]!.bytes;
  yield* sql`INSERT INTO projection_threads(thread_id,project_id,title,model_selection_json,runtime_mode,interaction_mode,pending_approval_count,pending_user_input_count,has_actionable_proposed_plan,created_at,updated_at)
 VALUES(${threadId},'p','Long','{"instanceId":"codex","model":"test"}','approval-required','default',0,0,0,'2026-01-01T00:00:00Z','2026-01-01T00:00:00Z')`;
  const turns = 60,
    steps = 20;
  const output = "source line ".repeat(625);
  const writeStart = performance.now();
  for (let t = 0; t < turns; t++) {
    const turnId = TurnId.make("turn-" + t);
    const createdAt = `2026-01-01T00:${String(t).padStart(2, "0")}:00.000Z`;
    for (let i = 0; i < steps; i++)
      for (const kind of ["tool.started", "tool.completed"]) {
        const id = EventId.make(turnId + "-" + i + "-" + kind);
        const event = yield* store.append({
          type: "thread.activity-appended",
          eventId: id,
          aggregateKind: "thread",
          aggregateId: threadId,
          occurredAt: createdAt,
          commandId: null,
          causationEventId: null,
          correlationId: null,
          metadata: {},
          payload: {
            threadId,
            activity: {
              id,
              kind,
              turnId,
              tone: "tool",
              summary: "Run command",
              createdAt,
              payload: {
                itemType: "command_execution",
                detail: "Examining source. ".repeat(40),
                data: { command: "git diff", ...(kind === "tool.completed" ? { output } : {}) },
              },
            },
          },
        });
        yield* pipeline.projectEvent(event);
      }
  }
  const seedMs = Math.round(performance.now() - writeStart);
  const growth = (yield* size)[0]!.bytes - before;
  const legacy = process.argv.includes("--legacy");
  if (legacy) {
    yield* sql`UPDATE projection_thread_activities
      SET payload_json = (SELECT source.payload_json -> '$.activity.payload'
        FROM orchestration_events source
        WHERE source.sequence = projection_thread_activities.payload_event_sequence),
        payload_event_sequence = NULL
      WHERE payload_event_sequence IS NOT NULL`;
  }
  const messages = process.argv.includes("--messages") ? 10000 : 0;
  if (messages) {
    yield* sql`WITH RECURSIVE series(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM series WHERE n<10000)
    INSERT INTO projection_thread_messages(message_id,thread_id,turn_id,role,text,is_streaming,created_at,updated_at)
    SELECT 'm-'||n,${threadId},NULL,'user',printf('%0256d',n),0,'2026-01-01T00:00:00.000Z','2026-01-01T00:00:00.000Z' FROM series`;
  }
  const open = query.getThreadStreamSnapshot(threadId, "recent-timeline");
  const timings = [];
  for (let i = 0; i < 9; i++) {
    const start = performance.now();
    const snapshot = yield* open;
    if (i > 1) timings.push(Number((performance.now() - start).toFixed(2)));
    assert(Option.isSome(snapshot.thread));
  }
  let payloadBytes = 0;
  const { all } = StatementSync.prototype;
  StatementSync.prototype.all = function (...args) {
    const rows = Reflect.apply(all, this, args);
    for (const row of rows)
      if (typeof row.payload === "string") payloadBytes += Buffer.byteLength(row.payload);
    return rows;
  };
  const snapshot = yield* open.pipe(
    Effect.ensuring(
      Effect.sync(() => {
        StatementSync.prototype.all = all;
      }),
    ),
  );
  const thread = Option.getOrThrow(snapshot.thread);
  assert.equal(thread.messages.length, messages);
  const original = Option.getOrThrow(
    yield* query.getThreadDetailById(threadId, { activities: "all" }),
  );
  assert.equal(original.activities.length, turns * steps * 2);
  const completed = original.activities.filter((row) => row.kind === "tool.completed");
  assert.equal(completed.length, turns * steps);
  for (const activity of completed) {
    assert.equal((activity.payload as { data: { output: string } }).data.output, output);
  }
  const older = yield* query.getTurnTimelineActivities(threadId, TurnId.make("turn-0"));
  assert.equal(older.length, steps);
  return {
    messages,
    turns,
    steps,
    seedMs,
    legacy,
    databaseGrowthBytes: legacy ? undefined : growth,
    activityJsonBytesRead: payloadBytes,
    snapshotJsonBytes: Buffer.byteLength(encode(thread)),
    timings,
    medianMs: timings.toSorted((a, b) => a - b)[3],
  };
});
await Effect.runPromise(
  benchmark.pipe(
    Effect.tap((result) => Effect.logInfo("Long thread", result)),
    Effect.provide(runtime),
  ),
);
