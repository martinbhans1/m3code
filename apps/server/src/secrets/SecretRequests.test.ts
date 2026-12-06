import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  type OrchestrationCommand,
  type OrchestrationThreadActivity,
  type OrchestrationThreadShell,
  SECRET_REQUEST_REQUESTED_ACTIVITY_KIND,
  SECRET_REQUEST_RESOLVED_ACTIVITY_KIND,
  ThreadId,
  TurnId,
} from "@t3tools/contracts";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";

import { ServerConfig } from "../config.ts";
import { OrchestrationEngineService } from "../orchestration/Services/OrchestrationEngine.ts";
import { ProjectionSnapshotQuery } from "../orchestration/Services/ProjectionSnapshotQuery.ts";
import {
  isSecretRequestTurnCurrent,
  layer as SecretRequestsLayer,
  SecretRequests,
} from "./SecretRequests.ts";

const toJson = Schema.encodeSync(Schema.UnknownFromJsonString);
const threadId = ThreadId.make("thread-secret-test");
const SECRET = "hunter2-very-private-value";

/**
 * A stand-in for the event log and its projections: every command the service
 * dispatches is kept whole, and appended activities are what the thread's
 * activity query returns. Anything persisted downstream is derived from these
 * commands, so a value absent here is absent from events and projections.
 */
const makeHarness = () => {
  const dispatched: OrchestrationCommand[] = [];
  const logLines: string[] = [];
  const state = {
    latestTurn: {
      turnId: TurnId.make("turn-1"),
      state: "running",
      requestedAt: "2026-12-01T10:00:00.000Z",
      startedAt: "2026-12-01T10:00:00.000Z",
      completedAt: null,
      assistantMessageId: null,
    } as OrchestrationThreadShell["latestTurn"],
  };
  const activities = (): OrchestrationThreadActivity[] =>
    dispatched.flatMap((command) =>
      command.type === "thread.activity.append" ? [command.activity] : [],
    );

  const services = Layer.mergeAll(
    Layer.succeed(
      ProjectionSnapshotQuery,
      ProjectionSnapshotQuery.of({
        getThreadShellById: (requested: ThreadId) =>
          Effect.sync(() =>
            requested === threadId
              ? Option.some({
                  id: threadId,
                  latestTurn: state.latestTurn,
                  archivedAt: null,
                } as unknown as OrchestrationThreadShell)
              : Option.none(),
          ),
        listThreadActivitiesByKinds: (requested: ThreadId, kinds: ReadonlyArray<string>) =>
          Effect.sync(() =>
            requested === threadId
              ? activities().filter((activity) => kinds.includes(activity.kind))
              : [],
          ),
      } as unknown as ProjectionSnapshotQuery["Service"]),
    ),
    Layer.succeed(
      OrchestrationEngineService,
      OrchestrationEngineService.of({
        dispatch: (command: OrchestrationCommand) =>
          Effect.sync(() => {
            dispatched.push(command);
            return { sequence: dispatched.length };
          }),
      } as unknown as OrchestrationEngineService["Service"]),
    ),
  );

  const logger = Logger.make(({ message }) => {
    logLines.push(toJson(message));
  });

  const layer = SecretRequestsLayer.pipe(
    Layer.provideMerge(services),
    Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "t3-secret-requests-" })),
    Layer.provideMerge(NodeServices.layer),
    Layer.provideMerge(Logger.layer([logger], { mergeWithExisting: false })),
  );

  const requested = () =>
    activities().filter((activity) => activity.kind === SECRET_REQUEST_REQUESTED_ACTIVITY_KIND);
  const resolved = () =>
    activities().filter((activity) => activity.kind === SECRET_REQUEST_RESOLVED_ACTIVITY_KIND);

  /** Lets the forked request run until its card is on the thread. */
  const awaitCard = Effect.gen(function* () {
    for (let attempt = 0; attempt < 1_000 && requested().length === 0; attempt += 1) {
      yield* Effect.yieldNow;
    }
    const card = requested().at(-1);
    assert.isDefined(card);
    return (card!.payload as { secretRequestId: string }).secretRequestId;
  });

  return { dispatched, logLines, state, layer, requested, resolved, awaitCard };
};

const openCard = { threadId, label: "GitHub token", reason: "Push the release branch" };

it.effect("a saved secret reaches the agent only as a private file, never the log", () => {
  const harness = makeHarness();
  return Effect.gen(function* () {
    const secretRequests = yield* SecretRequests;
    const fileSystem = yield* FileSystem.FileSystem;

    const waiting = yield* Effect.forkChild(
      secretRequests.request({ ...openCard, placeholder: "ghp_..." }),
    );
    const secretRequestId = yield* harness.awaitCard;
    yield* secretRequests.answer({
      threadId,
      secretRequestId,
      answer: { type: "save", secret: SECRET },
    });
    const outcome = yield* Fiber.join(waiting);

    assert.strictEqual(outcome.status, "saved");
    assert.isTrue(outcome.status === "saved");
    if (outcome.status !== "saved") return;
    assert.strictEqual(yield* fileSystem.readFileString(outcome.file), SECRET);

    // The card is closed with a status and nothing else.
    const [closed] = harness.resolved();
    assert.deepStrictEqual(closed?.payload, { secretRequestId, status: "saved" });
    assert.deepStrictEqual(harness.requested()[0]?.payload, {
      secretRequestId,
      label: "GitHub token",
      reason: "Push the release branch",
      placeholder: "ghp_...",
    });

    // The redaction guarantee: no command - and so no event or projection
    // row - and no log line carries the value.
    const persisted = toJson(harness.dispatched);
    assert.isFalse(persisted.includes(SECRET));
    assert.isFalse(harness.logLines.join("\n").includes(SECRET));
  }).pipe(Effect.provide(harness.layer));
});

it.effect("a declined card writes nothing and tells the agent it was declined", () => {
  const harness = makeHarness();
  return Effect.gen(function* () {
    const secretRequests = yield* SecretRequests;
    const config = yield* ServerConfig;
    const fileSystem = yield* FileSystem.FileSystem;

    const waiting = yield* Effect.forkChild(secretRequests.request(openCard));
    const secretRequestId = yield* harness.awaitCard;
    yield* secretRequests.answer({ threadId, secretRequestId, answer: { type: "decline" } });

    assert.deepStrictEqual(yield* Fiber.join(waiting), { status: "declined" });
    assert.deepStrictEqual(harness.resolved()[0]?.payload, {
      secretRequestId,
      status: "declined",
    });
    const filesDir = `${config.secretsDir}/requested`;
    const written = (yield* fileSystem.exists(filesDir))
      ? yield* fileSystem.readDirectory(filesDir)
      : [];
    assert.deepStrictEqual(written, []);
  }).pipe(Effect.provide(harness.layer));
});

it.effect("a card is answered once; a second answer is refused", () => {
  const harness = makeHarness();
  return Effect.gen(function* () {
    const secretRequests = yield* SecretRequests;

    const waiting = yield* Effect.forkChild(secretRequests.request(openCard));
    const secretRequestId = yield* harness.awaitCard;
    yield* secretRequests.answer({ threadId, secretRequestId, answer: { type: "decline" } });
    yield* Fiber.join(waiting);

    const second = yield* Effect.exit(
      secretRequests.answer({
        threadId,
        secretRequestId,
        answer: { type: "save", secret: SECRET },
      }),
    );
    assert.isTrue(Exit.isFailure(second));
    assert.strictEqual(harness.resolved().length, 1);
  }).pipe(Effect.provide(harness.layer));
});

it.effect("the card closes as cancelled when the turn that asked stops", () => {
  const harness = makeHarness();
  return Effect.gen(function* () {
    const secretRequests = yield* SecretRequests;

    const waiting = yield* Effect.forkChild(secretRequests.request(openCard));
    const secretRequestId = yield* harness.awaitCard;
    harness.state.latestTurn = { ...harness.state.latestTurn!, state: "interrupted" };
    yield* TestClock.adjust(Duration.seconds(3));

    assert.deepStrictEqual(yield* Fiber.join(waiting), { status: "cancelled" });
    assert.deepStrictEqual(harness.resolved()[0]?.payload, {
      secretRequestId,
      status: "cancelled",
    });
    // Too late: the agent is gone, so the value is refused rather than kept.
    const late = yield* Effect.exit(
      secretRequests.answer({
        threadId,
        secretRequestId,
        answer: { type: "save", secret: SECRET },
      }),
    );
    assert.isTrue(Exit.isFailure(late));
  }).pipe(Effect.provide(harness.layer));
});

it.effect("an unanswered card times out", () => {
  const harness = makeHarness();
  return Effect.gen(function* () {
    const secretRequests = yield* SecretRequests;

    const waiting = yield* Effect.forkChild(
      secretRequests.request({ ...openCard, timeoutMs: 60_000 }),
    );
    yield* harness.awaitCard;
    yield* TestClock.adjust(Duration.minutes(2));

    assert.deepStrictEqual(yield* Fiber.join(waiting), { status: "timed_out" });
    assert.strictEqual(
      (harness.resolved()[0]?.payload as { status: string } | undefined)?.status,
      "timed_out",
    );
  }).pipe(Effect.provide(harness.layer));
});

it.effect("an aborted agent call closes its card", () => {
  const harness = makeHarness();
  return Effect.gen(function* () {
    const secretRequests = yield* SecretRequests;

    const waiting = yield* Effect.forkChild(secretRequests.request(openCard));
    yield* harness.awaitCard;
    yield* Fiber.interrupt(waiting);

    assert.strictEqual(
      (harness.resolved()[0]?.payload as { status: string } | undefined)?.status,
      "cancelled",
    );
  }).pipe(Effect.provide(harness.layer));
});

it.effect("a card left open by a server restart closes when someone answers it", () => {
  const harness = makeHarness();
  return Effect.gen(function* () {
    const secretRequests = yield* SecretRequests;
    // A card recorded by an earlier process: on the thread, but nobody waiting.
    harness.dispatched.push({
      type: "thread.activity.append",
      threadId,
      activity: {
        id: "activity-orphan",
        tone: "approval",
        kind: SECRET_REQUEST_REQUESTED_ACTIVITY_KIND,
        summary: "Secret requested: GitHub token",
        payload: { secretRequestId: "secret-orphan", label: "GitHub token", reason: "Push" },
        turnId: null,
        createdAt: "2026-12-01T10:00:00.000Z",
      },
    } as unknown as OrchestrationCommand);

    const exit = yield* Effect.exit(
      secretRequests.answer({
        threadId,
        secretRequestId: "secret-orphan",
        answer: { type: "save", secret: SECRET },
      }),
    );
    assert.isTrue(Exit.isFailure(exit));
    assert.deepStrictEqual(harness.resolved()[0]?.payload, {
      secretRequestId: "secret-orphan",
      status: "cancelled",
    });
    assert.isFalse(toJson(harness.dispatched).includes(SECRET));
  }).pipe(Effect.provide(harness.layer));
});

it("a request belongs to the turn that was latest when it was asked", () => {
  const running = { turnId: TurnId.make("turn-1"), state: "running" as const };
  const shell = (latestTurn: { turnId: TurnId; state: string } | null) =>
    ({ latestTurn, archivedAt: null }) as unknown as OrchestrationThreadShell;

  assert.isTrue(isSecretRequestTurnCurrent(running, shell(running)));
  assert.isFalse(isSecretRequestTurnCurrent(running, shell({ ...running, state: "completed" })));
  assert.isFalse(
    isSecretRequestTurnCurrent(running, shell({ turnId: TurnId.make("turn-2"), state: "running" })),
  );
  // A background subagent asking after its parent turn ended keeps waiting
  // until another turn starts.
  const finished = { turnId: TurnId.make("turn-1"), state: "completed" as const };
  assert.isTrue(isSecretRequestTurnCurrent(finished, shell(finished)));
  assert.isFalse(isSecretRequestTurnCurrent(running, null));
});
