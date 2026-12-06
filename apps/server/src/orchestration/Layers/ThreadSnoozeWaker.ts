/**
 * ThreadSnoozeWaker - wake snoozed conversations when their time comes.
 *
 * A snooze is a promise to put the conversation back in front of the user at a
 * set time, so it has to be kept by the server: clients may all be closed when
 * the moment arrives, and the woken thread has to be at the top of the list
 * the next time any of them opens. When a wake time passes this dispatches
 * `thread.snooze.expire`; the decider turns that into `thread.unsnoozed`,
 * which stamps `snoozeWokeAt` and lifts the thread to the top.
 *
 * Timers live in memory, but the wake times live in the projection: on boot
 * every pending snooze is re-armed, and one whose time passed while the server
 * was down fires at once.
 *
 * Early wakes (the agent speaking or needing the user) are not handled here.
 * The decider emits those atomically with the activity that caused them.
 *
 * @module ThreadSnoozeWaker
 */
import { CommandId, type OrchestrationEvent, type ThreadId } from "@t3tools/contracts";
import { isIndefiniteSnooze } from "@t3tools/shared/threadDisposition";
import * as Cause from "effect/Cause";
import * as Crypto from "effect/Crypto";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FiberMap from "effect/FiberMap";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";

import type { OrchestrationDispatchError } from "../Errors.ts";
import { OrchestrationEngineService } from "../Services/OrchestrationEngine.ts";
import { ProjectionSnapshotQuery } from "../Services/ProjectionSnapshotQuery.ts";

/** Command id prefix of the wakes this sends; the event log shows who woke it. */
export const SNOOZE_WAKE_COMMAND_PREFIX = "snooze-wake:";

/**
 * Longest single sleep. Waking up to re-read the wall clock keeps a wake on
 * time across a laptop sleeping through it or the system clock being changed,
 * where one long timer would fire late or not at all.
 */
const MAX_SLEEP_MS = 60_000;

/** Retry budget for a wake that failed for a reason other than being stale. */
const DISPATCH_RETRY_TIMES = 10;
const DISPATCH_RETRY_SPACING = Duration.seconds(30);

/**
 * A rejection the decider gives when the snooze this timer was armed for no
 * longer exists (woken by hand, re-snoozed, deleted). Not worth retrying.
 */
const isStaleWake = (error: OrchestrationDispatchError): boolean =>
  error._tag === "OrchestrationCommandInvariantError" ||
  error._tag === "OrchestrationCommandPreviouslyRejectedError";

export const makeThreadSnoozeWaker = Effect.gen(function* () {
  const orchestrationEngine = yield* OrchestrationEngineService;
  const projectionSnapshotQuery = yield* ProjectionSnapshotQuery;
  const crypto = yield* Crypto.Crypto;
  // Keyed by thread: arming a new snooze interrupts the timer of the old one.
  const timers = yield* FiberMap.make<ThreadId>();

  const dispatchWake = (threadId: ThreadId, snoozedUntil: string) =>
    Effect.gen(function* () {
      const commandId = CommandId.make(
        `${SNOOZE_WAKE_COMMAND_PREFIX}${threadId}:${yield* crypto.randomUUIDv4}`,
      );
      yield* orchestrationEngine
        .dispatch({ type: "thread.snooze.expire", commandId, threadId, snoozedUntil })
        .pipe(
          Effect.retry({
            while: (error) => !isStaleWake(error),
            times: DISPATCH_RETRY_TIMES,
            schedule: Schedule.spaced(DISPATCH_RETRY_SPACING),
          }),
        );
      yield* Effect.logInfo("thread-snooze.woke", { threadId, snoozedUntil });
    });

  const wakeWhenDue = Effect.fn("ThreadSnoozeWaker.wakeWhenDue")(
    function* (threadId: ThreadId, snoozedUntil: string) {
      const wakeAtMs = Date.parse(snoozedUntil);
      while (true) {
        const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
        if (nowMs >= wakeAtMs) break;
        yield* Effect.sleep(Duration.millis(Math.min(wakeAtMs - nowMs, MAX_SLEEP_MS)));
      }
      yield* dispatchWake(threadId, snoozedUntil);
    },
    (effect, threadId, snoozedUntil) =>
      effect.pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.failCause(cause)
            : Effect.logDebug("thread-snooze.wake-skipped", {
                threadId,
                snoozedUntil,
                cause: Cause.pretty(cause),
              }),
        ),
      ),
  );

  const arm = (threadId: ThreadId, snoozedUntil: string): Effect.Effect<void> => {
    // An unreadable time would never come; an indefinite one is not meant to.
    if (Number.isNaN(Date.parse(snoozedUntil)) || isIndefiniteSnooze(snoozedUntil)) {
      return FiberMap.remove(timers, threadId);
    }
    return FiberMap.run(timers, threadId, wakeWhenDue(threadId, snoozedUntil)).pipe(Effect.asVoid);
  };

  const cancel = (threadId: ThreadId) => FiberMap.remove(timers, threadId);

  /** Re-arm every snooze the projection holds. Run once at boot. */
  const armFromProjection = Effect.gen(function* () {
    const readModel = yield* projectionSnapshotQuery.getCommandReadModel();
    let armed = 0;
    for (const thread of readModel.threads) {
      if (thread.deletedAt !== null || thread.snoozedUntil == null) continue;
      yield* arm(thread.id, thread.snoozedUntil);
      armed += 1;
    }
    if (armed > 0) {
      yield* Effect.logInfo("thread-snooze.rearmed", { count: armed });
    }
  }).pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning("thread-snooze.rearm-failed", { cause: Cause.pretty(cause) }),
    ),
  );

  const handleEvent = (event: OrchestrationEvent): Effect.Effect<void> => {
    switch (event.type) {
      case "thread.snoozed":
        return arm(event.payload.threadId, event.payload.snoozedUntil);
      case "thread.unsnoozed":
      case "thread.deleted":
        return cancel(event.payload.threadId);
      default:
        return Effect.void;
    }
  };

  return {
    handleEvent,
    armFromProjection,
    /** Whether a wake is waiting for this thread. For tests and diagnostics. */
    isScheduled: (threadId: ThreadId) => FiberMap.has(timers, threadId),
  };
});

/** ThreadSnoozeWakerLive - re-arm pending snoozes at boot, then follow events. */
export const ThreadSnoozeWakerLive = Layer.effectDiscard(
  Effect.gen(function* () {
    const orchestrationEngine = yield* OrchestrationEngineService;
    const waker = yield* makeThreadSnoozeWaker;
    // Subscribe before reading the projection so a snooze committed while it
    // loads is not missed; replaying one already read just re-arms it.
    const events = yield* orchestrationEngine.subscribeDomainEvents;
    yield* waker.armFromProjection;
    yield* Effect.forkScoped(Stream.runForEach(events, waker.handleEvent));
  }),
);
