import { IDLE_COMPACTION_ID_PREFIX } from "@t3tools/shared/idleCompaction";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import * as SqlSchema from "effect/unstable/sql/SqlSchema";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Struct from "effect/Struct";
import { ChatAttachment } from "@t3tools/contracts";

import { toPersistenceSqlError } from "../Errors.ts";
import {
  GetProjectionThreadMessageInput,
  ProjectionThreadMessageRepository,
  type ProjectionThreadMessageRepositoryShape,
  DeleteProjectionThreadMessagesInput,
  ListProjectionThreadMessagesInput,
  ProjectionThreadMessage,
} from "../Services/ProjectionThreadMessages.ts";

const ProjectionThreadMessageDbRowSchema = ProjectionThreadMessage.mapFields(
  Struct.assign({
    isStreaming: Schema.Number,
    attachments: Schema.NullOr(Schema.fromJsonString(Schema.Array(ChatAttachment))),
  }),
);

function toProjectionThreadMessage(
  row: Schema.Schema.Type<typeof ProjectionThreadMessageDbRowSchema>,
): ProjectionThreadMessage {
  return {
    messageId: row.messageId,
    threadId: row.threadId,
    turnId: row.turnId,
    role: row.role,
    text: row.text,
    replyToMessageId: row.replyToMessageId,
    isStreaming: row.isStreaming === 1,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    ...(row.attachments !== null ? { attachments: row.attachments } : {}),
  };
}

const makeProjectionThreadMessageRepository = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  // A replayed event contributes only a fragment. Reverting a conversation,
  // by contrast, restores complete rows, including rows still streaming.
  const makeMessageWrite = (mode: "event" | "snapshot") =>
    SqlSchema.void({
      Request: ProjectionThreadMessage,
      execute: (row) => {
        const nextAttachmentsJson =
          row.attachments !== undefined ? JSON.stringify(row.attachments) : null;
        return sql`
        INSERT INTO projection_thread_messages (
          message_id,
          thread_id,
          turn_id,
          role,
          text,
          attachments_json,
          reply_to_message_id,
          is_streaming,
          created_at,
          updated_at
        )
        VALUES (
          ${row.messageId},
          ${row.threadId},
          ${row.turnId},
          ${row.role},
          ${row.text},
          ${nextAttachmentsJson},
          ${row.replyToMessageId},
          ${row.isStreaming ? 1 : 0},
          ${row.createdAt},
          ${row.updatedAt}
        )
        ON CONFLICT (message_id)
        DO UPDATE SET
          thread_id = excluded.thread_id,
          turn_id = excluded.turn_id,
          role = excluded.role,
          text = ${
            mode === "snapshot"
              ? sql`excluded.text`
              : sql`CASE
            WHEN excluded.is_streaming = 1 THEN projection_thread_messages.text || excluded.text
            WHEN excluded.text = '' THEN projection_thread_messages.text
            ELSE excluded.text
          END`
          },
          attachments_json = COALESCE(
            excluded.attachments_json,
            projection_thread_messages.attachments_json
          ),
          reply_to_message_id = ${
            mode === "snapshot"
              ? sql`excluded.reply_to_message_id`
              : sql`COALESCE(excluded.reply_to_message_id, projection_thread_messages.reply_to_message_id)`
          },
          is_streaming = excluded.is_streaming,
          created_at = ${mode === "snapshot" ? sql`excluded.created_at` : sql`projection_thread_messages.created_at`},
          updated_at = excluded.updated_at
      `;
      },
    });
  const upsertProjectionThreadMessageRow = makeMessageWrite("snapshot");
  const applyMessageRow = makeMessageWrite("event");

  const getProjectionThreadMessageRow = SqlSchema.findOneOption({
    Request: GetProjectionThreadMessageInput,
    Result: ProjectionThreadMessageDbRowSchema,
    execute: ({ messageId }) =>
      sql`
        SELECT
          message_id AS "messageId",
          thread_id AS "threadId",
          turn_id AS "turnId",
          role,
          text,
          attachments_json AS "attachments",
          reply_to_message_id AS "replyToMessageId",
          is_streaming AS "isStreaming",
          created_at AS "createdAt",
          updated_at AS "updatedAt"
        FROM projection_thread_messages
        WHERE message_id = ${messageId}
        LIMIT 1
      `,
  });

  const listProjectionThreadMessageRows = SqlSchema.findAll({
    Request: ListProjectionThreadMessagesInput,
    Result: ProjectionThreadMessageDbRowSchema,
    execute: ({ threadId }) =>
      sql`
        SELECT
          message_id AS "messageId",
          thread_id AS "threadId",
          turn_id AS "turnId",
          role,
          text,
          attachments_json AS "attachments",
          reply_to_message_id AS "replyToMessageId",
          is_streaming AS "isStreaming",
          created_at AS "createdAt",
          updated_at AS "updatedAt"
        FROM projection_thread_messages
        WHERE thread_id = ${threadId}
        ORDER BY created_at ASC, message_id ASC
      `,
  });

  const getLatestUserMessageRow = SqlSchema.findOneOption({
    Request: ListProjectionThreadMessagesInput,
    Result: Schema.Struct({ createdAt: ProjectionThreadMessage.fields.createdAt }),
    execute: ({ threadId }) =>
      sql`
        SELECT created_at AS "createdAt"
        FROM projection_thread_messages
        WHERE thread_id = ${threadId}
          AND role = 'user'
          -- The server's idle /compact is not the user coming back: it must not
          -- lift the thread to the top of the sidebar.
          AND message_id NOT LIKE ${`${IDLE_COMPACTION_ID_PREFIX}%`}
        ORDER BY created_at DESC
        LIMIT 1
      `,
  });

  const deleteProjectionThreadMessageRows = SqlSchema.void({
    Request: DeleteProjectionThreadMessagesInput,
    execute: ({ threadId }) =>
      sql`
        DELETE FROM projection_thread_messages
        WHERE thread_id = ${threadId}
      `,
  });

  const deleteProjectionThreadMessageRow = SqlSchema.void({
    Request: GetProjectionThreadMessageInput,
    execute: ({ messageId }) =>
      sql`
        DELETE FROM projection_thread_messages
        WHERE message_id = ${messageId}
      `,
  });

  const upsert: ProjectionThreadMessageRepositoryShape["upsert"] = (row) =>
    upsertProjectionThreadMessageRow(row).pipe(
      Effect.mapError(toPersistenceSqlError("ProjectionThreadMessageRepository.upsert:query")),
    );

  const applyMessage: ProjectionThreadMessageRepositoryShape["applyMessage"] = (row) =>
    applyMessageRow(row).pipe(
      Effect.mapError(
        toPersistenceSqlError("ProjectionThreadMessageRepository.applyMessage:query"),
      ),
    );

  const getByMessageId: ProjectionThreadMessageRepositoryShape["getByMessageId"] = (input) =>
    getProjectionThreadMessageRow(input).pipe(
      Effect.mapError(
        toPersistenceSqlError("ProjectionThreadMessageRepository.getByMessageId:query"),
      ),
      Effect.map(Option.map(toProjectionThreadMessage)),
    );

  const listByThreadId: ProjectionThreadMessageRepositoryShape["listByThreadId"] = (input) =>
    listProjectionThreadMessageRows(input).pipe(
      Effect.mapError(
        toPersistenceSqlError("ProjectionThreadMessageRepository.listByThreadId:query"),
      ),
      Effect.map((rows) => rows.map(toProjectionThreadMessage)),
    );

  const getLatestUserMessageCreatedAt: ProjectionThreadMessageRepositoryShape["getLatestUserMessageCreatedAt"] =
    (input) =>
      getLatestUserMessageRow(input).pipe(
        Effect.mapError(
          toPersistenceSqlError(
            "ProjectionThreadMessageRepository.getLatestUserMessageCreatedAt:query",
          ),
        ),
        Effect.map(Option.match({ onNone: () => null, onSome: (row) => row.createdAt })),
      );

  const deleteByThreadId: ProjectionThreadMessageRepositoryShape["deleteByThreadId"] = (input) =>
    deleteProjectionThreadMessageRows(input).pipe(
      Effect.mapError(
        toPersistenceSqlError("ProjectionThreadMessageRepository.deleteByThreadId:query"),
      ),
    );

  const deleteByMessageId: ProjectionThreadMessageRepositoryShape["deleteByMessageId"] = (input) =>
    deleteProjectionThreadMessageRow(input).pipe(
      Effect.mapError(
        toPersistenceSqlError("ProjectionThreadMessageRepository.deleteByMessageId:query"),
      ),
    );

  return {
    upsert,
    applyMessage,
    getByMessageId,
    listByThreadId,
    getLatestUserMessageCreatedAt,
    deleteByThreadId,
    deleteByMessageId,
  } satisfies ProjectionThreadMessageRepositoryShape;
});

export const ProjectionThreadMessageRepositoryLive = Layer.effect(
  ProjectionThreadMessageRepository,
  makeProjectionThreadMessageRepository,
);
