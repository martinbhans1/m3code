import {
  CommandId,
  DEFAULT_PROVIDER_INTERACTION_MODE,
  MessageId,
  ThreadId,
  type ScheduledTaskDefinition,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import { OrchestrationEngineService } from "../orchestration/Services/OrchestrationEngine.ts";
import { ProjectionSnapshotQuery } from "../orchestration/Services/ProjectionSnapshotQuery.ts";
import { ServerRuntimeStartup } from "../serverRuntimeStartup.ts";
import { claimTask, decodeTask, dueTasks, finishTask } from "./store.ts";

const send = Effect.fn("ScheduledTasks.send")(function* (
  task: ScheduledTaskDefinition,
  run: string,
  now: number,
) {
  const engine = yield* OrchestrationEngineService;
  const query = yield* ProjectionSnapshotQuery;
  if (Option.isNone(yield* query.getProjectShellById(task.projectId))) {
    return "Project unavailable. Check the project before scheduling again.";
  }
  // Reuse the same command ids after an interrupted run. The engine's persisted
  // receipts make a replay after either dispatch idempotent.
  const common = {
    threadId: ThreadId.make(run),
    createdAt: DateTime.formatIso(DateTime.makeUnsafe(now)),
    runtimeMode: "approval-required",
    interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
    modelSelection: task.modelSelection,
  } as const;
  yield* engine.dispatch({
    ...common,
    type: "thread.create",
    commandId: CommandId.make(run + ":create"),
    projectId: task.projectId,
    title: task.title,
    branch: null,
    worktreePath: null,
  });
  yield* engine.dispatch({
    ...common,
    type: "thread.turn.start",
    commandId: CommandId.make(run + ":turn"),
    message: {
      messageId: MessageId.make(run + "-message"),
      role: "user",
      text: task.prompt,
      attachments: [],
    },
  });
  return null;
});

export const tick = Effect.gen(function* () {
  const now = yield* Clock.currentTimeMillis;
  const tasks = yield* dueTasks(now);
  for (const { id, due } of tasks) {
    const claim = yield* claimTask(id, due, yield* Clock.currentTimeMillis);
    if (!claim) continue;
    const task = yield* decodeTask(claim.definition).pipe(Effect.option);
    if (Option.isNone(task)) {
      yield* finishTask(claim, now, null, "Invalid task. Delete and recreate it.");
      continue;
    }
    const definition = task.value;
    const error = yield* send(definition, `scheduled-${id}-${due}`, now).pipe(
      Effect.catchTags({
        OrchestrationCommandInvariantError: () =>
          Effect.succeed("Command rejected. Check the project and model."),
        OrchestrationCommandPreviouslyRejectedError: () =>
          Effect.succeed("Command rejected. Check the project and model."),
      }),
    );
    yield* finishTask(
      claim,
      yield* Clock.currentTimeMillis,
      definition.trigger.kind === "interval" ? definition.trigger.minutes : null,
      error,
    );
  }
});

export const ScheduledTasksLive = Layer.effectDiscard(
  Effect.gen(function* () {
    const startup = yield* ServerRuntimeStartup;
    yield* startup.awaitCommandReady.pipe(
      Effect.andThen(
        tick.pipe(
          Effect.catch((error) =>
            Effect.logWarning("Scheduled task dispatch will retry", { reason: error._tag }),
          ),
          Effect.repeat(Schedule.spaced("10 seconds")),
        ),
      ),
      Effect.forkScoped,
    );
  }),
);
