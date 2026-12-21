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
import { delegationQuotaBlock } from "@t3tools/shared/modelResolution";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { McpSchema, McpServer } from "effect/unstable/ai";

import { GitWorkflowService } from "../../../git/GitWorkflowService.ts";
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

const fixture = (available = providers, gitFails = false) => {
  const worktrees: unknown[] = [];
  const prompts = new Map<ThreadId, string>();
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
    Layer.succeed(GitWorkflowService, {
      createWorktree: (input: { newRefName: string }) => {
        worktrees.push(input);
        return gitFails
          ? Effect.fail({ _tag: "GitCommandError", message: "git failed" })
          : Effect.succeed({ worktree: { refName: input.newRefName, path: "/work/isolated" } });
      },
    } as unknown as GitWorkflowService["Service"]),
    Layer.succeed(ProjectionSnapshotQuery, {
      getProjectShellById: () => Effect.succeed(Option.some({ workspaceRoot: "/work/main" })),
      getThreadShellById: (id: ThreadId) => Effect.succeed(Option.fromNullishOr(shells.get(id))),
      listThreadMessageWindow: (id: ThreadId) =>
        Effect.sync(() => {
          read.push(id);
          return [
            { role: "user", id: id.replace("delegation-", ""), text: prompts.get(id) },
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
          if (command.type === "thread.turn.start")
            prompts.set(command.threadId, command.message.text);
          if (command.type === "thread.create") {
            shells.set(command.threadId, {
              id: command.threadId,
              projectId,
              sideChat: true,
              branch: command.branch,
              worktreePath: command.worktreePath,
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
      getProviders: Effect.succeed(available),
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
  return { commands, read, layer, call, worktrees };
};

it.effect(
  "asks the same question in independent full-access side chats and reads only their first answers",
  () => {
    const { commands, read, layer, call } = fixture();
    return Effect.gen(function* () {
      const result = yield* call("model_council", { question: "Which strategy?" });
      expect(result.isError).toBe(false);
      const created = commands.filter((c) => c.type === "thread.create");
      const turns = commands.filter((c) => c.type === "thread.turn.start");
      expect(created).toHaveLength(2);
      expect(turns).toHaveLength(2);
      for (const turn of turns) {
        expect(turn.runtimeMode).toBe("full-access");
      }
      for (const command of created) {
        expect(command).toMatchObject({
          sideChatOf: parentId,
          projectId,
          runtimeMode: "full-access",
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
      expect(
        commands.filter((c) => c.type === "thread.activity.append").map((c) => c.activity.kind),
      ).toEqual(["delegation.started", "delegation.observed", "delegation.observed"]);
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
      expect(commands).toHaveLength(3);
      expect(commands[1]).toMatchObject({
        type: "thread.turn.start",
        modelSelection: { instanceId: "google", model: "gemini-pro" },
      });
    }).pipe(Effect.scoped, Effect.provide(layer));
  },
);

const exhausted = {
  ...provider("claude", "claudeAgent", ["opus", "sonnet"]),
  usage: {
    available: true,
    planLabel: null,
    source: "probe" as const,
    capturedAt: "2026-12-01T00:00:00.000Z",
    windows: [
      {
        id: "seven_day_opus",
        label: "Weekly (Opus)",
        percent: 100,
        resetsAt: "2099-01-01T00:00:00.000Z",
      },
    ],
  },
};
it("only filters active exhausted windows matching the model", () => {
  expect(delegationQuotaBlock(exhausted, "sonnet")).toBeUndefined();
  expect(
    delegationQuotaBlock(exhausted, "opus", Date.parse("2099-01-01T00:00:00.000Z")),
  ).toBeUndefined();
  expect(
    delegationChoices([exhausted], DEFAULT_SERVER_SETTINGS).map((c) => c.selection.model),
  ).toEqual(["sonnet"]);
});
it.effect("reports quota exclusions and rejects a blocked explicit council before dispatch", () => {
  const { commands, layer, call } = fixture([...providers, exhausted]);
  return Effect.gen(function* () {
    expect(
      (yield* call("delegation_models", { search: "claude" })).structuredContent,
    ).toMatchObject({
      models: ["claude/sonnet"],
      blocked: [{ model: "claude/opus", window: "Weekly (Opus)" }],
    });
    expect(
      (yield* call("model_council", { models: ["gpt", "claude/opus"], question: "Hi" })).isError,
    ).toBe(true);
    expect(commands).toHaveLength(0);
  }).pipe(Effect.scoped, Effect.provide(layer));
});

it.effect("isolates from the parent HEAD and deduplicates simultaneous retries", () => {
  const { commands, layer, call, worktrees } = fixture();
  return Effect.gen(function* () {
    const args = { envMode: "worktree", model: "gemini", task: "Check", requestId: "job-1" };
    const results = yield* Effect.all([call("delegate_task", args), call("delegate_task", args)], {
      concurrency: 2,
    });
    for (const result of results)
      expect(result.structuredContent).toMatchObject({
        delegates: [
          {
            threadId: expect.stringMatching(/^delegation-/),
            branch: expect.stringMatching(/^delegate\//),
            worktreePath: "/work/isolated",
          },
        ],
      });
    expect(worktrees).toEqual([
      {
        cwd: "/work/feature",
        refName: "HEAD",
        path: null,
        newRefName: expect.stringMatching(/^delegate\//),
      },
    ]);
    expect(commands.filter((c) => c.type === "thread.create")).toMatchObject([
      { worktreePath: "/work/isolated" },
    ]);
    expect(
      (yield* call("delegate_task", { ...args, task: "Other" })).structuredContent,
    ).toMatchObject({ delegates: [{ error: expect.stringContaining("Request ID") }] });
    expect(commands.filter((c) => c.type === "thread.turn.start")).toHaveLength(1);
  }).pipe(Effect.scoped, Effect.provide(layer));
});
it.effect("does not fall back to the parent on worktree failure", () => {
  const { commands, layer, call } = fixture(providers, true);
  return Effect.gen(function* () {
    const result = yield* call("delegate_task", {
      envMode: "worktree",
      model: "gemini",
      task: "Check",
    });
    expect(result.structuredContent).toMatchObject({
      delegates: [{ error: expect.stringContaining("git failed") }],
    });
    expect(commands).toHaveLength(0);
  }).pipe(Effect.scoped, Effect.provide(layer));
});
