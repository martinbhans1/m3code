import { CommandId, EventId, ThreadId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { OrchestrationEngineService } from "./Services/OrchestrationEngine.ts";
import { ProjectionSnapshotQuery } from "./Services/ProjectionSnapshotQuery.ts";
import { DELEGATION_PREFIX } from "./sideChatContext.ts";

export const DELEGATION_STARTED = "delegation.started";
export const DelegationBatch = Schema.Struct({
  threadIds: Schema.Array(ThreadId),
  council: Schema.Boolean,
});
export type DelegationBatch = typeof DelegationBatch.Type;

export const delegationNoticeId = (parentId: ThreadId, childId: ThreadId, state: string) =>
  CommandId.make(`delegate-notice:${parentId}:${childId}:${state}`);

// A second question in the same turn is a new blockage, even when it has
// exactly the same status as one the parent already handled.
export const blockedNotice = (
  query: ProjectionSnapshotQuery["Service"],
  threadId: ThreadId,
  state: "waiting_for_approval" | "waiting_for_input",
) =>
  query
    .listThreadActivitiesByKinds(threadId, [
      state === "waiting_for_approval" ? "approval.requested" : "user-input.requested",
    ])
    .pipe(Effect.map((rows) => state + ":" + (rows.at(-1)?.id ?? "unknown")));

// Only newly launched tasks opt in. Plain side chats and delegates from older
// versions must never trigger a surprise turn on upgrade.
const record = Effect.fn("delegation.record")(function* (
  threadId: ThreadId,
  commandId: CommandId,
  kind: string,
  summary: string,
  payload: unknown,
) {
  const engine = yield* OrchestrationEngineService;
  const createdAt = DateTime.formatIso(yield* DateTime.now);
  return yield* engine
    .dispatch({
      type: "thread.activity.append",
      commandId,
      threadId,
      activity: {
        id: EventId.make(commandId),
        tone: "info",
        kind,
        summary,
        payload,
        turnId: null,
        createdAt,
      },
      createdAt,
    })
    .pipe(
      Effect.retry({ times: 2 }),
      Effect.as(true),
      Effect.catch((error) =>
        Effect.logWarning("Could not record delegation status", { reason: error._tag }).pipe(
          Effect.as(false),
        ),
      ),
    );
});

export const registerDelegations = (
  parentId: ThreadId,
  ids: readonly ThreadId[],
  council: boolean,
) => {
  const threadIds = [...new Set(ids.filter((id) => id.startsWith(DELEGATION_PREFIX)))];
  if (!threadIds.length) return Effect.succeed(false);
  return record(
    parentId,
    CommandId.make("delegate-start:" + threadIds[0]),
    DELEGATION_STARTED,
    council ? "Council started" : "Delegated task started",
    { threadIds, council },
  );
};

export const observeDelegations = (
  parentId: ThreadId,
  results: readonly { readonly threadId: ThreadId; readonly state: string }[],
) =>
  Effect.forEach(
    results,
    Effect.fnUntraced(function* ({
      threadId,
      state,
    }: {
      readonly threadId: ThreadId;
      readonly state: string;
    }) {
      if (state === "running" || state === "unavailable" || !threadId.startsWith(DELEGATION_PREFIX))
        return;
      const notice =
        state === "waiting_for_approval" || state === "waiting_for_input"
          ? yield* blockedNotice(yield* ProjectionSnapshotQuery, threadId, state).pipe(
              Effect.orElseSucceed(() => state),
            )
          : "read";
      yield* record(
        parentId,
        delegationNoticeId(parentId, threadId, notice),
        "delegation.observed",
        "Delegate status read",
        { threadId, state },
      );
    }),
    { discard: true },
  );
