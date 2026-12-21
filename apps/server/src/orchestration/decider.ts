import {
  buildFollowupActivity,
  buildHandoffActivity,
  EventId,
  type OrchestrationCommand,
  type OrchestrationEvent,
  type OrchestrationReadModel,
  type OrchestrationThread,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { appendThreadTagEntries } from "@t3tools/shared/threadTags";
import * as Crypto from "effect/Crypto";
import * as Effect from "effect/Effect";
import type * as PlatformError from "effect/PlatformError";

import { OrchestrationCommandInvariantError } from "./Errors.ts";
import {
  listThreadsByProjectId,
  requireActiveProjectWorkspaceRootAbsent,
  requireProject,
  requireProjectAbsent,
  requireThread,
  requireThreadArchived,
  requireThreadAbsent,
  requireThreadNotArchived,
} from "./commandInvariants.ts";
import { openAsyncQuestions, repeatedAsyncQuestion } from "./asyncUserInput.ts";
import { projectEvent } from "./projector.ts";

const nowIso = Effect.map(DateTime.now, DateTime.formatIso);

function withEventBase(
  input: Pick<OrchestrationCommand, "commandId"> & {
    readonly aggregateKind: OrchestrationEvent["aggregateKind"];
    readonly aggregateId: OrchestrationEvent["aggregateId"];
    readonly occurredAt: string;
    readonly metadata?: OrchestrationEvent["metadata"];
  },
): Effect.Effect<
  Omit<OrchestrationEvent, "sequence" | "type" | "payload">,
  PlatformError.PlatformError,
  Crypto.Crypto
> {
  return Crypto.Crypto.pipe(
    Effect.flatMap((crypto) =>
      crypto.randomUUIDv4.pipe(
        Effect.map((eventId) => ({
          eventId: EventId.make(eventId),
          aggregateKind: input.aggregateKind,
          aggregateId: input.aggregateId,
          occurredAt: input.occurredAt,
          commandId: input.commandId,
          causationEventId: null,
          correlationId: input.commandId,
          metadata: input.metadata ?? {},
        })),
      ),
    ),
  );
}

type PlannedOrchestrationEvent = Omit<OrchestrationEvent, "sequence">;

/**
 * The live side chats of a conversation. They are never listed on their own,
 * so whatever happens to the conversation (archived, unarchived, deleted) has
 * to happen to them too, or they are left behind where nobody can reach them.
 */
function listSideChatsOf(
  readModel: OrchestrationReadModel,
  parentThreadId: string,
): ReadonlyArray<OrchestrationReadModel["threads"][number]> {
  return readModel.threads.filter(
    (thread) =>
      thread.sideChat && thread.sourceThreadId === parentThreadId && thread.deletedAt === null,
  );
}

/**
 * Activity that ends a snooze early: the agent saying something new, or
 * needing the user (an approval, a question, a "needs you" flag), or the user
 * picking the conversation back up. Emitted ahead of the triggering event, in
 * the same command, so the wake is atomic with the activity that caused it.
 * Nothing when the thread is not snoozed.
 */
const wakeSnoozedThreadOnActivity = Effect.fn("wakeSnoozedThreadOnActivity")(function* (input: {
  readonly thread: OrchestrationThread;
  readonly commandId: OrchestrationCommand["commandId"];
  readonly occurredAt: string;
}) {
  if (input.thread.snoozedUntil == null) {
    return [] as PlannedOrchestrationEvent[];
  }
  const event: PlannedOrchestrationEvent = {
    ...(yield* withEventBase({
      aggregateKind: "thread",
      aggregateId: input.thread.id,
      occurredAt: input.occurredAt,
      commandId: input.commandId,
    })),
    type: "thread.unsnoozed",
    payload: {
      threadId: input.thread.id,
      reason: "activity",
      wokeAt: input.occurredAt,
      updatedAt: input.occurredAt,
    },
  };
  return [event];
});

/** Activity kinds that mean the agent is blocked on the user. */
const SNOOZE_WAKING_ACTIVITY_KINDS: ReadonlySet<string> = new Set([
  "approval.requested",
  "user-input.requested",
]);

type DecideOrchestrationCommandResult =
  | PlannedOrchestrationEvent
  | ReadonlyArray<PlannedOrchestrationEvent>;

const decideCommandSequence = Effect.fn("decideCommandSequence")(function* ({
  commands,
  readModel,
}: {
  readonly commands: ReadonlyArray<OrchestrationCommand>;
  readonly readModel: OrchestrationReadModel;
}): Effect.fn.Return<
  ReadonlyArray<PlannedOrchestrationEvent>,
  OrchestrationCommandInvariantError | PlatformError.PlatformError,
  Crypto.Crypto
> {
  let nextReadModel = readModel;
  let nextSequence = readModel.snapshotSequence;
  const plannedEvents: PlannedOrchestrationEvent[] = [];

  for (const nextCommand of commands) {
    const decided = yield* decideOrchestrationCommand({
      command: nextCommand,
      readModel: nextReadModel,
    });
    const nextEvents = Array.isArray(decided) ? decided : [decided];
    for (const nextEvent of nextEvents) {
      plannedEvents.push(nextEvent);
      nextSequence += 1;
      nextReadModel = yield* projectEvent(nextReadModel, {
        ...nextEvent,
        sequence: nextSequence,
      }).pipe(Effect.orDie);
    }
  }

  return plannedEvents;
});

export const decideOrchestrationCommand = Effect.fn("decideOrchestrationCommand")(function* ({
  command,
  readModel,
  questionActivities,
}: {
  readonly questionActivities?: OrchestrationThread["activities"] | undefined;
  readonly command: OrchestrationCommand;
  readonly readModel: OrchestrationReadModel;
}): Effect.fn.Return<
  DecideOrchestrationCommandResult,
  OrchestrationCommandInvariantError | PlatformError.PlatformError,
  Crypto.Crypto
> {
  switch (command.type) {
    case "project.create": {
      yield* requireProjectAbsent({
        readModel,
        command,
        projectId: command.projectId,
      });
      yield* requireActiveProjectWorkspaceRootAbsent({
        readModel,
        command,
        projectId: command.projectId,
        workspaceRoot: command.workspaceRoot,
      });

      return {
        ...(yield* withEventBase({
          aggregateKind: "project",
          aggregateId: command.projectId,
          occurredAt: command.createdAt,
          commandId: command.commandId,
        })),
        type: "project.created",
        payload: {
          projectId: command.projectId,
          title: command.title,
          workspaceRoot: command.workspaceRoot,
          defaultModelSelection: command.defaultModelSelection ?? null,
          scripts: [],
          createdAt: command.createdAt,
          updatedAt: command.createdAt,
        },
      };
    }

    case "project.meta.update": {
      const project = yield* requireProject({
        readModel,
        command,
        projectId: command.projectId,
      });
      const occurredAt = yield* nowIso;
      return {
        ...(yield* withEventBase({
          aggregateKind: "project",
          aggregateId: command.projectId,
          occurredAt,
          commandId: command.commandId,
        })),
        type: "project.meta-updated",
        payload: {
          projectId: command.projectId,
          ...(command.title !== undefined ? { title: command.title } : {}),
          ...(command.workspaceRoot !== undefined ? { workspaceRoot: command.workspaceRoot } : {}),
          ...(command.defaultModelSelection !== undefined
            ? { defaultModelSelection: command.defaultModelSelection }
            : {}),
          ...(command.scripts !== undefined ? { scripts: command.scripts } : {}),
          ...(command.threadTags !== undefined || command.appendThreadTags !== undefined
            ? {
                threadTags: appendThreadTagEntries(
                  command.threadTags ?? project.threadTags,
                  command.appendThreadTags ?? [],
                ),
              }
            : {}),
          updatedAt: occurredAt,
        },
      };
    }

    case "project.delete": {
      yield* requireProject({
        readModel,
        command,
        projectId: command.projectId,
      });
      const activeThreads = listThreadsByProjectId(readModel, command.projectId).filter(
        (thread) => thread.deletedAt === null,
      );
      if (activeThreads.length > 0 && command.force !== true) {
        return yield* new OrchestrationCommandInvariantError({
          commandType: command.type,
          detail: `Project '${command.projectId}' is not empty and cannot be deleted without force=true.`,
        });
      }
      if (activeThreads.length > 0) {
        // Deleting a conversation already deletes its side chats.
        const activeThreadIds = new Set<string>(activeThreads.map((thread) => thread.id));
        return yield* decideCommandSequence({
          readModel,
          commands: [
            ...activeThreads
              .filter(
                (thread) =>
                  !(
                    thread.sideChat &&
                    thread.sourceThreadId !== null &&
                    activeThreadIds.has(thread.sourceThreadId)
                  ),
              )
              .map(
                (thread): Extract<OrchestrationCommand, { type: "thread.delete" }> => ({
                  type: "thread.delete",
                  commandId: command.commandId,
                  threadId: thread.id,
                }),
              ),
            {
              type: "project.delete",
              commandId: command.commandId,
              projectId: command.projectId,
            },
          ],
        });
      }

      const occurredAt = yield* nowIso;
      return {
        ...(yield* withEventBase({
          aggregateKind: "project",
          aggregateId: command.projectId,
          occurredAt,
          commandId: command.commandId,
        })),
        type: "project.deleted" as const,
        payload: {
          projectId: command.projectId,
          deletedAt: occurredAt,
        },
      };
    }

    case "thread.create": {
      yield* requireProject({
        readModel,
        command,
        projectId: command.projectId,
      });
      yield* requireThreadAbsent({
        readModel,
        command,
        threadId: command.threadId,
      });
      // A side chat must hang off a live conversation in the same project:
      // its whole point is to start with that conversation's context.
      const sideChatParent =
        command.sideChatOf === undefined
          ? null
          : yield* requireThread({ readModel, command, threadId: command.sideChatOf });
      if (sideChatParent !== null && sideChatParent.projectId !== command.projectId) {
        return yield* new OrchestrationCommandInvariantError({
          commandType: command.type,
          detail: `Side chat parent '${sideChatParent.id}' belongs to a different project.`,
        });
      }
      const createdEvent: Omit<OrchestrationEvent, "sequence"> = {
        ...(yield* withEventBase({
          aggregateKind: "thread",
          aggregateId: command.threadId,
          occurredAt: command.createdAt,
          commandId: command.commandId,
        })),
        type: "thread.created",
        payload: {
          threadId: command.threadId,
          projectId: command.projectId,
          title: command.title,
          modelSelection: command.modelSelection,
          runtimeMode: command.runtimeMode,
          interactionMode: command.interactionMode,
          branch: command.branch,
          worktreePath: command.worktreePath,
          createdAt: command.createdAt,
          updatedAt: command.createdAt,
        },
      };
      if (sideChatParent === null) {
        return createdEvent;
      }
      // The parent link rides the same handoff activity a spin-off records, in
      // the same decision, so no reader ever sees the thread without it.
      const crypto = yield* Crypto.Crypto;
      const activityId = EventId.make(yield* crypto.randomUUIDv4);
      const sideChatLinkEvent: Omit<OrchestrationEvent, "sequence"> = {
        ...(yield* withEventBase({
          aggregateKind: "thread",
          aggregateId: command.threadId,
          occurredAt: command.createdAt,
          commandId: command.commandId,
        })),
        type: "thread.activity-appended",
        payload: {
          threadId: command.threadId,
          activity: buildHandoffActivity({
            id: activityId,
            handoff: {
              direction: "sideChatOf",
              counterpartThreadId: sideChatParent.id,
              counterpartTitle: sideChatParent.title,
              followupId: null,
              createdAt: command.createdAt,
            },
            createdAt: command.createdAt,
          }),
        },
      };
      return [createdEvent, sideChatLinkEvent];
    }

    case "thread.delete": {
      yield* requireThread({
        readModel,
        command,
        threadId: command.threadId,
      });
      const occurredAt = yield* nowIso;
      const events: PlannedOrchestrationEvent[] = [];
      // Side chats go with their conversation, in the same decision.
      for (const threadId of [
        command.threadId,
        ...listSideChatsOf(readModel, command.threadId).map((thread) => thread.id),
      ]) {
        events.push({
          ...(yield* withEventBase({
            aggregateKind: "thread",
            aggregateId: threadId,
            occurredAt,
            commandId: command.commandId,
          })),
          type: "thread.deleted",
          payload: { threadId, deletedAt: occurredAt },
        });
      }
      return events.length === 1 ? events[0]! : events;
    }

    case "thread.archive": {
      yield* requireThreadNotArchived({
        readModel,
        command,
        threadId: command.threadId,
      });
      const occurredAt = yield* nowIso;
      const events: PlannedOrchestrationEvent[] = [];
      for (const threadId of [
        command.threadId,
        ...listSideChatsOf(readModel, command.threadId)
          .filter((thread) => thread.archivedAt === null)
          .map((thread) => thread.id),
      ]) {
        events.push({
          ...(yield* withEventBase({
            aggregateKind: "thread",
            aggregateId: threadId,
            occurredAt,
            commandId: command.commandId,
          })),
          type: "thread.archived",
          payload: { threadId, archivedAt: occurredAt, updatedAt: occurredAt },
        });
      }
      return events.length === 1 ? events[0]! : events;
    }

    case "thread.unarchive": {
      yield* requireThreadArchived({
        readModel,
        command,
        threadId: command.threadId,
      });
      const occurredAt = yield* nowIso;
      const events: PlannedOrchestrationEvent[] = [];
      // Bringing a conversation back brings back the side chats beside it.
      for (const threadId of [
        command.threadId,
        ...listSideChatsOf(readModel, command.threadId)
          .filter((thread) => thread.archivedAt !== null)
          .map((thread) => thread.id),
      ]) {
        events.push({
          ...(yield* withEventBase({
            aggregateKind: "thread",
            aggregateId: threadId,
            occurredAt,
            commandId: command.commandId,
          })),
          type: "thread.unarchived",
          payload: { threadId, updatedAt: occurredAt },
        });
      }
      return events.length === 1 ? events[0]! : events;
    }

    case "thread.pin": {
      // Require only that the thread exists (no not-pinned invariant) so the
      // one-time localStorage migration is safe to re-run: re-pinning an
      // already-pinned thread is harmless (pin-ness is idempotent; only the
      // pinnedAt timestamp — and thus Pins ordering — refreshes).
      yield* requireThread({
        readModel,
        command,
        threadId: command.threadId,
      });
      const occurredAt = yield* nowIso;
      return {
        ...(yield* withEventBase({
          aggregateKind: "thread",
          aggregateId: command.threadId,
          occurredAt,
          commandId: command.commandId,
        })),
        type: "thread.pinned",
        payload: {
          threadId: command.threadId,
          pinnedAt: occurredAt,
          updatedAt: occurredAt,
        },
      };
    }

    case "thread.unpin": {
      yield* requireThread({
        readModel,
        command,
        threadId: command.threadId,
      });
      const occurredAt = yield* nowIso;
      return {
        ...(yield* withEventBase({
          aggregateKind: "thread",
          aggregateId: command.threadId,
          occurredAt,
          commandId: command.commandId,
        })),
        type: "thread.unpinned",
        payload: {
          threadId: command.threadId,
          updatedAt: occurredAt,
        },
      };
    }

    case "thread.mark-done": {
      // Existence only, no not-already-done invariant: re-stamping is harmless
      // (only the doneAt timestamp moves) and refusing it would turn a
      // double-click, or a retry after a dropped ack, into a visible error.
      yield* requireThread({
        readModel,
        command,
        threadId: command.threadId,
      });
      const occurredAt = yield* nowIso;
      return {
        ...(yield* withEventBase({
          aggregateKind: "thread",
          aggregateId: command.threadId,
          occurredAt,
          commandId: command.commandId,
        })),
        type: "thread.marked-done",
        payload: {
          threadId: command.threadId,
          doneAt: occurredAt,
          updatedAt: occurredAt,
        },
      };
    }

    case "thread.unmark-done": {
      yield* requireThread({
        readModel,
        command,
        threadId: command.threadId,
      });
      const occurredAt = yield* nowIso;
      return {
        ...(yield* withEventBase({
          aggregateKind: "thread",
          aggregateId: command.threadId,
          occurredAt,
          commandId: command.commandId,
        })),
        type: "thread.unmarked-done",
        payload: {
          threadId: command.threadId,
          updatedAt: occurredAt,
        },
      };
    }

    case "thread.attention.set": {
      // No invariant on the previous verdict: an agent re-stating "needs you"
      // with a new reason, or the user dismissing a flag that already cleared,
      // must both succeed silently.
      const thread = yield* requireThread({
        readModel,
        command,
        threadId: command.threadId,
      });
      const occurredAt = yield* nowIso;
      // The agent saying it is blocked on the user ends a snooze.
      const wakeEvents =
        command.attention?.state === "needs_you"
          ? yield* wakeSnoozedThreadOnActivity({
              thread,
              commandId: command.commandId,
              occurredAt,
            })
          : [];
      const attentionEvent: PlannedOrchestrationEvent = {
        ...(yield* withEventBase({
          aggregateKind: "thread",
          aggregateId: command.threadId,
          occurredAt,
          commandId: command.commandId,
        })),
        type: "thread.attention-set",
        payload: {
          threadId: command.threadId,
          attention: command.attention,
          updatedAt: occurredAt,
        },
      };
      return [...wakeEvents, attentionEvent];
    }

    case "thread.snooze": {
      yield* requireThreadNotArchived({
        readModel,
        command,
        threadId: command.threadId,
      });
      const occurredAt = yield* nowIso;
      // A wake time already passed would hide the thread and wake it in the
      // same breath. The negated comparison also rejects an unparseable time:
      // NaN fails every comparison, and an unreadable wake time must never
      // persist, because nothing would ever wake it.
      if (!(Date.parse(command.snoozedUntil) > Date.parse(occurredAt))) {
        return yield* new OrchestrationCommandInvariantError({
          commandType: command.type,
          detail: `Thread '${command.threadId}' cannot be snoozed until ${command.snoozedUntil}: that time is not in the future.`,
        });
      }
      return {
        ...(yield* withEventBase({
          aggregateKind: "thread",
          aggregateId: command.threadId,
          occurredAt,
          commandId: command.commandId,
        })),
        type: "thread.snoozed",
        payload: {
          threadId: command.threadId,
          snoozedUntil: command.snoozedUntil,
          snoozedAt: occurredAt,
          updatedAt: occurredAt,
        },
      };
    }

    case "thread.unsnooze": {
      const thread = yield* requireThread({
        readModel,
        command,
        threadId: command.threadId,
      });
      const occurredAt = yield* nowIso;
      // Idempotent: waking a thread that is already awake (a double click, two
      // devices) re-states its current wake stamp instead of failing, and does
      // not lift it to the top a second time.
      const isSnoozed = thread.snoozedUntil != null;
      return {
        ...(yield* withEventBase({
          aggregateKind: "thread",
          aggregateId: command.threadId,
          occurredAt,
          commandId: command.commandId,
        })),
        type: "thread.unsnoozed",
        payload: {
          threadId: command.threadId,
          reason: "user",
          wokeAt: isSnoozed ? occurredAt : (thread.snoozeWokeAt ?? null),
          updatedAt: isSnoozed ? occurredAt : thread.updatedAt,
        },
      };
    }

    case "thread.snooze.expire": {
      const thread = yield* requireThread({
        readModel,
        command,
        threadId: command.threadId,
      });
      // The timer was scheduled for one particular snooze. If the user has
      // since woken it, or re-snoozed it to another time, this firing is stale.
      if (
        thread.snoozedUntil == null ||
        Date.parse(thread.snoozedUntil) !== Date.parse(command.snoozedUntil)
      ) {
        return yield* new OrchestrationCommandInvariantError({
          commandType: command.type,
          detail: `Thread '${command.threadId}' is no longer snoozed until ${command.snoozedUntil}.`,
        });
      }
      const occurredAt = yield* nowIso;
      if (Date.parse(thread.snoozedUntil) > Date.parse(occurredAt)) {
        return yield* new OrchestrationCommandInvariantError({
          commandType: command.type,
          detail: `Thread '${command.threadId}' is snoozed until ${thread.snoozedUntil}, which has not passed yet.`,
        });
      }
      return {
        ...(yield* withEventBase({
          aggregateKind: "thread",
          aggregateId: command.threadId,
          occurredAt,
          commandId: command.commandId,
        })),
        type: "thread.unsnoozed",
        payload: {
          threadId: command.threadId,
          reason: "timer",
          wokeAt: occurredAt,
          updatedAt: occurredAt,
        },
      };
    }

    case "thread.meta.update": {
      yield* requireThread({
        readModel,
        command,
        threadId: command.threadId,
      });
      const occurredAt = yield* nowIso;
      return {
        ...(yield* withEventBase({
          aggregateKind: "thread",
          aggregateId: command.threadId,
          occurredAt,
          commandId: command.commandId,
        })),
        type: "thread.meta-updated",
        payload: {
          threadId: command.threadId,
          ...(command.title !== undefined ? { title: command.title } : {}),
          ...(command.modelSelection !== undefined
            ? { modelSelection: command.modelSelection }
            : {}),
          ...(command.branch !== undefined ? { branch: command.branch } : {}),
          ...(command.worktreePath !== undefined ? { worktreePath: command.worktreePath } : {}),
          ...(command.goal !== undefined ? { goal: command.goal } : {}),
          ...(command.tags !== undefined ? { tags: command.tags } : {}),
          updatedAt: occurredAt,
        },
      };
    }

    case "thread.runtime-mode.set": {
      yield* requireThread({
        readModel,
        command,
        threadId: command.threadId,
      });
      const occurredAt = yield* nowIso;
      return {
        ...(yield* withEventBase({
          aggregateKind: "thread",
          aggregateId: command.threadId,
          occurredAt,
          commandId: command.commandId,
        })),
        type: "thread.runtime-mode-set",
        payload: {
          threadId: command.threadId,
          runtimeMode: command.runtimeMode,
          updatedAt: occurredAt,
        },
      };
    }

    case "thread.interaction-mode.set": {
      yield* requireThread({
        readModel,
        command,
        threadId: command.threadId,
      });
      const occurredAt = yield* nowIso;
      return {
        ...(yield* withEventBase({
          aggregateKind: "thread",
          aggregateId: command.threadId,
          occurredAt,
          commandId: command.commandId,
        })),
        type: "thread.interaction-mode-set",
        payload: {
          threadId: command.threadId,
          interactionMode: command.interactionMode,
          updatedAt: occurredAt,
        },
      };
    }

    case "thread.turn.start": {
      const targetThread = yield* requireThread({
        readModel,
        command,
        threadId: command.threadId,
      });
      const sourceProposedPlan = command.sourceProposedPlan;
      const sourceThread = sourceProposedPlan
        ? yield* requireThread({
            readModel,
            command,
            threadId: sourceProposedPlan.threadId,
          })
        : null;
      const sourcePlan =
        sourceProposedPlan && sourceThread
          ? sourceThread.proposedPlans.find((entry) => entry.id === sourceProposedPlan.planId)
          : null;
      if (sourceProposedPlan && !sourcePlan) {
        return yield* new OrchestrationCommandInvariantError({
          commandType: command.type,
          detail: `Proposed plan '${sourceProposedPlan.planId}' does not exist on thread '${sourceProposedPlan.threadId}'.`,
        });
      }
      if (sourceThread && sourceThread.projectId !== targetThread.projectId) {
        return yield* new OrchestrationCommandInvariantError({
          commandType: command.type,
          detail: `Proposed plan '${sourceProposedPlan?.planId}' belongs to thread '${sourceThread.id}' in a different project.`,
        });
      }
      const userMessageEvent: Omit<OrchestrationEvent, "sequence"> = {
        ...(yield* withEventBase({
          aggregateKind: "thread",
          aggregateId: command.threadId,
          occurredAt: command.createdAt,
          commandId: command.commandId,
        })),
        type: "thread.message-sent",
        payload: {
          threadId: command.threadId,
          messageId: command.message.messageId,
          role: "user",
          text: command.message.text,
          attachments: command.message.attachments,
          turnId: null,
          replyToMessageId: command.message.replyToMessageId ?? null,
          streaming: false,
          createdAt: command.createdAt,
          updatedAt: command.createdAt,
        },
      };
      const turnStartRequestedEvent: Omit<OrchestrationEvent, "sequence"> = {
        ...(yield* withEventBase({
          aggregateKind: "thread",
          aggregateId: command.threadId,
          occurredAt: command.createdAt,
          commandId: command.commandId,
        })),
        causationEventId: userMessageEvent.eventId,
        type: "thread.turn-start-requested",
        payload: {
          threadId: command.threadId,
          messageId: command.message.messageId,
          ...(command.modelSelection !== undefined
            ? { modelSelection: command.modelSelection }
            : {}),
          ...(command.titleSeed !== undefined ? { titleSeed: command.titleSeed } : {}),
          runtimeMode: targetThread.runtimeMode,
          interactionMode: targetThread.interactionMode,
          ...(sourceProposedPlan !== undefined ? { sourceProposedPlan } : {}),
          createdAt: command.createdAt,
        },
      };
      // Writing into a snoozed conversation is picking it back up.
      const wakeEvents = yield* wakeSnoozedThreadOnActivity({
        thread: targetThread,
        commandId: command.commandId,
        occurredAt: command.createdAt,
      });
      return [...wakeEvents, userMessageEvent, turnStartRequestedEvent];
    }

    case "thread.turn.interrupt": {
      yield* requireThread({
        readModel,
        command,
        threadId: command.threadId,
      });
      return {
        ...(yield* withEventBase({
          aggregateKind: "thread",
          aggregateId: command.threadId,
          occurredAt: command.createdAt,
          commandId: command.commandId,
        })),
        type: "thread.turn-interrupt-requested",
        payload: {
          threadId: command.threadId,
          ...(command.turnId !== undefined ? { turnId: command.turnId } : {}),
          createdAt: command.createdAt,
        },
      };
    }

    case "thread.approval.respond": {
      yield* requireThread({
        readModel,
        command,
        threadId: command.threadId,
      });
      return {
        ...(yield* withEventBase({
          aggregateKind: "thread",
          aggregateId: command.threadId,
          occurredAt: command.createdAt,
          commandId: command.commandId,
          metadata: {
            requestId: command.requestId,
          },
        })),
        type: "thread.approval-response-requested",
        payload: {
          threadId: command.threadId,
          requestId: command.requestId,
          decision: command.decision,
          createdAt: command.createdAt,
        },
      };
    }

    case "thread.user-input.dismiss": {
      const thread = yield* requireThread({ readModel, command, threadId: command.threadId });
      const open = openAsyncQuestions(questionActivities ?? thread.activities);
      const createdAt = yield* nowIso;
      const events: PlannedOrchestrationEvent[] = [];
      for (const requestId of new Set(command.requestIds)) {
        const pending = open.get(requestId);
        if (!pending) continue;
        const subject = pending.questions[0]?.question.trim().slice(0, 120);
        const outcome = command.withdrawn ? "Question withdrawn" : "Question cancelled";
        const base = yield* withEventBase({
          aggregateKind: "thread",
          aggregateId: thread.id,
          occurredAt: createdAt,
          commandId: command.commandId,
          metadata: { requestId },
        });
        events.push({
          ...base,
          type: "thread.activity-appended",
          payload: {
            threadId: thread.id,
            activity: {
              id: base.eventId,
              kind: "user-input.resolved",
              tone: "info",
              summary: subject ? outcome + " - " + subject : outcome,
              payload: {
                requestId,
                dismissed: true,
                ...(command.withdrawn ? { withdrawn: true } : {}),
              },
              turnId: null,
              createdAt,
            },
          },
        });
      }
      if (!events.length)
        return yield* new OrchestrationCommandInvariantError({
          commandType: command.type,
          detail: "These questions are no longer pending or require a live response.",
        });
      return events;
    }

    case "thread.user-input.respond": {
      yield* requireThread({
        readModel,
        command,
        threadId: command.threadId,
      });
      return {
        ...(yield* withEventBase({
          aggregateKind: "thread",
          aggregateId: command.threadId,
          occurredAt: command.createdAt,
          commandId: command.commandId,
          metadata: {
            requestId: command.requestId,
          },
        })),
        type: "thread.user-input-response-requested",
        payload: {
          threadId: command.threadId,
          requestId: command.requestId,
          answers: command.answers,
          createdAt: command.createdAt,
        },
      };
    }

    case "thread.checkpoint.revert": {
      yield* requireThread({
        readModel,
        command,
        threadId: command.threadId,
      });
      return {
        ...(yield* withEventBase({
          aggregateKind: "thread",
          aggregateId: command.threadId,
          occurredAt: command.createdAt,
          commandId: command.commandId,
        })),
        type: "thread.checkpoint-revert-requested",
        payload: {
          threadId: command.threadId,
          turnCount: command.turnCount,
          createdAt: command.createdAt,
        },
      };
    }

    case "thread.session.stop": {
      yield* requireThread({
        readModel,
        command,
        threadId: command.threadId,
      });
      return {
        ...(yield* withEventBase({
          aggregateKind: "thread",
          aggregateId: command.threadId,
          occurredAt: command.createdAt,
          commandId: command.commandId,
        })),
        type: "thread.session-stop-requested",
        payload: {
          threadId: command.threadId,
          createdAt: command.createdAt,
        },
      };
    }

    case "thread.session.set": {
      yield* requireThread({
        readModel,
        command,
        threadId: command.threadId,
      });
      return {
        ...(yield* withEventBase({
          aggregateKind: "thread",
          aggregateId: command.threadId,
          occurredAt: command.createdAt,
          commandId: command.commandId,
          metadata: {},
        })),
        type: "thread.session-set",
        payload: {
          threadId: command.threadId,
          session: command.session,
        },
      };
    }

    case "thread.message.assistant.delta": {
      yield* requireThread({
        readModel,
        command,
        threadId: command.threadId,
      });
      return {
        ...(yield* withEventBase({
          aggregateKind: "thread",
          aggregateId: command.threadId,
          occurredAt: command.createdAt,
          commandId: command.commandId,
        })),
        type: "thread.message-sent",
        payload: {
          threadId: command.threadId,
          messageId: command.messageId,
          role: "assistant",
          text: command.delta,
          turnId: command.turnId ?? null,
          replyToMessageId: null,
          streaming: true,
          createdAt: command.createdAt,
          updatedAt: command.createdAt,
        },
      };
    }

    case "thread.message.assistant.complete": {
      const thread = yield* requireThread({
        readModel,
        command,
        threadId: command.threadId,
      });
      // A finished agent message is new information the user should see, so
      // it ends a snooze. Waking on completion rather than on the first
      // streamed fragment fires once per message, never mid-sentence.
      const wakeEvents = yield* wakeSnoozedThreadOnActivity({
        thread,
        commandId: command.commandId,
        occurredAt: command.createdAt,
      });
      const messageEvent: PlannedOrchestrationEvent = {
        ...(yield* withEventBase({
          aggregateKind: "thread",
          aggregateId: command.threadId,
          occurredAt: command.createdAt,
          commandId: command.commandId,
        })),
        type: "thread.message-sent",
        payload: {
          threadId: command.threadId,
          messageId: command.messageId,
          role: "assistant",
          text: "",
          turnId: command.turnId ?? null,
          replyToMessageId: null,
          streaming: false,
          createdAt: command.createdAt,
          updatedAt: command.createdAt,
        },
      };
      return [...wakeEvents, messageEvent];
    }

    case "thread.message.retract": {
      yield* requireThread({
        readModel,
        command,
        threadId: command.threadId,
      });
      return {
        ...(yield* withEventBase({
          aggregateKind: "thread",
          aggregateId: command.threadId,
          occurredAt: command.createdAt,
          commandId: command.commandId,
        })),
        type: "thread.message-retracted",
        payload: {
          threadId: command.threadId,
          messageId: command.messageId,
          turnId: command.turnId ?? null,
          retractedAt: command.createdAt,
        },
      };
    }

    case "thread.proposed-plan.upsert": {
      yield* requireThread({
        readModel,
        command,
        threadId: command.threadId,
      });
      return {
        ...(yield* withEventBase({
          aggregateKind: "thread",
          aggregateId: command.threadId,
          occurredAt: command.createdAt,
          commandId: command.commandId,
        })),
        type: "thread.proposed-plan-upserted",
        payload: {
          threadId: command.threadId,
          proposedPlan: command.proposedPlan,
        },
      };
    }

    case "thread.followup.upsert": {
      yield* requireThread({
        readModel,
        command,
        threadId: command.threadId,
      });
      // Follow-ups ride the activity log: each create/update appends a new
      // activity carrying the full follow-up, and the latest per id wins.
      const crypto = yield* Crypto.Crypto;
      const activityId = EventId.make(yield* crypto.randomUUIDv4);
      return {
        ...(yield* withEventBase({
          aggregateKind: "thread",
          aggregateId: command.threadId,
          occurredAt: command.createdAt,
          commandId: command.commandId,
        })),
        type: "thread.activity-appended",
        payload: {
          threadId: command.threadId,
          activity: buildFollowupActivity({
            id: activityId,
            followup: command.followup,
            createdAt: command.createdAt,
          }),
        },
      };
    }

    case "thread.handoff.record": {
      yield* requireThread({
        readModel,
        command,
        threadId: command.threadId,
      });
      // The counterpart is validated too, not just the thread being written to.
      // A handoff's entire purpose is to render a link the user will click, so
      // recording one that points at a thread that never existed (or has since
      // been deleted) would bake a dead link into the transcript permanently.
      yield* requireThread({
        readModel,
        command,
        threadId: command.handoff.counterpartThreadId,
      });
      // Like follow-ups, handoffs ride the activity log — one activity per side
      // of the link, latest per direction wins.
      const crypto = yield* Crypto.Crypto;
      const activityId = EventId.make(yield* crypto.randomUUIDv4);
      return {
        ...(yield* withEventBase({
          aggregateKind: "thread",
          aggregateId: command.threadId,
          occurredAt: command.createdAt,
          commandId: command.commandId,
        })),
        type: "thread.activity-appended",
        payload: {
          threadId: command.threadId,
          activity: buildHandoffActivity({
            id: activityId,
            handoff: command.handoff,
            createdAt: command.createdAt,
          }),
        },
      };
    }

    case "thread.turn.diff.complete": {
      yield* requireThread({
        readModel,
        command,
        threadId: command.threadId,
      });
      return {
        ...(yield* withEventBase({
          aggregateKind: "thread",
          aggregateId: command.threadId,
          occurredAt: command.createdAt,
          commandId: command.commandId,
        })),
        type: "thread.turn-diff-completed",
        payload: {
          threadId: command.threadId,
          turnId: command.turnId,
          checkpointTurnCount: command.checkpointTurnCount,
          checkpointRef: command.checkpointRef,
          status: command.status,
          files: command.files,
          assistantMessageId: command.assistantMessageId ?? null,
          completedAt: command.completedAt,
        },
      };
    }

    case "thread.revert.complete": {
      yield* requireThread({
        readModel,
        command,
        threadId: command.threadId,
      });
      return {
        ...(yield* withEventBase({
          aggregateKind: "thread",
          aggregateId: command.threadId,
          occurredAt: command.createdAt,
          commandId: command.commandId,
        })),
        type: "thread.reverted",
        payload: {
          threadId: command.threadId,
          turnCount: command.turnCount,
        },
      };
    }

    case "thread.activity.append": {
      const thread = yield* requireThread({
        readModel,
        command,
        threadId: command.threadId,
      });
      const activity = repeatedAsyncQuestion(
        command.activity,
        questionActivities ?? thread.activities,
      )
        ? {
            ...command.activity,
            kind: "user-input.duplicate",
            summary: "Repeated question already pending",
            payload: {},
          }
        : command.activity;
      // An approval or a question is the agent blocked on the user; hiding it
      // behind a snooze would stall the work until the wake time.
      const wakeEvents = SNOOZE_WAKING_ACTIVITY_KINDS.has(activity.kind)
        ? yield* wakeSnoozedThreadOnActivity({
            thread,
            commandId: command.commandId,
            occurredAt: command.createdAt,
          })
        : [];
      const requestId =
        typeof activity.payload === "object" &&
        activity.payload !== null &&
        "requestId" in activity.payload &&
        typeof (activity.payload as { requestId?: unknown }).requestId === "string"
          ? ((activity.payload as { requestId: string })
              .requestId as OrchestrationEvent["metadata"]["requestId"])
          : undefined;
      const activityEvent: PlannedOrchestrationEvent = {
        ...(yield* withEventBase({
          aggregateKind: "thread",
          aggregateId: command.threadId,
          occurredAt: command.createdAt,
          commandId: command.commandId,
          ...(requestId !== undefined ? { metadata: { requestId } } : {}),
        })),
        type: "thread.activity-appended",
        payload: {
          threadId: command.threadId,
          activity: activity,
        },
      };
      return wakeEvents.length === 0 ? activityEvent : [...wakeEvents, activityEvent];
    }

    default: {
      command satisfies never;
      const fallback = command as never as { type: string };
      return yield* new OrchestrationCommandInvariantError({
        commandType: fallback.type,
        detail: `Unknown command type: ${fallback.type}`,
      });
    }
  }
});
