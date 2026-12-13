import { AuthOrchestrationOperateScope, ScheduledTaskAction } from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import {
  HttpIncomingMessage,
  HttpRouter,
  HttpServerRequest,
  HttpServerRespondable,
  HttpServerResponse,
} from "effect/unstable/http";
import { authenticateRawRouteWithScope } from "../http.ts";
import { ProjectionSnapshotQuery } from "../orchestration/Services/ProjectionSnapshotQuery.ts";
import { createTask, listTasks, manageTask, triggerWebhook } from "./store.ts";

const json = (body: unknown) =>
  HttpServerResponse.jsonUnsafe(body, { headers: { "cache-control": "no-store" } });
const denied = (message: string) => HttpServerResponse.text(message, { status: 400 });
const unavailable = () =>
  HttpServerResponse.text("Scheduled tasks are unavailable.", { status: 503 });

const management = Effect.gen(function* () {
  yield* authenticateRawRouteWithScope(AuthOrchestrationOperateScope);
  const request = yield* HttpServerRequest.HttpServerRequest;
  if (request.method === "GET") return json(yield* listTasks);
  if (request.headers["content-type"]?.split(";")[0]?.trim() !== "application/json")
    return denied("Expected JSON.");
  const decoded = yield* request.json.pipe(
    Effect.provideService(HttpIncomingMessage.MaxBodySize, FileSystem.Size(128 * 1024)),
    Effect.flatMap(Schema.decodeUnknownEffect(ScheduledTaskAction)),
    Effect.option,
  );
  if (Option.isNone(decoded)) return denied("Check the name, project, model, prompt and schedule.");
  const action = decoded.value;
  if (action.action !== "create") {
    yield* manageTask(action.id, action.action);
    return json({ token: null });
  }
  const { trigger, projectId } = action.definition;
  if (
    trigger.kind !== "webhook" &&
    (trigger.firstAt <= (yield* Clock.currentTimeMillis) || trigger.firstAt > 8640000000000000)
  ) {
    return denied("Choose a start time in the future.");
  }
  const projects = yield* ProjectionSnapshotQuery;
  if (Option.isNone(yield* projects.getProjectShellById(projectId)))
    return denied("Choose an available project.");
  const { token } = yield* createTask(action.definition);
  return json({ token });
}).pipe(
  Effect.catchTags({
    EnvironmentAuthInvalidError: HttpServerRespondable.toResponse,
    EnvironmentInternalError: HttpServerRespondable.toResponse,
    EnvironmentScopeRequiredError: HttpServerRespondable.toResponse,
  }),
  Effect.orElseSucceed(unavailable),
);

const webhook = Effect.gen(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const token = /^Bearer ([\w-]{43})$/i.exec(request.headers.authorization ?? "")?.[1];
  const status = token ? yield* triggerWebhook(token, yield* Clock.currentTimeMillis) : 401;
  return HttpServerResponse.empty({ status });
}).pipe(Effect.orElseSucceed(unavailable));

export const scheduledTaskRoutes = Layer.mergeAll(
  HttpRouter.add("GET", "/api/scheduled-tasks", management),
  HttpRouter.add("POST", "/api/scheduled-tasks", management),
  HttpRouter.add("POST", "/api/scheduled-tasks/trigger", webhook),
);
