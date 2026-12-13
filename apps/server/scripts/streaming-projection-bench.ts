/**
 * node apps/server/scripts/streaming-projection-bench.ts
 *
 * Run the same script on both revisions. Uses the real projectors and migrated
 * in-memory SQLite, excluding startup, provider, network and event-log costs.
 * The first sample counts message SQL operations without timing them. Two
 * uninstrumented warmups precede seven measured samples, one fresh message each.
 */
import { strict as assert } from "node:assert";
import { StatementSync } from "node:sqlite";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  EventId,
  MessageId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  TurnId,
  type OrchestrationEvent,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import { ServerConfig } from "../src/config.ts";
import { OrchestrationProjectionPipelineLive } from "../src/orchestration/Layers/ProjectionPipeline.ts";
import { OrchestrationProjectionPipeline } from "../src/orchestration/Services/ProjectionPipeline.ts";
import { OrchestrationEventStoreLive } from "../src/persistence/Layers/OrchestrationEventStore.ts";
import { SqlitePersistenceMemory } from "../src/persistence/Layers/Sqlite.ts";

const chunks = 1024;
const chunk = "reviewing code. ".repeat(8);
const threadId = ThreadId.make("bench-thread");
const now = "2026-01-01T00:00:00.000Z";
const base = (sequence: number) => ({
  sequence,
  eventId: EventId.make("e-" + sequence),
  aggregateId: threadId,
  aggregateKind: "thread" as const,
  occurredAt: now,
  metadata: {},
  commandId: null,
  causationEventId: null,
  correlationId: null,
});

// Observe only this standalone process's untimed sample at the native boundary.
// Do not count SQLite's internal page reads/writes or the final verification.
function observeMessages() {
  const counts = {
    selects: 0,
    textBytesRead: 0,
    writes: 0,
    textBytesBound: 0,
    threadWrites: 0,
    turnWrites: 0,
  };
  const { all, run } = StatementSync.prototype;
  StatementSync.prototype.all = function (...args) {
    const rows = Reflect.apply(all, this, args);
    if (/FROM projection_thread_messages\s/i.test(this.sourceSQL)) {
      counts.selects++;
      for (const row of rows)
        if (typeof row.text === "string") counts.textBytesRead += Buffer.byteLength(row.text);
    }
    return rows;
  };
  StatementSync.prototype.run = function (...args) {
    if (/(?:INSERT INTO|UPDATE) projection_threads\s/i.test(this.sourceSQL)) counts.threadWrites++;
    if (/(?:INSERT INTO|UPDATE) projection_turns\s/i.test(this.sourceSQL)) counts.turnWrites++;
    if (/INSERT INTO projection_thread_messages\s/i.test(this.sourceSQL)) {
      counts.writes++;
      // Message text is the fifth bound value in the message upsert.
      assert.equal(typeof args[4], "string");
      counts.textBytesBound += Buffer.byteLength(String(args[4]));
    }
    return Reflect.apply(run, this, args);
  };
  return {
    counts,
    restore: () => {
      StatementSync.prototype.all = all;
      StatementSync.prototype.run = run;
    },
  };
}

const runtime = OrchestrationProjectionPipelineLive.pipe(
  Layer.provideMerge(OrchestrationEventStoreLive),
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "m3-stream-bench-" })),
  Layer.provideMerge(SqlitePersistenceMemory),
  Layer.provideMerge(NodeServices.layer),
);

const benchmark = Effect.gen(function* () {
  const pipeline = yield* OrchestrationProjectionPipeline;
  const sql = yield* SqlClient.SqlClient;
  yield* pipeline.projectEvent({
    ...base(1),
    type: "thread.created",
    payload: {
      threadId,
      projectId: ProjectId.make("bench-project"),
      title: "Test",
      branch: null,
      worktreePath: null,
      modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "test" },
      runtimeMode: "approval-required",
      interactionMode: "default",
      createdAt: now,
      updatedAt: now,
    },
  });
  const timings = [];
  let operations;
  for (let sample = 0; sample < 10; sample++) {
    const messageId = MessageId.make("message-" + sample);
    const turnId = TurnId.make("turn-" + sample);
    const events = Array.from(
      { length: chunks + 1 },
      (_, i): OrchestrationEvent => ({
        ...base(2 + sample * (chunks + 1) + i),
        type: "thread.message-sent",
        payload: {
          threadId,
          messageId,
          role: "assistant",
          turnId,
          replyToMessageId: null,
          streaming: i < chunks,
          text: i < chunks ? chunk : "",
          createdAt: now,
          updatedAt: now,
        },
      }),
    );
    const observer = sample === 0 ? observeMessages() : null;
    const start = performance.now();
    try {
      for (const event of events) yield* pipeline.projectEvent(event);
      if (sample >= 3) timings.push(Math.round((performance.now() - start) * 10) / 10);
    } finally {
      observer?.restore();
    }
    if (observer) operations = observer.counts;
    const [row] = yield* sql<{
      text: string;
      is_streaming: number;
    }>`SELECT text,is_streaming FROM projection_thread_messages WHERE message_id = ${messageId}`;
    assert.equal(row?.text, chunk.repeat(chunks));
    assert.equal(row?.is_streaming, 0);
  }
  return {
    node: process.version,
    chunks,
    chunkBytes: Buffer.byteLength(chunk),
    operations,
    timings,
    medianMs: timings.toSorted((a, b) => a - b)[3],
  };
});
await Effect.runPromise(
  benchmark.pipe(
    Effect.tap((result) => Effect.logInfo("Streaming projection", result)),
    Effect.provide(runtime),
  ),
);
