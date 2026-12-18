import * as SqlClient from "effect/unstable/sql/SqlClient";
import * as SqlSchema from "effect/unstable/sql/SqlSchema";
import { NonNegativeInt } from "@t3tools/contracts";
import { slimTimelinePayload } from "@t3tools/shared/threadActivityWire";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Struct from "effect/Struct";

import { toPersistenceDecodeError, toPersistenceSqlError } from "../Errors.ts";

import {
  DeleteProjectionThreadActivitiesInput,
  ListProjectionThreadActivitiesByKindsInput,
  ListProjectionThreadActivitiesInput,
  ProjectionThreadActivity,
  ProjectionThreadActivityRepository,
  type ProjectionThreadActivityRepositoryShape,
} from "../Services/ProjectionThreadActivities.ts";

const ProjectionThreadActivityDbRowSchema = ProjectionThreadActivity.mapFields(
  Struct.assign({
    payload: Schema.fromJsonString(Schema.Unknown),
    sequence: Schema.NullOr(NonNegativeInt),
  }),
);

function toProjectionThreadActivity(
  row: typeof ProjectionThreadActivityDbRowSchema.Type,
): ProjectionThreadActivity {
  return {
    activityId: row.activityId,
    threadId: row.threadId,
    turnId: row.turnId,
    tone: row.tone,
    kind: row.kind,
    summary: row.summary,
    payload: row.payload,
    ...(row.sequence !== null ? { sequence: row.sequence } : {}),
    createdAt: row.createdAt,
  };
}

function toPersistenceSqlOrDecodeError(sqlOperation: string, decodeOperation: string) {
  return (cause: unknown) =>
    Schema.isSchemaError(cause)
      ? toPersistenceDecodeError(decodeOperation)(cause)
      : toPersistenceSqlError(sqlOperation)(cause);
}

// The projection alone serves timeline reads. Full history and explicit tool
// inspections retrieve the exact JSON value from the immutable source event.
export const fullActivityPayload = (sql: SqlClient.SqlClient) => sql`
  CASE WHEN payload_event_sequence IS NULL THEN payload_json ELSE (
    SELECT source.payload_json -> '$.activity.payload'
    FROM orchestration_events source
    WHERE source.sequence = projection_thread_activities.payload_event_sequence
      AND source.stream_id = projection_thread_activities.thread_id
      AND source.event_type = 'thread.activity-appended'
      AND json_extract(source.payload_json, '$.activity.id') = projection_thread_activities.activity_id
  ) END`;

const encodePayload = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

const makeProjectionThreadActivityRepository = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  const upsertProjectionThreadActivityRow = SqlSchema.void({
    Request: Schema.Struct({
      ...ProjectionThreadActivity.fields,
      payloadEventSequence: Schema.optional(NonNegativeInt),
    }),
    execute: (row) => {
      const original = encodePayload(row.payload);
      const candidate =
        row.payloadEventSequence !== undefined &&
        original.length >= 2048 &&
        (row.kind === "tool.completed" ||
          row.kind === "tool.updated" ||
          row.kind === "tool.started")
          ? encodePayload(row.kind === "tool.started" ? {} : slimTimelinePayload(row.payload))
          : original;
      const compact = original.length - candidate.length >= 1024;
      return sql`
            INSERT INTO projection_thread_activities (
              activity_id,
              thread_id,
              turn_id,
              tone,
              kind,
              summary,
              payload_json,
              payload_event_sequence,
              sequence,
              created_at
            )
            VALUES (
              ${row.activityId},
              ${row.threadId},
              ${row.turnId},
              ${row.tone},
              ${row.kind},
              ${row.summary},
              ${compact ? candidate : original},
              ${compact ? row.payloadEventSequence! : null},
              ${row.sequence ?? null},
              ${row.createdAt}
            )
            ON CONFLICT (activity_id)
            DO UPDATE SET
              thread_id = excluded.thread_id,
              turn_id = excluded.turn_id,
              tone = excluded.tone,
              kind = excluded.kind,
              summary = excluded.summary,
              payload_json = excluded.payload_json,
              payload_event_sequence = excluded.payload_event_sequence,
              sequence = excluded.sequence,
              created_at = excluded.created_at
          `;
    },
  });

  const listProjectionThreadActivityRows = SqlSchema.findAll({
    Request: ListProjectionThreadActivitiesInput,
    Result: ProjectionThreadActivityDbRowSchema,
    execute: ({ threadId }) =>
      sql`
        SELECT
          activity_id AS "activityId",
          thread_id AS "threadId",
          turn_id AS "turnId",
          tone,
          kind,
          summary,
          ${fullActivityPayload(sql)} AS "payload",
          sequence,
          created_at AS "createdAt"
        FROM projection_thread_activities
        WHERE thread_id = ${threadId}
        ORDER BY
          CASE WHEN sequence IS NULL THEN 0 ELSE 1 END ASC,
          sequence ASC,
          created_at ASC,
          activity_id ASC
      `,
  });

  const listProjectionThreadActivityRowsByKinds = SqlSchema.findAll({
    Request: ListProjectionThreadActivitiesByKindsInput,
    Result: ProjectionThreadActivityDbRowSchema,
    execute: ({ threadId, kinds }) =>
      sql`
        SELECT
          activity_id AS "activityId",
          thread_id AS "threadId",
          turn_id AS "turnId",
          tone,
          kind,
          summary,
          ${fullActivityPayload(sql)} AS "payload",
          sequence,
          created_at AS "createdAt"
        FROM projection_thread_activities
        WHERE thread_id = ${threadId}
          AND kind IN ${sql.in(kinds)}
        ORDER BY
          CASE WHEN sequence IS NULL THEN 0 ELSE 1 END ASC,
          sequence ASC,
          created_at ASC,
          activity_id ASC
      `,
  });

  const deleteProjectionThreadActivityRows = SqlSchema.void({
    Request: DeleteProjectionThreadActivitiesInput,
    execute: ({ threadId }) =>
      sql`
        DELETE FROM projection_thread_activities
        WHERE thread_id = ${threadId}
      `,
  });

  const upsert: ProjectionThreadActivityRepositoryShape["upsert"] = (row) =>
    upsertProjectionThreadActivityRow(row).pipe(
      Effect.mapError(
        toPersistenceSqlOrDecodeError(
          "ProjectionThreadActivityRepository.upsert:query",
          "ProjectionThreadActivityRepository.upsert:encodeRequest",
        ),
      ),
    );

  const listByThreadId: ProjectionThreadActivityRepositoryShape["listByThreadId"] = (input) =>
    listProjectionThreadActivityRows(input).pipe(
      Effect.mapError(
        toPersistenceSqlOrDecodeError(
          "ProjectionThreadActivityRepository.listByThreadId:query",
          "ProjectionThreadActivityRepository.listByThreadId:decodeRows",
        ),
      ),
      Effect.map((rows) => rows.map(toProjectionThreadActivity)),
    );

  const listByThreadIdAndKinds: ProjectionThreadActivityRepositoryShape["listByThreadIdAndKinds"] =
    (input) =>
      // `IN ()` is not valid SQL, and asking for no kinds has only one answer.
      input.kinds.length === 0
        ? Effect.succeed([])
        : listProjectionThreadActivityRowsByKinds(input).pipe(
            Effect.mapError(
              toPersistenceSqlOrDecodeError(
                "ProjectionThreadActivityRepository.listByThreadIdAndKinds:query",
                "ProjectionThreadActivityRepository.listByThreadIdAndKinds:decodeRows",
              ),
            ),
            Effect.map((rows) => rows.map(toProjectionThreadActivity)),
          );

  const deleteByThreadId: ProjectionThreadActivityRepositoryShape["deleteByThreadId"] = (input) =>
    deleteProjectionThreadActivityRows(input).pipe(
      Effect.mapError(
        toPersistenceSqlError("ProjectionThreadActivityRepository.deleteByThreadId:query"),
      ),
    );

  return {
    upsert,
    listByThreadId,
    listByThreadIdAndKinds,
    deleteByThreadId,
  } satisfies ProjectionThreadActivityRepositoryShape;
});

export const ProjectionThreadActivityRepositoryLive = Layer.effect(
  ProjectionThreadActivityRepository,
  makeProjectionThreadActivityRepository,
);
