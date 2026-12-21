import {
  CommandId,
  type IsoDateTime,
  type OrchestrationFollowup,
  type ProjectId,
  type ThreadId,
} from "@t3tools/contracts";
import {
  approvedThreadTags,
  canonicalizeThreadTags,
  prepareThreadTagProposals,
  proposedThreadTags,
  THREAD_GOAL_MAX_LENGTH,
  THREAD_TAG_MAX_PER_THREAD,
} from "@t3tools/shared/threadTags";
import * as Crypto from "effect/Crypto";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import { openAsyncQuestions, questionKinds } from "../../../orchestration/asyncUserInput.ts";
import { OrchestrationEngineService } from "../../../orchestration/Services/OrchestrationEngine.ts";
import { ProjectionSnapshotQuery } from "../../../orchestration/Services/ProjectionSnapshotQuery.ts";
import { SecretRequests } from "../../../secrets/SecretRequests.ts";
import { ServerRuntimeStartup } from "../../../serverRuntimeStartup.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import {
  deriveFollowupRecords,
  describeThreadState,
  FOLLOWUP_ACTIVITY_KINDS,
  needsFollowupDetailRepair,
  repairFollowupDetails,
} from "./records.ts";
import { FollowupToolError, FollowupToolkit } from "./tools.ts";

const DEFAULT_LIST_LIMIT = 50;

/** What the agent reads once its secret card has closed. */
export const SECRET_REQUEST_NOTES = {
  saved:
    'Use the file only inside the command that needs it, e.g. "$(cat <file>)". Never print, echo, copy or commit it. It is deleted after 24 hours; ask again if you need it later.',
  declined:
    "The user declined. Do not ask for it in chat or another way; say what is blocked and carry on without it.",
  cancelled:
    "The card closed because the turn ended or moved on. Ask again only if the secret is still needed.",
  timed_out:
    "No answer in time. Do not ask in chat; call request_secret again only if it is still needed.",
} as const;

const snapshotError = (action: string) => (cause: unknown) =>
  new FollowupToolError({
    message: `Failed to ${action}: ${cause instanceof Error ? cause.message : String(cause)}`,
  });

const readThreadShell = Effect.fn("followup.readThreadShell")(function* (threadId: ThreadId) {
  const projectionSnapshotQuery = yield* ProjectionSnapshotQuery;
  const shell = yield* projectionSnapshotQuery
    .getThreadShellById(threadId)
    .pipe(Effect.mapError(snapshotError("read this conversation")));
  if (Option.isNone(shell)) {
    return yield* new FollowupToolError({ message: "This conversation could not be found." });
  }
  return shell.value;
});

const readProjectShell = Effect.fn("followup.readProjectShell")(function* (projectId: ProjectId) {
  const projectionSnapshotQuery = yield* ProjectionSnapshotQuery;
  const project = yield* projectionSnapshotQuery
    .getProjectShellById(projectId)
    .pipe(Effect.mapError(snapshotError("read this project")));
  if (Option.isNone(project)) {
    return yield* new FollowupToolError({
      message: "This conversation's project could not be found.",
    });
  }
  return project.value;
});

/** Dispatch a command on this thread's behalf, mapping failure to a tool error. */
const dispatchCommand = Effect.fn("followup.dispatchCommand")(function* (
  action: string,
  command: Parameters<OrchestrationEngineService["Service"]["dispatch"]>[0],
) {
  const orchestrationEngine = yield* OrchestrationEngineService;
  const startup = yield* ServerRuntimeStartup;
  yield* startup.enqueueCommand(orchestrationEngine.dispatch(command)).pipe(
    Effect.mapError(
      (cause) =>
        new FollowupToolError({
          message: `Failed to ${action}: ${cause instanceof Error ? cause.message : String(cause)}`,
        }),
    ),
  );
});

/**
 * Every follow-up this conversation has, oldest first.
 *
 * Read through the kind-filtered activity query rather than the thread detail:
 * the detail row carries every message and every tool call, and this needs one
 * activity kind out of dozens.
 */
const readFollowups = Effect.fn("followup.readFollowups")(function* () {
  const invocation = yield* McpInvocationContext.McpInvocationContext;
  const projectionSnapshotQuery = yield* ProjectionSnapshotQuery;
  const activities = yield* projectionSnapshotQuery
    .listThreadActivitiesByKinds(invocation.threadId, FOLLOWUP_ACTIVITY_KINDS)
    .pipe(Effect.mapError(snapshotError("read this conversation's follow-ups")));
  const byId = deriveFollowupRecords(activities);
  // Follow-ups recorded before the adapter learned to read misnamed arguments
  // have no detail of their own; the call that made them still does. Only
  // fetched when something is actually missing, so a deck written since then
  // never pays for it.
  if (needsFollowupDetailRepair(byId)) {
    const toolCalls = yield* projectionSnapshotQuery
      .listFollowupToolCallActivities(invocation.threadId)
      .pipe(Effect.mapError(snapshotError("read this conversation's follow-ups")));
    repairFollowupDetails(byId, toolCalls);
  }
  const ordered = [...byId.values()].toSorted(
    (left, right) =>
      left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id),
  );
  return { threadId: invocation.threadId, byId, ordered };
});

const countByStatus = (followups: ReadonlyArray<OrchestrationFollowup>) => ({
  pending: followups.filter((followup) => followup.status === "pending").length,
  spunOff: followups.filter((followup) => followup.status === "spunOff").length,
  done: followups.filter((followup) => followup.status === "done").length,
  dismissed: followups.filter((followup) => followup.status === "dismissed").length,
});

const handlers = {
  list_pending_questions: () =>
    Effect.gen(function* () {
      const { threadId } = yield* McpInvocationContext.McpInvocationContext;
      const query = yield* ProjectionSnapshotQuery;
      const records = yield* query
        .listThreadActivitiesByKinds(threadId, questionKinds)
        .pipe(Effect.mapError(snapshotError("read pending questions")));
      return {
        requests: [...openAsyncQuestions(records).values()].map(({ requestId, questions }) => ({
          requestId,
          questions: questions.map((q) => q.question),
        })),
      };
    }),
  withdraw_question: ({ requestId }) =>
    Effect.gen(function* () {
      const { threadId } = yield* McpInvocationContext.McpInvocationContext;
      const engine = yield* OrchestrationEngineService;
      const startup = yield* ServerRuntimeStartup;
      const crypto = yield* Crypto.Crypto;
      const commandId = CommandId.make(yield* crypto.randomUUIDv4.pipe(Effect.orDie));
      yield* startup
        .enqueueCommand(
          engine.dispatch({
            type: "thread.user-input.dismiss",
            threadId,
            commandId,
            requestIds: [requestId],
            withdrawn: true,
          }),
        )
        .pipe(Effect.mapError(snapshotError("withdraw this question")));
      return { withdrawn: true };
    }),
  // The real work of recording a follow-up (surfacing it as a runtime event)
  // happens in the provider adapter's permission callback when it observes this
  // tool call. The handler only has to acknowledge so the agent sees a
  // successful result and continues without interruption.
  suggest_followup: () => Effect.succeed({ acknowledged: true }),

  list_followups: (input) =>
    Effect.gen(function* () {
      const projectionSnapshotQuery = yield* ProjectionSnapshotQuery;
      const { ordered } = yield* readFollowups();

      const wanted = new Set(input.status ?? ["pending"]);
      const matching = ordered.filter((followup) => wanted.has(followup.status));
      const limit = input.limit ?? DEFAULT_LIST_LIMIT;
      const page = matching.slice(0, limit);

      // Resolve the spun-off conversations in one pass, deduplicated: several
      // follow-ups can have been handed to the same thread.
      const implementationThreadIds = [
        ...new Set(
          page
            .map((followup) => followup.implementationThreadId)
            .filter((threadId): threadId is NonNullable<typeof threadId> => threadId !== null),
        ),
      ];
      const implementationThreads = new Map(
        yield* Effect.forEach(implementationThreadIds, (threadId) =>
          projectionSnapshotQuery.getThreadShellById(threadId).pipe(
            // A thread that has since been deleted or archived reads as absent;
            // that is a null link, not a failure of the whole listing.
            Effect.orElseSucceed(() => Option.none()),
            Effect.map(
              (shell) =>
                [
                  threadId,
                  Option.match(shell, {
                    onNone: () => null,
                    onSome: (thread) => ({
                      threadId: thread.id,
                      title: thread.title,
                      state: describeThreadState(thread),
                      updatedAt: thread.updatedAt,
                    }),
                  }),
                ] as const,
            ),
          ),
        ),
      );

      return {
        followups: page.map((followup) => ({
          followupId: followup.id,
          title: followup.title,
          detail: followup.detail,
          rationale: followup.rationale,
          status: followup.status,
          turnId: followup.turnId,
          implementationThread:
            followup.implementationThreadId === null
              ? null
              : (implementationThreads.get(followup.implementationThreadId) ?? null),
          createdAt: followup.createdAt,
          updatedAt: followup.updatedAt,
        })),
        counts: countByStatus(ordered),
        truncated: matching.length > page.length,
      };
    }),

  resolve_followup: (input) =>
    Effect.gen(function* () {
      const orchestrationEngine = yield* OrchestrationEngineService;
      const startup = yield* ServerRuntimeStartup;
      const crypto = yield* Crypto.Crypto;

      const { threadId, byId, ordered } = yield* readFollowups();
      const existing = byId.get(input.followupId);
      if (existing === undefined) {
        const pending = ordered
          .filter((followup) => followup.status === "pending")
          .map((followup) => `${followup.id} ("${followup.title}")`);
        return yield* new FollowupToolError({
          message:
            pending.length === 0
              ? `No follow-up with id ${input.followupId} in this conversation, and it has no pending follow-ups at all. Run list_followups rather than guessing an id.`
              : `No follow-up with id ${input.followupId} in this conversation. Its pending follow-ups are: ${pending.join(", ")}.`,
        });
      }

      // What the deck looks like once this one is closed. Both requestable
      // statuses are non-pending, so it is simply everything else still pending.
      const remainingPending = ordered.filter(
        (followup) => followup.id !== existing.id && followup.status === "pending",
      ).length;

      // Already in the requested state: report success without appending
      // another activity, so a retry does not grow the log.
      if (existing.status === input.status) {
        return {
          followupId: existing.id,
          title: existing.title,
          status: input.status,
          remainingPending,
        };
      }

      const now = yield* DateTime.now.pipe(Effect.map(DateTime.formatIso));
      const commandUuid = yield* crypto.randomUUIDv4.pipe(Effect.orDie);

      yield* startup
        .enqueueCommand(
          orchestrationEngine.dispatch({
            type: "thread.followup.upsert",
            commandId: CommandId.make(`followup:${commandUuid}`),
            threadId,
            // Everything but the status is carried through untouched: the
            // record is re-appended whole, and the latest one per id wins.
            followup: { ...existing, status: input.status, updatedAt: now as IsoDateTime },
            createdAt: now,
          }),
        )
        .pipe(
          Effect.mapError(
            (cause) =>
              new FollowupToolError({
                message: `Failed to close the follow-up: ${
                  cause instanceof Error ? cause.message : String(cause)
                }`,
              }),
          ),
        );

      return {
        followupId: existing.id,
        title: existing.title,
        status: input.status,
        remainingPending,
      };
    }),

  rename_conversation: (input) =>
    Effect.gen(function* () {
      const invocation = yield* McpInvocationContext.McpInvocationContext;
      const projectionSnapshotQuery = yield* ProjectionSnapshotQuery;
      const orchestrationEngine = yield* OrchestrationEngineService;
      const startup = yield* ServerRuntimeStartup;
      const crypto = yield* Crypto.Crypto;

      const title = input.title.trim();
      if (title.length === 0) {
        return yield* new FollowupToolError({
          message: "The new name is empty. Pass the name the user asked for.",
        });
      }

      const shell = yield* projectionSnapshotQuery
        .getThreadShellById(invocation.threadId)
        .pipe(Effect.mapError(snapshotError("read this conversation")));
      if (Option.isNone(shell)) {
        return yield* new FollowupToolError({
          message: "This conversation could not be found, so it was not renamed.",
        });
      }
      const previousTitle = shell.value.title;
      if (previousTitle === title) {
        return { previousTitle, title };
      }

      const commandUuid = yield* crypto.randomUUIDv4.pipe(Effect.orDie);
      yield* startup
        .enqueueCommand(
          orchestrationEngine.dispatch({
            type: "thread.meta.update",
            commandId: CommandId.make(`rename:${commandUuid}`),
            threadId: invocation.threadId,
            title,
          }),
        )
        .pipe(
          Effect.mapError(
            (cause) =>
              new FollowupToolError({
                message: `Failed to rename the conversation: ${
                  cause instanceof Error ? cause.message : String(cause)
                }`,
              }),
          ),
        );

      return { previousTitle, title };
    }),
  set_attention: (input) =>
    Effect.gen(function* () {
      const invocation = yield* McpInvocationContext.McpInvocationContext;
      const orchestrationEngine = yield* OrchestrationEngineService;
      const startup = yield* ServerRuntimeStartup;
      const crypto = yield* Crypto.Crypto;

      const reason = input.reason?.trim() || null;
      if (input.state === "needs_you" && reason === null) {
        return yield* new FollowupToolError({
          message:
            "A 'needs_you' flag needs a reason: the one thing the user has to do, in a line they can act on from the sidebar.",
        });
      }

      const now = yield* DateTime.now.pipe(Effect.map(DateTime.formatIso));
      const commandUuid = yield* crypto.randomUUIDv4.pipe(Effect.orDie);
      yield* startup
        .enqueueCommand(
          orchestrationEngine.dispatch({
            type: "thread.attention.set",
            commandId: CommandId.make(`attention:${commandUuid}`),
            threadId: invocation.threadId,
            attention:
              input.state === "clear"
                ? null
                : { state: input.state, reason, setAt: now as IsoDateTime },
          }),
        )
        .pipe(
          Effect.mapError(
            (cause) =>
              new FollowupToolError({
                message: `Failed to set the flag: ${
                  cause instanceof Error ? cause.message : String(cause)
                }`,
              }),
          ),
        );

      return { state: input.state };
    }),
  set_goal: (input) =>
    Effect.gen(function* () {
      const invocation = yield* McpInvocationContext.McpInvocationContext;
      const crypto = yield* Crypto.Crypto;

      const goal = input.goal.trim().slice(0, THREAD_GOAL_MAX_LENGTH);
      if (goal.length === 0) {
        return yield* new FollowupToolError({
          message: "The goal is empty. Write what finished looks like for this conversation.",
        });
      }
      const shell = yield* readThreadShell(invocation.threadId);
      if (shell.goal) {
        return yield* new FollowupToolError({
          message: `This conversation already has a goal: "${shell.goal}". Only the user can change it. If the work has outgrown it, say so in your reply and suggest the new wording.`,
        });
      }

      const commandUuid = yield* crypto.randomUUIDv4.pipe(Effect.orDie);
      yield* dispatchCommand("set the goal", {
        type: "thread.meta.update",
        commandId: CommandId.make(`goal:${commandUuid}`),
        threadId: invocation.threadId,
        goal,
      });
      return { goal };
    }),

  list_tags: () =>
    Effect.gen(function* () {
      const invocation = yield* McpInvocationContext.McpInvocationContext;
      const shell = yield* readThreadShell(invocation.threadId);
      const project = yield* readProjectShell(shell.projectId);
      return {
        vocabulary: approvedThreadTags(project.threadTags),
        proposals: proposedThreadTags(project.threadTags),
        threadTags: shell.tags,
      };
    }),

  set_tags: (input) =>
    Effect.gen(function* () {
      const invocation = yield* McpInvocationContext.McpInvocationContext;
      const crypto = yield* Crypto.Crypto;

      const shell = yield* readThreadShell(invocation.threadId);
      const project = yield* readProjectShell(shell.projectId);
      const approved = approvedThreadTags(project.threadTags);
      const vocabularyLine =
        approved.length === 0
          ? "The user has not approved any tags yet, so you can only propose one in proposeTags."
          : `Approved tags: ${approved.map((tag) => tag.name).join(", ")}.`;

      const prepared = prepareThreadTagProposals(project.threadTags, input.proposeTags ?? [], [
        invocation.threadId,
      ]);
      if ("error" in prepared) {
        return yield* new FollowupToolError({ message: prepared.error });
      }
      const { proposals } = prepared;

      const { tags, unknown } = canonicalizeThreadTags(project.threadTags, input.tags);
      if (unknown.length > 0) {
        return yield* new FollowupToolError({
          message: `Not an approved tag in this project: ${unknown.join(", ")}. ${vocabularyLine} Use one of those, or propose the tag in proposeTags if nothing fits.`,
        });
      }
      if (tags.length === 0 && proposals.length === 0) {
        return yield* new FollowupToolError({
          message: `Pass at least one tag, or propose one. ${vocabularyLine}`,
        });
      }
      if (tags.length > THREAD_TAG_MAX_PER_THREAD) {
        return yield* new FollowupToolError({
          message: `At most ${THREAD_TAG_MAX_PER_THREAD} tags per conversation. Work that spans the app gets the broad tag for it rather than one tag per page.`,
        });
      }

      if (proposals.length > 0) {
        const projectCommandUuid = yield* crypto.randomUUIDv4.pipe(Effect.orDie);
        yield* dispatchCommand("record the proposed tags", {
          type: "project.meta.update",
          commandId: CommandId.make(`tag-proposal:${projectCommandUuid}`),
          projectId: shell.projectId,
          appendThreadTags: proposals,
        });
      }

      const unchanged =
        tags.length === shell.tags.length && tags.every((tag) => shell.tags.includes(tag));
      if (!unchanged) {
        const commandUuid = yield* crypto.randomUUIDv4.pipe(Effect.orDie);
        yield* dispatchCommand("tag the conversation", {
          type: "thread.meta.update",
          commandId: CommandId.make(`tags:${commandUuid}`),
          threadId: invocation.threadId,
          tags,
        });
      }
      return { tags, proposed: proposals.map((tag) => tag.name) };
    }),

  request_secret: (input) =>
    Effect.gen(function* () {
      const invocation = yield* McpInvocationContext.McpInvocationContext;
      const secretRequests = yield* SecretRequests;
      const label = input.label.trim();
      const reason = input.reason.trim();
      if (label.length === 0 || reason.length === 0) {
        return yield* new FollowupToolError({
          message:
            "Pass a `label` naming the secret and a `reason` saying what you will use it for.",
        });
      }
      const placeholder = input.placeholder?.trim();
      const outcome = yield* secretRequests
        .request({
          threadId: invocation.threadId,
          label,
          reason,
          ...(placeholder ? { placeholder } : {}),
          ...(input.timeoutMs === undefined ? {} : { timeoutMs: input.timeoutMs }),
        })
        .pipe(Effect.mapError((error) => new FollowupToolError({ message: error.message })));
      return outcome.status === "saved"
        ? { status: outcome.status, file: outcome.file, note: SECRET_REQUEST_NOTES.saved }
        : { status: outcome.status, note: SECRET_REQUEST_NOTES[outcome.status] };
    }),
} satisfies Parameters<typeof FollowupToolkit.toLayer>[0];

export const FollowupToolkitHandlersLive = FollowupToolkit.toLayer(handlers);
