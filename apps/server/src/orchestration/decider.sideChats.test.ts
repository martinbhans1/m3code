import {
  CommandId,
  DEFAULT_PROVIDER_INTERACTION_MODE,
  EventId,
  ProjectId,
  ThreadId,
  type OrchestrationCommand,
  type OrchestrationEvent,
  type OrchestrationReadModel,
  ProviderInstanceId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";

import { decideOrchestrationCommand } from "./decider.ts";
import { createEmptyReadModel, projectEvent } from "./projector.ts";

const NOW = "2026-01-01T00:00:00.000Z";
const projectId = ProjectId.make("project-side-chats");
const parentId = ThreadId.make("thread-parent");
const sideChatId = ThreadId.make("thread-side-chat");
const otherId = ThreadId.make("thread-other");

type PlannedEvent = Omit<OrchestrationEvent, "sequence">;

let sequence = 0;
const decideAndApply = (readModel: OrchestrationReadModel, command: OrchestrationCommand) =>
  Effect.gen(function* () {
    const decided = yield* decideOrchestrationCommand({ command, readModel });
    const events: ReadonlyArray<PlannedEvent> = Array.isArray(decided) ? decided : [decided];
    let next = readModel;
    for (const event of events) {
      sequence += 1;
      next = yield* projectEvent(next, { ...event, sequence } as OrchestrationEvent);
    }
    return { events, readModel: next };
  });

const createThread = (threadId: ThreadId, extra: { sideChatOf?: ThreadId } = {}) =>
  ({
    type: "thread.create",
    commandId: CommandId.make(`cmd-create-${threadId}`),
    threadId,
    projectId,
    title: threadId,
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5-codex" },
    runtimeMode: "approval-required",
    interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
    branch: null,
    worktreePath: null,
    createdAt: NOW,
    ...extra,
  }) satisfies OrchestrationCommand;

const seed = Effect.gen(function* () {
  let readModel = yield* projectEvent(createEmptyReadModel(NOW), {
    sequence: 0,
    eventId: EventId.make("evt-project"),
    aggregateKind: "project",
    aggregateId: projectId,
    type: "project.created",
    occurredAt: NOW,
    commandId: CommandId.make("cmd-project"),
    causationEventId: null,
    correlationId: CommandId.make("cmd-project"),
    metadata: {},
    payload: {
      projectId,
      title: "Side chats",
      workspaceRoot: "/tmp/side-chats",
      defaultModelSelection: null,
      scripts: [],
      createdAt: NOW,
      updatedAt: NOW,
    },
  });
  readModel = (yield* decideAndApply(readModel, createThread(parentId))).readModel;
  readModel = (yield* decideAndApply(readModel, createThread(otherId))).readModel;
  readModel = (yield* decideAndApply(readModel, createThread(sideChatId, { sideChatOf: parentId })))
    .readModel;
  return readModel;
});

const touched = (events: ReadonlyArray<PlannedEvent>) =>
  events.map((event) => `${event.type}:${event.aggregateId}`);

it.layer(NodeServices.layer)("side chats follow their conversation", (it) => {
  it.effect("records the side chat link on the thread itself", () =>
    Effect.gen(function* () {
      const readModel = yield* seed;
      const sideChat = readModel.threads.find((thread) => thread.id === sideChatId);
      expect(sideChat?.sideChat).toBe(true);
      expect(sideChat?.sourceThreadId).toBe(parentId);
    }),
  );

  it.effect("archives and unarchives side chats with their conversation", () =>
    Effect.gen(function* () {
      const seeded = yield* seed;
      const archived = yield* decideAndApply(seeded, {
        type: "thread.archive",
        commandId: CommandId.make("cmd-archive"),
        threadId: parentId,
      });
      expect(touched(archived.events)).toEqual([
        `thread.archived:${parentId}`,
        `thread.archived:${sideChatId}`,
      ]);
      const archivedSideChat = archived.readModel.threads.find((t) => t.id === sideChatId);
      expect(archivedSideChat?.archivedAt).not.toBeNull();
      expect(archived.readModel.threads.find((t) => t.id === otherId)?.archivedAt).toBeNull();

      const unarchived = yield* decideAndApply(archived.readModel, {
        type: "thread.unarchive",
        commandId: CommandId.make("cmd-unarchive"),
        threadId: parentId,
      });
      expect(touched(unarchived.events)).toEqual([
        `thread.unarchived:${parentId}`,
        `thread.unarchived:${sideChatId}`,
      ]);
      expect(unarchived.readModel.threads.find((t) => t.id === sideChatId)?.archivedAt).toBeNull();
    }),
  );

  it.effect("deletes side chats with their conversation, and only theirs", () =>
    Effect.gen(function* () {
      const seeded = yield* seed;
      const deleted = yield* decideAndApply(seeded, {
        type: "thread.delete",
        commandId: CommandId.make("cmd-delete"),
        threadId: parentId,
      });
      expect(touched(deleted.events)).toEqual([
        `thread.deleted:${parentId}`,
        `thread.deleted:${sideChatId}`,
      ]);
      expect(deleted.readModel.threads.find((t) => t.id === otherId)?.deletedAt).toBeNull();
    }),
  );

  it.effect("deletes each side chat once when the whole project goes", () =>
    Effect.gen(function* () {
      const seeded = yield* seed;
      const deleted = yield* decideAndApply(seeded, {
        type: "project.delete",
        commandId: CommandId.make("cmd-project-delete"),
        projectId,
        force: true,
      });
      expect(touched(deleted.events).toSorted()).toEqual(
        [
          `project.deleted:${projectId}`,
          `thread.deleted:${otherId}`,
          `thread.deleted:${parentId}`,
          `thread.deleted:${sideChatId}`,
        ].toSorted(),
      );
    }),
  );

  it.effect("archiving a side chat on its own leaves its conversation alone", () =>
    Effect.gen(function* () {
      const seeded = yield* seed;
      const archived = yield* decideAndApply(seeded, {
        type: "thread.archive",
        commandId: CommandId.make("cmd-archive-side"),
        threadId: sideChatId,
      });
      expect(touched(archived.events)).toEqual([`thread.archived:${sideChatId}`]);
    }),
  );
});
