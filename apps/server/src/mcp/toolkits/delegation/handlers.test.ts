import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  type OrchestrationCommand,
  type OrchestrationThreadShell,
  type ServerProvider,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { McpSchema, McpServer } from "effect/unstable/ai";

import { OrchestrationEngineService } from "../../../orchestration/Services/OrchestrationEngine.ts";
import { ProjectionSnapshotQuery } from "../../../orchestration/Services/ProjectionSnapshotQuery.ts";
import { ProviderRegistry } from "../../../provider/Services/ProviderRegistry.ts";
import { ServerRuntimeStartup } from "../../../serverRuntimeStartup.ts";
import { ServerSettingsService } from "../../../serverSettings.ts";
import { McpInvocationContext } from "../../McpInvocationContext.ts";
import { defaultPanel, delegationChoices, DelegationToolkitHandlersLive } from "./handlers.ts";
import { DelegationToolkit } from "./tools.ts";

const parentId = ThreadId.make("parent");
const projectId = ProjectId.make("project");
const client = McpSchema.McpServerClient.of({
  clientId: 1,
  initializePayload: {
    protocolVersion: "2025-03-26",
    capabilities: {},
    clientInfo: { name: "test", version: "1" },
  },
  getClient: Effect.die("unused"),
});
const provider = (instanceId: string, driver: string, models: string[]) =>
  ({
    instanceId,
    driver,
    installed: true,
    enabled: true,
    auth: { status: "authenticated" },
    models: models.map((slug) => ({ slug })),
  }) as unknown as ServerProvider;
const providers = [
  provider("work", "codex", ["gpt", "mini"]),
  provider("personal", "codex", ["gpt"]),
  provider("google", "antigravity", ["gemini-pro"]),
  { ...provider("off", "claudeAgent", ["opus"]), enabled: false },
];
it("favors distinct providers and preferred accounts, respecting custom restrictions", () => {
  const choices = delegationChoices(providers, {
    ...DEFAULT_SERVER_SETTINGS,
    favorites: [{ provider: ProviderInstanceId.make("personal"), model: "gpt" }],
  });
  expect(defaultPanel(choices)).toEqual([
    { instanceId: "personal", model: "gpt" },
    { instanceId: "google", model: "gemini-pro" },
  ]);
  const limited = delegationChoices(providers, {
    ...DEFAULT_SERVER_SETTINGS,
    orchestratorModelSource: "custom",
    orchestratorModelChoices: [{ instanceId: ProviderInstanceId.make("work"), model: "mini" }],
  });
  expect(defaultPanel(limited)).toEqual([{ instanceId: "work", model: "mini" }]);
});

const fixture = () => {
  const commands: OrchestrationCommand[] = [];
  const read: ThreadId[] = [];
  const shells = new Map<ThreadId, OrchestrationThreadShell>([
    [
      parentId,
      {
        id: parentId,
        projectId,
        interactionMode: "default",
        archivedAt: null,
        sideChat: false,
        branch: "feature",
        worktreePath: "/work/feature",
      } as OrchestrationThreadShell,
    ],
  ]);
  const services = Layer.mergeAll(
    Layer.succeed(ProjectionSnapshotQuery, {
      getThreadShellById: (id: ThreadId) => Effect.succeed(Option.fromNullishOr(shells.get(id))),
      listThreadMessageWindow: (id: ThreadId) =>
        Effect.sync(() => {
          read.push(id);
          return [
            { role: "user", id: id.replace("delegation-", "") },
            { role: "assistant", text: "analysis" },
            { role: "assistant", text: "answer" },
            { role: "user", text: "private" },
            { role: "assistant", text: "private answer" },
          ];
        }),
    } as unknown as ProjectionSnapshotQuery["Service"]),
    Layer.succeed(OrchestrationEngineService, {
      dispatch: (command: OrchestrationCommand) =>
        Effect.sync(() => {
          commands.push(command);
          if (command.type === "thread.create") {
            shells.set(command.threadId, {
              id: command.threadId,
              projectId,
              sideChat: true,
              sourceThreadId: command.sideChatOf,
              modelSelection: command.modelSelection,
              latestTurn: { state: "completed" },
            } as OrchestrationThreadShell);
          }
          return { sequence: commands.length };
        }),
    } as unknown as OrchestrationEngineService["Service"]),
    Layer.succeed(ServerRuntimeStartup, {
      enqueueCommand: <A, E>(effect: Effect.Effect<A, E>) => effect,
    } as unknown as ServerRuntimeStartup["Service"]),
    Layer.succeed(ProviderRegistry, {
      getProviders: Effect.succeed(providers),
    } as unknown as ProviderRegistry["Service"]),
    Layer.succeed(ServerSettingsService, {
      getSettings: Effect.succeed(DEFAULT_SERVER_SETTINGS),
    } as unknown as ServerSettingsService["Service"]),
  );
  const layer = McpServer.toolkit(DelegationToolkit).pipe(
    Layer.provide(DelegationToolkitHandlersLive),
    Layer.provideMerge(McpServer.McpServer.layer),
    Layer.provideMerge(services),
    Layer.provideMerge(NodeServices.layer),
  );
  const call = (name: string, args: Record<string, unknown>, threadId = parentId) =>
    Effect.gen(function* () {
      const server = yield* McpServer.McpServer;
      return yield* server.callTool({ name, arguments: args }).pipe(
        Effect.provideService(McpInvocationContext, {
          threadId,
          environmentId: EnvironmentId.make("env"),
          providerInstanceId: ProviderInstanceId.make("claude"),
          providerSessionId: "session",
          capabilities: new Set(["preview"] as const),
          issuedAt: 1,
          expiresAt: Number.MAX_SAFE_INTEGER,
        }),
        Effect.provideService(McpSchema.McpServerClient, client),
      );
    });
  return { commands, read, layer, call };
};

it.effect(
  "asks the same question in independent supervised side chats and reads only their first answers",
  () => {
    const { commands, read, layer, call } = fixture();
    return Effect.gen(function* () {
      const result = yield* call("model_council", { question: "Which strategy?" });
      expect(result.isError).toBe(false);
      const created = commands.filter((c) => c.type === "thread.create");
      const turns = commands.filter((c) => c.type === "thread.turn.start");
      expect(created).toHaveLength(2);
      expect(turns).toHaveLength(2);
      for (const command of created) {
        expect(command).toMatchObject({
          sideChatOf: parentId,
          projectId,
          runtimeMode: "approval-required",
          worktreePath: "/work/feature",
        });
      }
      expect(turns[0]?.message.text).toContain("Which strategy?");
      expect(turns[1]?.message.text).toBe(turns[0]?.message.text);
      const threadIds = created.map((c) => c.threadId);
      expect(new Set(threadIds).size).toBe(2);
      const foreign = yield* call("delegation_status", { threadIds }, ThreadId.make("unrelated"));
      expect(foreign.structuredContent).toEqual({
        delegates: threadIds.map((threadId) => ({ threadId, state: "unavailable" })),
      });
      expect(read).toHaveLength(0);
      const status = yield* call("delegation_status", { threadIds });
      expect(status.structuredContent).toMatchObject({
        delegates: threadIds.map((threadId) => ({
          threadId,
          state: "completed",
          answer: "answer",
        })),
      });
      expect(read).toEqual(threadIds);
      expect(
        (yield* call("delegate_task", { model: "google/gemini-pro", task: "Nested" }, threadIds[0]))
          .isError,
      ).toBe(true);
      expect(commands).toHaveLength(4);
    }).pipe(Effect.scoped, Effect.provide(layer));
  },
);
it.effect(
  "validates every choice before dispatch and resolves a single cross-provider delegate",
  () => {
    const { commands, layer, call } = fixture();
    return Effect.gen(function* () {
      for (const models of [
        ["gpt", "opus"],
        ["work/gpt", "personal/gpt"],
      ]) {
        expect((yield* call("model_council", { question: "Choose", models })).isError).toBe(true);
      }
      expect(commands).toHaveLength(0);
      const result = yield* call("delegate_task", { model: "gemini", task: "Check constraints" });
      expect(result.isError).toBe(false);
      expect(commands).toHaveLength(2);
      expect(commands[1]).toMatchObject({
        type: "thread.turn.start",
        modelSelection: { instanceId: "google", model: "gemini-pro" },
      });
    }).pipe(Effect.scoped, Effect.provide(layer));
  },
);
