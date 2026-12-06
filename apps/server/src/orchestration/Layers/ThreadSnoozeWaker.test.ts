import {
  CommandId,
  DEFAULT_PROVIDER_INTERACTION_MODE,
  EventId,
  MessageId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  type OrchestrationCommand,
  type OrchestrationEvent,
  type OrchestrationReadModel,
} from "@t3tools/contracts";
import { INDEFINITE_SNOOZE_UNTIL } from "@t3tools/shared/threadDisposition";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { it as effectIt } from "@effect/vitest";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as DateTime from "effect/DateTime";
import * as Ref from "effect/Ref";
import * as TestClock from "effect/testing/TestClock";
import { describe, expect } from "vite-plus/test";

import { ServerConfig } from "../../config.ts";
import { OrchestrationCommandInvariantError } from "../Errors.ts";
import { OrchestrationCommandReceiptRepositoryLive } from "../../persistence/Layers/OrchestrationCommandReceipts.ts";
import { OrchestrationEventStoreLive } from "../../persistence/Layers/OrchestrationEventStore.ts";
import { makeSqlitePersistenceLive } from "../../persistence/Layers/Sqlite.ts";
import { RepositoryIdentityResolverLive } from "../../project/Layers/RepositoryIdentityResolver.ts";
import { OrchestrationEngineService } from "../Services/OrchestrationEngine.ts";
import { ProjectionSnapshotQuery } from "../Services/ProjectionSnapshotQuery.ts";
import { OrchestrationEngineLive } from "./OrchestrationEngine.ts";
import { OrchestrationProjectionPipelineLive } from "./ProjectionPipeline.ts";
import { OrchestrationProjectionSnapshotQueryLive } from "./ProjectionSnapshotQuery.ts";
import { makeThreadSnoozeWaker, ThreadSnoozeWakerLive } from "./ThreadSnoozeWaker.ts";

const THREAD_ID = ThreadId.make("thread-1");
const T0 = Date.parse("2026-10-22T10:00:00.000Z");
const HOUR_MS = 60 * 60_000;
const iso = (ms: number) => DateTime.formatIso(DateTime.makeUnsafe(ms));

let sequence = 0;
const snoozedEvent = (snoozedUntil: string, threadId = THREAD_ID): OrchestrationEvent => {
  sequence += 1;
  return {
    sequence,
    eventId: EventId.make(`event-${sequence}`),
    aggregateKind: "thread",
    aggregateId: threadId,
    occurredAt: iso(T0),
    commandId: CommandId.make(`command-${sequence}`),
    causationEventId: null,
    correlationId: null,
    metadata: {},
    type: "thread.snoozed",
    payload: { threadId, snoozedUntil, snoozedAt: iso(T0), updatedAt: iso(T0) },
  } as OrchestrationEvent;
};

const unsnoozedEvent = (threadId = THREAD_ID): OrchestrationEvent => {
  sequence += 1;
  return {
    sequence,
    eventId: EventId.make(`event-${sequence}`),
    aggregateKind: "thread",
    aggregateId: threadId,
    occurredAt: iso(T0),
    commandId: CommandId.make(`command-${sequence}`),
    causationEventId: null,
    correlationId: null,
    metadata: {},
    type: "thread.unsnoozed",
    payload: { threadId, reason: "user", wokeAt: iso(T0), updatedAt: iso(T0) },
  } as OrchestrationEvent;
};

const withWaker = (input: {
  readonly snoozedThreads?: ReadonlyArray<{ id: ThreadId; snoozedUntil: string }>;
  readonly failDispatch?: boolean;
}) =>
  Effect.gen(function* () {
    const dispatched = yield* Ref.make<Array<OrchestrationCommand>>([]);
    const waker = yield* makeThreadSnoozeWaker.pipe(
      Effect.provide(
        Layer.mergeAll(
          NodeServices.layer,
          Layer.succeed(ProjectionSnapshotQuery, {
            getCommandReadModel: () =>
              Effect.succeed({
                threads: (input.snoozedThreads ?? []).map((thread) => ({
                  ...thread,
                  deletedAt: null,
                })),
              } as unknown as OrchestrationReadModel),
          } as unknown as ProjectionSnapshotQuery["Service"]),
          Layer.succeed(OrchestrationEngineService, {
            dispatch: (command: OrchestrationCommand) =>
              input.failDispatch
                ? Effect.fail(
                    new OrchestrationCommandInvariantError({
                      commandType: command.type,
                      detail: "stale",
                    }),
                  )
                : Ref.update(dispatched, (commands) => [...commands, command]).pipe(
                    Effect.as({ sequence: 1 }),
                  ),
          } as unknown as OrchestrationEngineService["Service"]),
        ),
      ),
    );
    return { ...waker, dispatched: Ref.get(dispatched) };
  });

describe("ThreadSnoozeWaker scheduling", () => {
  effectIt.effect("wakes a snoozed thread when its time comes, not before", () =>
    Effect.scoped(
      Effect.gen(function* () {
        yield* TestClock.setTime(T0);
        const waker = yield* withWaker({});
        yield* waker.handleEvent(snoozedEvent(iso(T0 + 3 * HOUR_MS)));
        expect(yield* waker.isScheduled(THREAD_ID)).toBe(true);

        yield* TestClock.adjust(Duration.minutes(179));
        expect(yield* waker.dispatched).toEqual([]);

        yield* TestClock.adjust(Duration.minutes(1));
        const commands = yield* waker.dispatched;
        expect(commands).toHaveLength(1);
        expect(commands[0]).toMatchObject({
          type: "thread.snooze.expire",
          threadId: THREAD_ID,
          snoozedUntil: iso(T0 + 3 * HOUR_MS),
        });
        expect(commands[0]!.commandId.startsWith("snooze-wake:thread-1:")).toBe(true);
      }),
    ),
  );

  effectIt.effect("waking by hand cancels the timer", () =>
    Effect.scoped(
      Effect.gen(function* () {
        yield* TestClock.setTime(T0);
        const waker = yield* withWaker({});
        yield* waker.handleEvent(snoozedEvent(iso(T0 + HOUR_MS)));
        yield* waker.handleEvent(unsnoozedEvent());
        expect(yield* waker.isScheduled(THREAD_ID)).toBe(false);
        yield* TestClock.adjust(Duration.hours(2));
        expect(yield* waker.dispatched).toEqual([]);
      }),
    ),
  );

  effectIt.effect("re-snoozing replaces the waiting timer", () =>
    Effect.scoped(
      Effect.gen(function* () {
        yield* TestClock.setTime(T0);
        const waker = yield* withWaker({});
        yield* waker.handleEvent(snoozedEvent(iso(T0 + HOUR_MS)));
        yield* waker.handleEvent(snoozedEvent(iso(T0 + 2 * HOUR_MS)));
        yield* TestClock.adjust(Duration.hours(1));
        expect(yield* waker.dispatched).toEqual([]);
        yield* TestClock.adjust(Duration.hours(1));
        const commands = yield* waker.dispatched;
        expect(
          commands.map((command) => (command as { snoozedUntil: string }).snoozedUntil),
        ).toEqual([iso(T0 + 2 * HOUR_MS)]);
      }),
    ),
  );

  effectIt.effect("an indefinite snooze never arms a timer", () =>
    Effect.scoped(
      Effect.gen(function* () {
        yield* TestClock.setTime(T0);
        const waker = yield* withWaker({});
        yield* waker.handleEvent(snoozedEvent(INDEFINITE_SNOOZE_UNTIL));
        expect(yield* waker.isScheduled(THREAD_ID)).toBe(false);
      }),
    ),
  );

  effectIt.effect("boot re-arms pending snoozes and fires the overdue ones at once", () =>
    Effect.scoped(
      Effect.gen(function* () {
        yield* TestClock.setTime(T0);
        const overdue = ThreadId.make("thread-overdue");
        const pending = ThreadId.make("thread-pending");
        const waker = yield* withWaker({
          snoozedThreads: [
            { id: overdue, snoozedUntil: iso(T0 - HOUR_MS) },
            { id: pending, snoozedUntil: iso(T0 + HOUR_MS) },
          ],
        });
        yield* waker.armFromProjection;
        const wokenThreadIds = Effect.map(waker.dispatched, (commands) =>
          commands.map((command) => (command as { threadId: ThreadId }).threadId),
        );
        yield* TestClock.adjust(Duration.millis(1));
        expect(yield* wokenThreadIds).toEqual([overdue]);

        yield* TestClock.adjust(Duration.hours(1));
        expect(yield* wokenThreadIds).toEqual([overdue, pending]);
      }),
    ),
  );

  effectIt.effect("a stale wake rejected by the decider is dropped, not retried", () =>
    Effect.scoped(
      Effect.gen(function* () {
        yield* TestClock.setTime(T0);
        const waker = yield* withWaker({ failDispatch: true });
        yield* waker.handleEvent(snoozedEvent(iso(T0 + HOUR_MS)));
        yield* TestClock.adjust(Duration.hours(1));
        expect(yield* waker.isScheduled(THREAD_ID)).toBe(false);
      }),
    ),
  );
});

/**
 * Two "server lifetimes" over one database file: the first snoozes and shuts
 * down, the second only boots. Real clock, so the waits are a few seconds.
 */
describe("ThreadSnoozeWaker across a restart", () => {
  const PROJECT_ID = ProjectId.make("project-restart");
  const MODEL = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5-codex" };

  const serverLayer = (dbPath: string, withWaker: boolean) => {
    const orchestration = Layer.mergeAll(
      OrchestrationEngineLive.pipe(
        Layer.provide(OrchestrationProjectionSnapshotQueryLive),
        Layer.provide(OrchestrationProjectionPipelineLive),
      ),
      OrchestrationProjectionSnapshotQueryLive,
    ).pipe(
      Layer.provide(OrchestrationEventStoreLive),
      Layer.provide(OrchestrationCommandReceiptRepositoryLive),
      Layer.provide(RepositoryIdentityResolverLive),
      Layer.provide(makeSqlitePersistenceLive(dbPath)),
    );
    return withWaker
      ? Layer.merge(orchestration, ThreadSnoozeWakerLive.pipe(Layer.provide(orchestration)))
      : orchestration;
  };

  const testLayer = (prefix: string) =>
    Layer.mergeAll(ServerConfig.layerTest(process.cwd(), { prefix })).pipe(
      Layer.provideMerge(NodeServices.layer),
    );

  const nowIso = (offsetMs = 0) =>
    Effect.map(DateTime.now, (now) => iso(DateTime.toEpochMillis(now) + offsetMs));

  const shellOf = (threadId: ThreadId) =>
    Effect.gen(function* () {
      const query = yield* ProjectionSnapshotQuery;
      const snapshot = yield* query.getShellSnapshot();
      return snapshot.threads.find((thread) => thread.id === threadId) ?? null;
    });

  /** Poll until the thread is awake, or give up after `timeout`. */
  const awaitAwake = (threadId: ThreadId, timeout: Duration.Input) =>
    Effect.gen(function* () {
      while (true) {
        const shell = yield* shellOf(threadId);
        if (shell !== null && shell.snoozedUntil == null) return shell;
        yield* Effect.sleep(Duration.millis(50));
      }
    }).pipe(Effect.timeout(timeout));

  const createThreads = (threadIds: ReadonlyArray<ThreadId>) =>
    Effect.gen(function* () {
      const engine = yield* OrchestrationEngineService;
      const createdAt = yield* nowIso();
      yield* engine.dispatch({
        type: "project.create",
        commandId: CommandId.make("cmd-project"),
        projectId: PROJECT_ID,
        title: "Snooze",
        workspaceRoot: "/tmp/snooze",
        defaultModelSelection: null,
        createdAt,
      });
      for (const threadId of threadIds) {
        yield* engine.dispatch({
          type: "thread.create",
          commandId: CommandId.make(`cmd-create-${threadId}`),
          threadId,
          projectId: PROJECT_ID,
          title: threadId,
          modelSelection: MODEL,
          interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
          runtimeMode: "approval-required",
          branch: null,
          worktreePath: null,
          createdAt,
        });
      }
    });

  const snooze = (threadId: ThreadId, snoozedUntil: string) =>
    Effect.gen(function* () {
      const engine = yield* OrchestrationEngineService;
      yield* engine.dispatch({
        type: "thread.snooze",
        commandId: CommandId.make(`cmd-snooze-${threadId}`),
        threadId,
        snoozedUntil,
      });
    });

  effectIt.live(
    "re-arms snoozes after a restart: an overdue one wakes at boot, a pending one on time",
    () =>
      Effect.gen(function* () {
        const { dbPath } = yield* ServerConfig;
        const overdueThread = ThreadId.make("thread-overdue");
        const pendingThread = ThreadId.make("thread-pending");
        const pendingWakeAt = yield* nowIso(6_000);

        // First lifetime, with no waker at all: nothing can wake in memory.
        yield* Effect.gen(function* () {
          yield* createThreads([overdueThread, pendingThread]);
          yield* snooze(overdueThread, yield* nowIso(300));
          yield* snooze(pendingThread, pendingWakeAt);
          expect((yield* shellOf(overdueThread))?.snoozedUntil).toBeTruthy();
        }).pipe(Effect.provide(serverLayer(dbPath, false)));

        // The first wake time passes while the server is down.
        yield* Effect.sleep(Duration.millis(500));

        yield* Effect.gen(function* () {
          const overdue = yield* awaitAwake(overdueThread, Duration.seconds(3));
          expect(overdue.snoozeWokeAt).toBeTruthy();
          const pending = yield* awaitAwake(pendingThread, Duration.seconds(12));
          // Woken by the re-armed timer, not by the boot sweep.
          expect(Date.parse(pending.snoozeWokeAt!)).toBeGreaterThanOrEqual(
            Date.parse(pendingWakeAt),
          );
        }).pipe(Effect.provide(serverLayer(dbPath, true)));
      }).pipe(Effect.provide(testLayer("t3-snooze-restart-"))),
    30_000,
  );

  effectIt.live("an agent message wakes a snoozed thread early through the real engine", () =>
    Effect.gen(function* () {
      const { dbPath } = yield* ServerConfig;
      yield* Effect.gen(function* () {
        yield* createThreads([THREAD_ID]);
        yield* snooze(THREAD_ID, yield* nowIso(24 * HOUR_MS));
        expect((yield* shellOf(THREAD_ID))?.snoozedUntil).toBeTruthy();

        const engine = yield* OrchestrationEngineService;
        const messageAt = yield* nowIso();
        yield* engine.dispatch({
          type: "thread.message.assistant.delta",
          commandId: CommandId.make("cmd-delta"),
          threadId: THREAD_ID,
          messageId: MessageId.make("msg-1"),
          delta: "Done. The tests pass.",
          createdAt: messageAt,
        });
        yield* engine.dispatch({
          type: "thread.message.assistant.complete",
          commandId: CommandId.make("cmd-complete"),
          threadId: THREAD_ID,
          messageId: MessageId.make("msg-1"),
          createdAt: messageAt,
        });
        const shell = yield* shellOf(THREAD_ID);
        expect(shell?.snoozedUntil).toBeNull();
        expect(shell?.snoozeWokeAt).toBe(messageAt);
      }).pipe(Effect.provide(serverLayer(dbPath, true)));
    }).pipe(Effect.provide(testLayer("t3-snooze-early-"))),
  );
});
