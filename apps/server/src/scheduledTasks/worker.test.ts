import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import { CommandId, ProjectId, ProviderInstanceId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";
import { expect } from "vite-plus/test";
import { ServerConfig } from "../config.ts";
import { OrchestrationLayerLive } from "../orchestration/runtimeLayer.ts";
import { OrchestrationEngineService } from "../orchestration/Services/OrchestrationEngine.ts";
import { ProjectionSnapshotQuery } from "../orchestration/Services/ProjectionSnapshotQuery.ts";
import {
  makeSqlitePersistenceLive,
  SqlitePersistenceMemory,
} from "../persistence/Layers/Sqlite.ts";
import { RepositoryIdentityResolverLive } from "../project/Layers/RepositoryIdentityResolver.ts";
import {
  claimTask,
  createTask,
  dueTasks,
  finishTask,
  listTasks,
  manageTask,
  triggerWebhook,
} from "./store.ts";
import { tick } from "./worker.ts";

const task = {
  title: "Morning review",
  projectId: ProjectId.make("project"),
  prompt: "Review recent commits",
  modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5-codex" },
};

it.effect("guards a webhook trigger, pending slot, expired leases, pause and deletion", () =>
  Effect.gen(function* () {
    const { id, token } = yield* createTask({ ...task, trigger: { kind: "webhook" } });
    if (!token) throw new Error("No webhook token.");
    expect(yield* triggerWebhook("wrong", 1000)).toBe(401);
    yield* manageTask(id, "pause");
    expect(yield* triggerWebhook(token, 1000)).toBe(401);
    yield* manageTask(id, "resume");
    expect(yield* triggerWebhook(token, 1000)).toBe(202);
    expect(yield* triggerWebhook(token, 1000)).toBe(429);
    const first = yield* claimTask(id, 1000, 1000);
    if (!first) throw new Error("Missing claim.");
    expect(yield* claimTask(id, 1000, 1000)).toBeNull();
    const second = yield* claimTask(id, 1000, 121000);
    if (!second) throw new Error("Lease did not expire.");
    yield* finishTask(first, 121005, null, null);
    expect((yield* listTasks)[0]?.nextAt).toBe(1000);
    yield* finishTask(second, 121005, null, null);
    expect(yield* triggerWebhook(token, 121100)).toBe(429);
    expect(yield* triggerWebhook(token, 181005)).toBe(202);
    yield* manageTask(id, "delete");
    expect(yield* dueTasks(200000)).toEqual([]);
    expect(yield* triggerWebhook(token, 200000)).toBe(401);
  }).pipe(Effect.provide(SqlitePersistenceMemory)),
);

it.effect(
  "catches up once across a restart, sends real supervised turns, then follows the original cadence",
  () =>
    Effect.gen(function* () {
      const { dbPath } = yield* ServerConfig;
      const server = () =>
        OrchestrationLayerLive.pipe(
          Layer.provide(RepositoryIdentityResolverLive),
          Layer.provideMerge(makeSqlitePersistenceLive(dbPath)),
        );
      yield* TestClock.setTime(1000);
      yield* Effect.gen(function* () {
        const engine = yield* OrchestrationEngineService;
        yield* engine.dispatch({
          type: "project.create",
          commandId: CommandId.make("create"),
          projectId: task.projectId,
          title: "Test",
          workspaceRoot: process.cwd(),
          defaultModelSelection: null,
          createdAt: "1970-01-01T00:00:01.000Z",
        });
        yield* createTask({ ...task, trigger: { kind: "once", firstAt: 2000 } });
        yield* createTask({ ...task, trigger: { kind: "interval", firstAt: 3000, minutes: 1 } });
        yield* tick;
        expect((yield* listTasks).every((item) => item.lastSent === null)).toBe(true);
      }).pipe(Effect.provide(server()));
      yield* TestClock.setTime(155000);
      yield* Effect.gen(function* () {
        const query = yield* ProjectionSnapshotQuery;
        yield* tick;
        yield* tick;
        const snapshot = yield* query.getSnapshot();
        expect(snapshot.threads).toHaveLength(2);
        for (const thread of snapshot.threads) {
          expect(thread.runtimeMode).toBe("approval-required");
          expect(thread.messages.map((message) => message.text)).toEqual([task.prompt]);
        }
        expect((yield* listTasks).map((item) => item.nextAt)).toEqual([183000, null]);
        yield* TestClock.setTime(183000);
        yield* tick;
        expect((yield* query.getSnapshot()).threads).toHaveLength(3);
      }).pipe(Effect.provide(server()));
    }).pipe(
      Effect.provide(
        ServerConfig.layerTest(process.cwd(), { prefix: "m3-scheduled-" }).pipe(
          Layer.provideMerge(NodeServices.layer),
        ),
      ),
    ),
);
