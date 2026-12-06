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
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as TestClock from "effect/testing/TestClock";

import { decideOrchestrationCommand } from "./decider.ts";
import { createEmptyReadModel, projectEvent } from "./projector.ts";

const THREAD_ID = ThreadId.make("thread-snooze");
const PROJECT_ID = ProjectId.make("project-snooze");
const T0 = "2026-03-01T10:00:00.000Z";
const T0_MS = Date.parse(T0);
const iso = (ms: number) => DateTime.formatIso(DateTime.makeUnsafe(ms));
const HOUR_MS = 60 * 60 * 1000;

type PlannedEvent = Omit<OrchestrationEvent, "sequence">;

let sequence = 0;
const project = (readModel: OrchestrationReadModel, event: PlannedEvent) => {
  sequence += 1;
  return projectEvent(readModel, { ...event, sequence } as OrchestrationEvent);
};

const seed = Effect.gen(function* () {
  const base = {
    occurredAt: T0,
    causationEventId: null,
    metadata: {},
  };
  const withProject = yield* project(createEmptyReadModel(T0), {
    ...base,
    eventId: EventId.make("evt-project"),
    aggregateKind: "project",
    aggregateId: PROJECT_ID,
    type: "project.created",
    commandId: CommandId.make("cmd-project"),
    correlationId: CommandId.make("cmd-project"),
    payload: {
      projectId: PROJECT_ID,
      title: "Snooze",
      workspaceRoot: "/tmp/snooze",
      defaultModelSelection: null,
      scripts: [],
      createdAt: T0,
      updatedAt: T0,
    },
  } as PlannedEvent);
  return yield* project(withProject, {
    ...base,
    eventId: EventId.make("evt-thread"),
    aggregateKind: "thread",
    aggregateId: THREAD_ID,
    type: "thread.created",
    commandId: CommandId.make("cmd-thread"),
    correlationId: CommandId.make("cmd-thread"),
    payload: {
      threadId: THREAD_ID,
      projectId: PROJECT_ID,
      title: "Snooze me",
      modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5-codex" },
      interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
      runtimeMode: "approval-required",
      branch: null,
      worktreePath: null,
      createdAt: T0,
      updatedAt: T0,
    },
  } as PlannedEvent);
});

const decide = (readModel: OrchestrationReadModel, command: OrchestrationCommand) =>
  decideOrchestrationCommand({ command, readModel }).pipe(
    Effect.map((result) => (Array.isArray(result) ? result : [result]) as PlannedEvent[]),
  );

/** Decide a command and fold its events into the read model, like the engine. */
const apply = Effect.fn("apply")(function* (
  readModel: OrchestrationReadModel,
  command: OrchestrationCommand,
) {
  const events = yield* decide(readModel, command);
  let next = readModel;
  for (const event of events) next = yield* project(next, event);
  return { events, readModel: next };
});

const threadOf = (readModel: OrchestrationReadModel) =>
  readModel.threads.find((thread) => thread.id === THREAD_ID)!;

const snoozeFor = (readModel: OrchestrationReadModel, ms: number) =>
  apply(readModel, {
    type: "thread.snooze",
    commandId: CommandId.make(`cmd-snooze-${ms}`),
    threadId: THREAD_ID,
    snoozedUntil: iso(T0_MS + ms),
  });

describe("snooze decider", () => {
  it.effect("snoozing records the wake time and when it was put away", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(T0_MS);
      const { events, readModel } = yield* snoozeFor(yield* seed, HOUR_MS);
      expect(events.map((event) => event.type)).toEqual(["thread.snoozed"]);
      expect(threadOf(readModel)).toMatchObject({
        snoozedUntil: iso(T0_MS + HOUR_MS),
        snoozedAt: T0,
        snoozeWokeAt: null,
      });
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("refuses a wake time that is not in the future", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(T0_MS);
      const error = yield* Effect.flip(snoozeFor(yield* seed, -1));
      expect(error._tag).toBe("OrchestrationCommandInvariantError");
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("the timer wakes it once its time has come, stamping the wake time", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(T0_MS);
      const snoozed = (yield* snoozeFor(yield* seed, HOUR_MS)).readModel;
      const expire = {
        type: "thread.snooze.expire",
        commandId: CommandId.make("cmd-expire"),
        threadId: THREAD_ID,
        snoozedUntil: iso(T0_MS + HOUR_MS),
      } as const;

      // Early: refused, so a timer that fires a hair too soon cannot wake it.
      yield* TestClock.adjust("59 minutes");
      expect((yield* Effect.flip(decide(snoozed, expire)))._tag).toBe(
        "OrchestrationCommandInvariantError",
      );

      yield* TestClock.adjust("1 minute");
      const { events, readModel } = yield* apply(snoozed, expire);
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({
        type: "thread.unsnoozed",
        payload: { reason: "timer", wokeAt: iso(T0_MS + HOUR_MS) },
      });
      expect(threadOf(readModel)).toMatchObject({
        snoozedUntil: null,
        snoozedAt: null,
        snoozeWokeAt: iso(T0_MS + HOUR_MS),
      });
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("a timer armed for an older snooze cannot wake a re-snoozed thread", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(T0_MS);
      const first = (yield* snoozeFor(yield* seed, HOUR_MS)).readModel;
      const resnoozed = (yield* snoozeFor(first, 3 * HOUR_MS)).readModel;
      yield* TestClock.adjust("2 hours");
      const error = yield* Effect.flip(
        decide(resnoozed, {
          type: "thread.snooze.expire",
          commandId: CommandId.make("cmd-stale-expire"),
          threadId: THREAD_ID,
          snoozedUntil: iso(T0_MS + HOUR_MS),
        }),
      );
      expect(error._tag).toBe("OrchestrationCommandInvariantError");
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("waking by hand is idempotent and does not lift it a second time", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(T0_MS);
      const snoozed = (yield* snoozeFor(yield* seed, HOUR_MS)).readModel;
      yield* TestClock.adjust("5 minutes");
      const unsnooze = {
        type: "thread.unsnooze",
        commandId: CommandId.make("cmd-unsnooze-1"),
        threadId: THREAD_ID,
      } as const;
      const woken = (yield* apply(snoozed, unsnooze)).readModel;
      const wokeAt = iso(T0_MS + 5 * 60_000);
      expect(threadOf(woken)).toMatchObject({ snoozedUntil: null, snoozeWokeAt: wokeAt });

      yield* TestClock.adjust("5 minutes");
      const again = yield* apply(woken, {
        ...unsnooze,
        commandId: CommandId.make("cmd-unsnooze-2"),
      });
      expect(threadOf(again.readModel).snoozeWokeAt).toBe(wokeAt);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("a finished agent message wakes a snoozed thread early, in the same command", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(T0_MS);
      const snoozed = (yield* snoozeFor(yield* seed, 24 * HOUR_MS)).readModel;
      const messageAt = iso(T0_MS + 10 * 60_000);
      const complete = {
        type: "thread.message.assistant.complete",
        commandId: CommandId.make("cmd-assistant-complete"),
        threadId: THREAD_ID,
        messageId: MessageId.make("msg-assistant"),
        createdAt: messageAt,
      } as const;
      const { events, readModel } = yield* apply(snoozed, complete);
      expect(events.map((event) => event.type)).toEqual([
        "thread.unsnoozed",
        "thread.message-sent",
      ]);
      expect(events[0]).toMatchObject({ payload: { reason: "activity", wokeAt: messageAt } });
      expect(threadOf(readModel)).toMatchObject({ snoozedUntil: null, snoozeWokeAt: messageAt });

      // Once awake, further messages are just messages.
      const next = yield* decide(readModel, {
        ...complete,
        commandId: CommandId.make("cmd-assistant-complete-2"),
      });
      expect(next.map((event) => event.type)).toEqual(["thread.message-sent"]);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("an approval or a question wakes it; ordinary activity does not", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(T0_MS);
      const snoozed = (yield* snoozeFor(yield* seed, 24 * HOUR_MS)).readModel;
      const activity = (kind: string) =>
        ({
          type: "thread.activity.append",
          commandId: CommandId.make(`cmd-activity-${kind}`),
          threadId: THREAD_ID,
          activity: {
            id: EventId.make(`activity-${kind}`),
            tone: "info",
            kind,
            summary: kind,
            payload: { requestId: `request-${kind}` },
            turnId: null,
            createdAt: T0,
          },
          createdAt: T0,
        }) as OrchestrationCommand;

      const toolCall = yield* decide(snoozed, activity("tool.started"));
      expect(toolCall.map((event) => event.type)).toEqual(["thread.activity-appended"]);

      for (const kind of ["approval.requested", "user-input.requested"]) {
        const events = yield* decide(snoozed, activity(kind));
        expect(events.map((event) => event.type)).toEqual([
          "thread.unsnoozed",
          "thread.activity-appended",
        ]);
      }
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("the agent flagging 'needs you' wakes it; flagging 'done' does not", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(T0_MS);
      const snoozed = (yield* snoozeFor(yield* seed, 24 * HOUR_MS)).readModel;
      const flag = (state: "needs_you" | "done") =>
        decide(snoozed, {
          type: "thread.attention.set",
          commandId: CommandId.make(`cmd-attention-${state}`),
          threadId: THREAD_ID,
          attention: { state, reason: null, setAt: T0 },
        });
      expect((yield* flag("needs_you")).map((event) => event.type)).toEqual([
        "thread.unsnoozed",
        "thread.attention-set",
      ]);
      expect((yield* flag("done")).map((event) => event.type)).toEqual(["thread.attention-set"]);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("writing into a snoozed thread picks it back up", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(T0_MS);
      const snoozed = (yield* snoozeFor(yield* seed, 24 * HOUR_MS)).readModel;
      const events = yield* decide(snoozed, {
        type: "thread.turn.start",
        commandId: CommandId.make("cmd-turn"),
        threadId: THREAD_ID,
        message: {
          messageId: MessageId.make("msg-user"),
          role: "user",
          text: "back to this",
          attachments: [],
        },
        runtimeMode: "approval-required",
        interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
        createdAt: T0,
      } as OrchestrationCommand);
      expect(events.map((event) => event.type)).toEqual([
        "thread.unsnoozed",
        "thread.message-sent",
        "thread.turn-start-requested",
      ]);
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});
