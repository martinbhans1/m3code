import type { OrchestrationEvent, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import type * as Cause from "effect/Cause";
import * as Predicate from "effect/Predicate";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";

// The durable log and global reactors still see every event. A socket only
// needs the conversations it opened. Register before fetching its snapshot.
export function createThreadEventHub() {
  const subscriptions = new Map<string, Set<Queue.Queue<OrchestrationEvent, Cause.Done>>>();
  const subscribe = (threadId: ThreadId) =>
    Effect.acquireRelease(
      Effect.gen(function* () {
        const queue = yield* Queue.bounded<OrchestrationEvent, Cause.Done>(2048);
        const group =
          subscriptions.get(threadId) ?? new Set<Queue.Queue<OrchestrationEvent, Cause.Done>>();
        group.add(queue);
        subscriptions.set(threadId, group);
        return queue;
      }),
      (queue) =>
        Effect.suspend(() => {
          const group = subscriptions.get(threadId);
          group?.delete(queue);
          if (!group?.size) subscriptions.delete(threadId);
          return Queue.shutdown(queue);
        }),
    ).pipe(Effect.map((queue) => Stream.fromQueue(queue)));

  function publish(event: OrchestrationEvent) {
    if (event.aggregateKind !== "thread") return;
    const group = subscriptions.get(event.aggregateId);
    if (group)
      for (const queue of group) {
        // An ended subscription automatically reconnects with a fresh snapshot.
        // Never silently drop a text fragment and continue on a stale thread.
        if (!Queue.offerUnsafe(queue, event)) {
          group.delete(queue);
          Queue.endUnsafe(queue);
        }
      }
  }
  return { subscribe, publish };
}

function updateKey(event: OrchestrationEvent, shell: boolean): string | undefined {
  if (shell) {
    // These all trigger a fresh read of the same sidebar row. Keep structural
    // changes (especially removals) and session transitions as barriers.
    return event.type === "thread.message-sent" || event.type === "thread.activity-appended"
      ? event.aggregateId
      : undefined;
  }
  if (event.type !== "thread.activity-appended" || event.payload.activity.kind !== "tool.updated")
    return;
  const { payload, turnId } = event.payload.activity;
  if (!Predicate.isObject(payload)) return;
  const id =
    payload.toolCallId ?? (Predicate.isObject(payload.data) ? payload.data.toolCallId : null);
  if (typeof id !== "string" || !id.trim()) return;
  return `${turnId ?? ""}\0${id}`;
}

// Walk backward so the *last* occurrence of each key stays in sequence order.
// Text deltas, anonymous tools, approvals and completions always survive.
export function compactUpdates(events: readonly OrchestrationEvent[], shell: boolean) {
  if (events.length < 2) return events;
  const seen = new Set<string>();
  const keep: OrchestrationEvent[] = [];
  for (let i = events.length - 1; i >= 0; i--) {
    const event = events[i]!;
    const key = updateKey(event, shell);
    if (key === undefined) seen.clear();
    else if (seen.has(key)) continue;
    else seen.add(key);
    keep.push(event);
  }
  return keep.length === events.length ? events : keep.toReversed();
}

// Queue and PubSub pulls drain the items already available. Deliver the first
// update immediately, then allow one short window for the next batch. There
// is no periodic timer, additional producer fiber or second backlog.
export function batchLiveUpdates(source: Stream.Stream<OrchestrationEvent>, shell: boolean) {
  return Stream.transformPull(source, (pull) =>
    Effect.sync(() => {
      let pause = false;
      return Effect.suspend(() =>
        pause ? Effect.sleep("40 millis").pipe(Effect.andThen(pull)) : pull,
      ).pipe(
        Effect.map((events) => {
          pause = updateKey(events[events.length - 1]!, shell) !== undefined;
          // The last event is always retained.
          return compactUpdates(events, shell) as typeof events;
        }),
      );
    }),
  );
}
