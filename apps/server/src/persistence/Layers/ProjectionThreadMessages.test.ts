import { MessageId, ThreadId } from "@t3tools/contracts";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { ProjectionThreadMessageRepository } from "../Services/ProjectionThreadMessages.ts";
import { ProjectionThreadMessageRepositoryLive } from "./ProjectionThreadMessages.ts";
import { SqlitePersistenceMemory } from "./Sqlite.ts";

const layer = it.layer(
  ProjectionThreadMessageRepositoryLive.pipe(Layer.provideMerge(SqlitePersistenceMemory)),
);

layer("ProjectionThreadMessageRepository", (it) => {
  it.effect(
    "appends only deltas, preserves reply metadata and allows an authoritative final message",
    () =>
      Effect.gen(function* () {
        const repository = yield* ProjectionThreadMessageRepository;
        const threadId = ThreadId.make("stream");
        const messageId = MessageId.make("stream-answer");
        const replyToMessageId = MessageId.make("anchor");
        const attachments = [
          {
            type: "image" as const,
            id: "stream-image",
            name: "img.png",
            mimeType: "image/png",
            sizeBytes: 6,
          },
        ];
        const start = "2026-12-01T00:00:00.000Z";
        const later = "2026-12-01T00:01:00.000Z";
        const row = {
          threadId,
          messageId,
          turnId: null,
          role: "assistant" as const,
          replyToMessageId: null,
          isStreaming: true,
          createdAt: later,
          updatedAt: later,
        };
        yield* repository.applyMessage({
          ...row,
          replyToMessageId,
          attachments,
          text: "Hé",
          createdAt: start,
          updatedAt: start,
        });
        yield* repository.applyMessage({ ...row, text: "llo 👋" });
        const accumulated = {
          ...row,
          replyToMessageId,
          attachments,
          createdAt: start,
          text: "Héllo 👋",
        };
        assert.deepEqual(yield* repository.listByThreadId({ threadId }), [accumulated]);
        yield* repository.applyMessage({ ...row, text: "", isStreaming: false });
        assert.deepEqual(yield* repository.listByThreadId({ threadId }), [
          { ...accumulated, isStreaming: false },
        ]);
        yield* repository.applyMessage({
          ...row,
          text: "Final",
          isStreaming: false,
          attachments: [],
        });
        assert.deepEqual(yield* repository.listByThreadId({ threadId }), [
          { ...accumulated, isStreaming: false, text: "Final", attachments: [] },
        ]);
        // Restoring a full streaming row must not append its text a second time.
        yield* repository.upsert({ ...row, text: "Restored" });
        assert.deepEqual(yield* repository.listByThreadId({ threadId }), [
          { ...row, text: "Restored", attachments: [] },
        ]);
      }),
  );

  it.effect("preserves existing attachments when upsert omits attachments", () =>
    Effect.gen(function* () {
      const repository = yield* ProjectionThreadMessageRepository;
      const threadId = ThreadId.make("thread-preserve-attachments");
      const messageId = MessageId.make("message-preserve-attachments");
      const createdAt = "2026-02-28T19:00:00.000Z";
      const updatedAt = "2026-02-28T19:00:01.000Z";
      const persistedAttachments = [
        {
          type: "image" as const,
          id: "thread-preserve-attachments-att-1",
          name: "example.png",
          mimeType: "image/png",
          sizeBytes: 5,
        },
      ];

      yield* repository.upsert({
        messageId,
        threadId,
        turnId: null,
        role: "user",
        text: "initial",
        attachments: persistedAttachments,
        replyToMessageId: null,
        isStreaming: false,
        createdAt,
        updatedAt,
      });

      yield* repository.upsert({
        messageId,
        threadId,
        turnId: null,
        role: "user",
        text: "updated",
        replyToMessageId: null,
        isStreaming: false,
        createdAt,
        updatedAt: "2026-02-28T19:00:02.000Z",
      });

      const rows = yield* repository.listByThreadId({ threadId });
      assert.equal(rows.length, 1);
      assert.equal(rows[0]?.text, "updated");
      assert.deepEqual(rows[0]?.attachments, persistedAttachments);

      const rowById = yield* repository.getByMessageId({ messageId });
      assert.equal(rowById._tag, "Some");
      if (rowById._tag === "Some") {
        assert.equal(rowById.value.text, "updated");
        assert.deepEqual(rowById.value.attachments, persistedAttachments);
      }
    }),
  );

  it.effect("allows explicit attachment clearing with an empty array", () =>
    Effect.gen(function* () {
      const repository = yield* ProjectionThreadMessageRepository;
      const threadId = ThreadId.make("thread-clear-attachments");
      const messageId = MessageId.make("message-clear-attachments");
      const createdAt = "2026-02-28T19:10:00.000Z";

      yield* repository.upsert({
        messageId,
        threadId,
        turnId: null,
        role: "assistant",
        text: "with attachment",
        attachments: [
          {
            type: "image",
            id: "thread-clear-attachments-att-1",
            name: "example.png",
            mimeType: "image/png",
            sizeBytes: 5,
          },
        ],
        replyToMessageId: null,
        isStreaming: false,
        createdAt,
        updatedAt: "2026-02-28T19:10:01.000Z",
      });

      yield* repository.upsert({
        messageId,
        threadId,
        turnId: null,
        role: "assistant",
        text: "cleared",
        attachments: [],
        replyToMessageId: null,
        isStreaming: false,
        createdAt,
        updatedAt: "2026-02-28T19:10:02.000Z",
      });

      const rows = yield* repository.listByThreadId({ threadId });
      assert.equal(rows.length, 1);
      assert.equal(rows[0]?.text, "cleared");
      assert.deepEqual(rows[0]?.attachments, []);
    }),
  );
  it.effect("round-trips the side-thread anchor", () =>
    Effect.gen(function* () {
      const repository = yield* ProjectionThreadMessageRepository;
      const threadId = ThreadId.make("thread-reply-anchor");
      const anchorId = MessageId.make("message-anchor");
      const replyId = MessageId.make("message-reply");
      const createdAt = "2026-08-19T09:00:00.000Z";

      yield* repository.upsert({
        messageId: anchorId,
        threadId,
        turnId: null,
        role: "assistant",
        text: "Three things happened.",
        replyToMessageId: null,
        isStreaming: false,
        createdAt,
        updatedAt: createdAt,
      });
      yield* repository.upsert({
        messageId: replyId,
        threadId,
        turnId: null,
        role: "user",
        text: "About the second one…",
        replyToMessageId: anchorId,
        isStreaming: false,
        createdAt: "2026-08-19T09:01:00.000Z",
        updatedAt: "2026-08-19T09:01:00.000Z",
      });

      const rows = yield* repository.listByThreadId({ threadId });
      assert.equal(rows.length, 2);
      assert.equal(rows[0]?.replyToMessageId, null);
      assert.equal(rows[1]?.replyToMessageId, anchorId);
    }),
  );
});
