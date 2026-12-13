import * as Schema from "effect/Schema";
import { ProjectId, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { ModelSelection } from "./orchestration.ts";

export const ScheduledTaskDefinition = Schema.Struct({
  title: TrimmedNonEmptyString.check(Schema.isMaxLength(100)),
  prompt: TrimmedNonEmptyString.check(Schema.isMaxLength(16000)),
  projectId: ProjectId,
  modelSelection: ModelSelection,
  trigger: Schema.Union([
    Schema.Struct({ kind: Schema.Literal("webhook") }),
    Schema.Struct({ kind: Schema.Literal("once"), firstAt: Schema.Int }),
    Schema.Struct({
      kind: Schema.Literal("interval"),
      firstAt: Schema.Int,
      minutes: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 525600 })),
    }),
  ]),
});
export type ScheduledTaskDefinition = typeof ScheduledTaskDefinition.Type;

export const ScheduledTaskAction = Schema.Union([
  Schema.Struct({ action: Schema.Literal("create"), definition: ScheduledTaskDefinition }),
  Schema.Struct({
    action: Schema.Literals(["pause", "resume", "delete"]),
    id: TrimmedNonEmptyString,
  }),
]);
export type ScheduledTaskAction = typeof ScheduledTaskAction.Type;

export const ScheduledTaskList = Schema.Array(
  Schema.Struct({
    id: Schema.String,
    definition: ScheduledTaskDefinition,
    paused: Schema.Boolean,
    nextAt: Schema.NullOr(Schema.Int),
    lastSent: Schema.NullOr(Schema.Int),
    error: Schema.NullOr(Schema.String),
  }),
);
export type ScheduledTaskList = typeof ScheduledTaskList.Type;

export const ScheduledTaskResult = Schema.Struct({
  token: Schema.NullOr(Schema.String),
});
