import { EventId, ThreadId, type OrchestrationEvent } from "@t3tools/contracts";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { compactUpdates, createThreadEventHub } from "./liveDelivery.ts";

const now = "2026-04-05T00:00:00.000Z";
const threadId = ThreadId.make("t");
function update(
  sequence: number,
  toolCallId?: string,
  kind = "tool.updated",
  id = threadId,
): OrchestrationEvent {
  const eventId = EventId.make("e-" + sequence);
  return {
    sequence,
    eventId,
    aggregateKind: "thread",
    aggregateId: id,
    occurredAt: now,
    commandId: null,
    causationEventId: null,
    correlationId: null,
    metadata: {},
    type: "thread.activity-appended",
    payload: {
      threadId: id,
      activity: {
        id: eventId,
        tone: "tool",
        kind,
        summary: "Read",
        turnId: null,
        createdAt: now,
        payload: { data: { toolCallId } },
      },
    },
  };
}

it("preserves order, anonymous updates and barriers", () => {
  const events = [
    update(1, "a"),
    update(2, "b"),
    update(3, "a"),
    update(4),
    update(5, "a"),
    update(6, "a", "tool.completed"),
    update(7, "a"),
  ];
  assert.deepEqual(
    compactUpdates(events, false).map((e) => e.sequence),
    [2, 3, 4, 5, 6, 7],
  );
  assert.deepEqual(
    compactUpdates(events, true).map((e) => e.sequence),
    [7],
  );
});

it.effect("routes to matching subscribers and ends a stalled stream at capacity", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const hub = createThreadEventHub();
      const stalled = yield* hub.subscribe(threadId);
      const other = ThreadId.make("other");
      const independent = yield* hub.subscribe(other);
      for (let i = 1; i <= 2050; i++) hub.publish(update(i));
      hub.publish(update(2051, "b", "tool.updated", other));
      assert.deepEqual(
        (yield* independent.pipe(Stream.take(1), Stream.runCollect)).map((e) => e.sequence),
        [2051],
      );
      const result = yield* stalled.pipe(Stream.runCollect);
      assert.equal(result.length, 2048);
      assert.equal(result.at(-1)?.sequence, 2048);
    }),
  ),
);
