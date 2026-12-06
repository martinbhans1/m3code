import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  EnvironmentId,
  type OrchestrationCommand,
  type OrchestrationThreadActivity,
  type OrchestrationThreadShell,
  ProviderInstanceId,
  SECRET_REQUEST_REQUESTED_ACTIVITY_KIND,
  ThreadId,
  TurnId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { McpSchema, McpServer } from "effect/unstable/ai";

import { ServerConfig } from "../../../config.ts";
import { OrchestrationEngineService } from "../../../orchestration/Services/OrchestrationEngine.ts";
import { ProjectionSnapshotQuery } from "../../../orchestration/Services/ProjectionSnapshotQuery.ts";
import * as SecretRequests from "../../../secrets/SecretRequests.ts";
import { ServerRuntimeStartup } from "../../../serverRuntimeStartup.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import { FollowupToolkitHandlersLive } from "./handlers.ts";
import { FollowupToolkit } from "./tools.ts";

const toJson = Schema.encodeSync(Schema.UnknownFromJsonString);
const threadId = ThreadId.make("thread-request-secret");
const SECRET = "sk-live-do-not-leak-0123456789";

const client = McpSchema.McpServerClient.of({
  clientId: 1,
  initializePayload: {
    protocolVersion: "2025-03-26",
    capabilities: {},
    clientInfo: { name: "request-secret-test", version: "1.0.0" },
  },
  getClient: Effect.die("unused"),
});

const invocation: McpInvocationContext.McpInvocationScope = {
  environmentId: EnvironmentId.make("environment-request-secret"),
  threadId,
  providerSessionId: "provider-session-request-secret",
  providerInstanceId: ProviderInstanceId.make("claudeAgent"),
  capabilities: new Set(["preview"] as const),
  issuedAt: 1,
  expiresAt: Number.MAX_SAFE_INTEGER,
};

const dispatched: OrchestrationCommand[] = [];
const activities = (): OrchestrationThreadActivity[] =>
  dispatched.flatMap((command) =>
    command.type === "thread.activity.append" ? [command.activity] : [],
  );

const TestServicesLive = Layer.mergeAll(
  Layer.succeed(
    ProjectionSnapshotQuery,
    ProjectionSnapshotQuery.of({
      getThreadShellById: (requested: ThreadId) =>
        Effect.succeed(
          requested === threadId
            ? Option.some({
                id: threadId,
                archivedAt: null,
                latestTurn: {
                  turnId: TurnId.make("turn-1"),
                  state: "running",
                  requestedAt: "2026-12-01T10:00:00.000Z",
                  startedAt: "2026-12-01T10:00:00.000Z",
                  completedAt: null,
                  assistantMessageId: null,
                },
              } as unknown as OrchestrationThreadShell)
            : Option.none(),
        ),
      listThreadActivitiesByKinds: (_: ThreadId, kinds: ReadonlyArray<string>) =>
        Effect.sync(() => activities().filter((activity) => kinds.includes(activity.kind))),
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
  Layer.succeed(
    ServerRuntimeStartup,
    ServerRuntimeStartup.of({
      enqueueCommand: <A, E>(effect: Effect.Effect<A, E>) => effect,
    } as unknown as ServerRuntimeStartup["Service"]),
  ),
);

const TestLayer = McpServer.toolkit(FollowupToolkit).pipe(
  Layer.provide(FollowupToolkitHandlersLive),
  Layer.provideMerge(McpServer.McpServer.layer),
  Layer.provideMerge(SecretRequests.layer),
  Layer.provideMerge(TestServicesLive),
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "t3-request-secret-" })),
  Layer.provideMerge(NodeServices.layer),
);

const callTool = (name: string, args: Record<string, unknown>) =>
  Effect.gen(function* () {
    const server = yield* McpServer.McpServer;
    return yield* server
      .callTool({ name, arguments: args })
      .pipe(
        Effect.provideService(McpInvocationContext.McpInvocationContext, invocation),
        Effect.provideService(McpSchema.McpServerClient, client),
      );
  });

const awaitCard = Effect.gen(function* () {
  const open = () =>
    activities().filter((activity) => activity.kind === SECRET_REQUEST_REQUESTED_ACTIVITY_KIND);
  for (let attempt = 0; attempt < 1_000 && open().length === 0; attempt += 1) {
    yield* Effect.yieldNow;
  }
  const card = open().at(-1);
  assert.isDefined(card);
  return (card!.payload as { secretRequestId: string }).secretRequestId;
});

it.effect("request_secret hands the agent a file path, and the value stays out of its result", () =>
  Effect.gen(function* () {
    dispatched.length = 0;
    const secretRequests = yield* SecretRequests.SecretRequests;
    const fileSystem = yield* FileSystem.FileSystem;

    const call = yield* Effect.forkChild(
      callTool("request_secret", {
        label: "Stripe API key",
        reason: "Create the webhook endpoint",
      }),
    );
    const secretRequestId = yield* awaitCard;
    yield* secretRequests.answer({
      threadId,
      secretRequestId,
      answer: { type: "save", secret: SECRET },
    });
    const result = yield* Fiber.join(call);

    assert.isFalse(result.isError);
    const structured = result.structuredContent as {
      status: string;
      file: string;
      note: string;
    };
    assert.strictEqual(structured.status, "saved");
    assert.strictEqual(yield* fileSystem.readFileString(structured.file), SECRET);
    // What the provider records as the tool result - its prompt history - and
    // everything sent to the event log only ever hold the path.
    assert.isFalse(toJson(result).includes(SECRET));
    assert.isFalse(toJson(dispatched).includes(SECRET));
  }).pipe(Effect.provide(TestLayer)),
);

it.effect("request_secret reports a declined card with what to do next", () =>
  Effect.gen(function* () {
    dispatched.length = 0;
    const secretRequests = yield* SecretRequests.SecretRequests;

    const call = yield* Effect.forkChild(
      callTool("request_secret", { label: "sudo password", reason: "Install the driver" }),
    );
    const secretRequestId = yield* awaitCard;
    yield* secretRequests.answer({ threadId, secretRequestId, answer: { type: "decline" } });
    const result = yield* Fiber.join(call);

    const structured = result.structuredContent as { status: string; file?: string; note: string };
    assert.strictEqual(structured.status, "declined");
    assert.isUndefined(structured.file);
    assert.match(structured.note, /declined/);
  }).pipe(Effect.provide(TestLayer)),
);

it.effect("request_secret refuses a card with no label or reason", () =>
  Effect.gen(function* () {
    dispatched.length = 0;
    const result = yield* callTool("request_secret", { label: "  ", reason: "Deploy" });
    assert.isTrue(result.isError);
    assert.strictEqual(dispatched.length, 0);
  }).pipe(Effect.provide(TestLayer)),
);
