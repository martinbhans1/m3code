import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import {
  CommandId,
  EventId,
  MessageId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  TurnId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";
import { expect } from "vite-plus/test";
import { ServerConfig } from "../../config.ts";
import { makeSqlitePersistenceLive } from "../../persistence/Layers/Sqlite.ts";
import { RepositoryIdentityResolverLive } from "../../project/Layers/RepositoryIdentityResolver.ts";
import { OrchestrationLayerLive } from "../runtimeLayer.ts";
import { OrchestrationEngineService } from "../Services/OrchestrationEngine.ts";
import { ProjectionSnapshotQuery } from "../Services/ProjectionSnapshotQuery.ts";
import { observeDelegations, registerDelegations } from "../delegationWake.ts";
import { makeDelegationWaker } from "./DelegationWaker.ts";

const parent = ThreadId.make("parent");
const a = ThreadId.make("delegation-a");
const b = ThreadId.make("delegation-b");
const projectId = ProjectId.make("test");
const createdAt = "2026-12-01T15:00:00.000Z";
const defaults = {
  runtimeMode: "approval-required" as const,
  interactionMode: "default" as const,
  modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5-codex" },
  createdAt,
};
const fixture = ServerConfig.layerTest(process.cwd(), { prefix: "m3-delegation-" }).pipe(
  Layer.provideMerge(NodeServices.layer),
);
const server = (dbPath: string) =>
  OrchestrationLayerLive.pipe(
    Layer.provide(RepositoryIdentityResolverLive),
    Layer.provideMerge(makeSqlitePersistenceLive(dbPath)),
  );
const session = (threadId: ThreadId, running: boolean, index = 1) =>
  Effect.gen(function* () {
    const engine = yield* OrchestrationEngineService;
    yield* engine.dispatch({
      type: "thread.session.set",
      commandId: CommandId.make(threadId + index + running),
      threadId,
      createdAt,
      session: {
        threadId,
        status: running ? "running" : "ready",
        runtimeMode: defaults.runtimeMode,
        providerName: "codex",
        activeTurnId: running ? TurnId.make(threadId + index) : null,
        lastError: null,
        updatedAt: createdAt,
      },
    });
  });
const prepare = Effect.gen(function* () {
  const engine = yield* OrchestrationEngineService;
  yield* engine.dispatch({
    type: "project.create",
    commandId: CommandId.make("project"),
    projectId,
    title: "Test",
    workspaceRoot: process.cwd(),
    defaultModelSelection: null,
    createdAt,
  });
  for (const threadId of [parent, a, b]) {
    yield* engine.dispatch({
      type: "thread.create",
      threadId,
      commandId: CommandId.make("create-" + threadId),
      projectId,
      title: threadId,
      ...defaults,
      branch: null,
      worktreePath: null,
      ...(threadId === parent ? {} : { sideChatOf: parent }),
    });
    yield* session(threadId, true);
  }
});
const messages = Effect.gen(function* () {
  const query = yield* ProjectionSnapshotQuery;
  return (yield* query.getSnapshot()).threads
    .find((t) => t.id === parent)
    ?.messages.map((m) => m.text);
});

it.effect(
  "recovers a council from disk, waits for every delegate and an idle parent, then wakes once",
  () =>
    Effect.gen(function* () {
      const { dbPath } = yield* ServerConfig;
      yield* Effect.gen(function* () {
        yield* prepare;
        yield* registerDelegations(parent, [a, b, a], true);
        yield* session(a, false);
        const { scan } = yield* makeDelegationWaker;
        yield* scan;
        expect(yield* messages).toEqual([]);
      }).pipe(Effect.provide(server(dbPath)));
      yield* Effect.gen(function* () {
        const { scan } = yield* makeDelegationWaker;
        yield* session(parent, false);
        yield* scan;
        expect(yield* messages).toEqual([]);
        yield* session(parent, true, 2);
        yield* session(b, false);
        yield* scan;
        expect(yield* messages).toEqual([]);
        yield* session(parent, false, 2);
        yield* scan;
        expect(yield* messages).toEqual([expect.stringContaining("Council finished")]);
      }).pipe(Effect.provide(server(dbPath)));
      yield* Effect.gen(function* () {
        yield* session(parent, true, 3);
        yield* session(parent, false, 3);
        yield* (yield* makeDelegationWaker).scan;
        expect(yield* messages).toHaveLength(1);
      }).pipe(Effect.provide(server(dbPath)));
    }).pipe(Effect.provide(fixture)),
  20000,
);

it.effect(
  "reports a blocked delegate once and suppresses a manually read result",
  () =>
    Effect.gen(function* () {
      const { dbPath } = yield* ServerConfig;
      yield* Effect.gen(function* () {
        yield* prepare;
        const { scan } = yield* makeDelegationWaker;
        const engine = yield* OrchestrationEngineService;
        yield* registerDelegations(parent, [a], false);
        yield* session(parent, false);
        yield* engine.dispatch({
          type: "thread.activity.append",
          commandId: CommandId.make("ask"),
          threadId: a,
          createdAt,
          activity: {
            id: EventId.make("request"),
            tone: "approval",
            kind: "approval.requested",
            summary: "Approval requested",
            turnId: null,
            createdAt,
            payload: { requestId: "request", requestKind: "command" },
          },
        });
        yield* scan;
        expect(yield* messages).toEqual([expect.stringContaining("needs approval")]);
        yield* session(parent, true, 2);
        yield* session(parent, false, 2);
        yield* scan;
        expect(yield* messages).toHaveLength(1);
        yield* session(a, false);
        yield* observeDelegations(parent, [{ threadId: a, state: "completed" }]);
        yield* scan;
        expect(yield* messages).toHaveLength(1);
      }).pipe(Effect.provide(server(dbPath)));
    }).pipe(Effect.provide(fixture)),
  20000,
);

it.effect(
  "does not supersede a queued user prompt or consume the id of a skipped command",
  () =>
    Effect.gen(function* () {
      const { dbPath } = yield* ServerConfig;
      yield* Effect.gen(function* () {
        yield* prepare;
        const engine = yield* OrchestrationEngineService;
        yield* registerDelegations(parent, [a], false);
        yield* session(parent, false);
        yield* session(a, false);
        const command = {
          type: "thread.turn.start" as const,
          threadId: parent,
          commandId: CommandId.make("user"),
          ...defaults,
          message: {
            messageId: MessageId.make("user"),
            role: "user" as const,
            text: "user input",
            attachments: [],
          },
        };
        expect((yield* engine.dispatch(command, Effect.succeed(false))).skipped).toBe(true);
        yield* engine.dispatch(command, Effect.succeed(true));
        const { scan } = yield* makeDelegationWaker;
        yield* scan;
        expect(yield* messages).toEqual(["user input"]);
        yield* session(parent, true, 2);
        yield* session(parent, false, 2);
        yield* TestClock.setTime(Date.parse(createdAt) + 1000);
        yield* scan;
        expect(yield* messages).toEqual([
          "user input",
          expect.stringContaining("Delegated task finished"),
        ]);
      }).pipe(Effect.provide(server(dbPath)));
    }).pipe(Effect.provide(fixture)),
  20000,
);
