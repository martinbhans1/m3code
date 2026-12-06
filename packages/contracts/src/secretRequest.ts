import * as Schema from "effect/Schema";

import { ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";

/**
 * An agent asks the user for a secret (password, API key, token) through a
 * private card instead of in chat. The thread only ever records that a secret
 * was asked for and how the request ended; the value itself travels from the
 * card to the server over one RPC and is written to an owner-only file whose
 * path is all the agent receives.
 */

/** Activity kinds a secret request writes on its thread. Neither payload ever carries the value. */
export const SECRET_REQUEST_REQUESTED_ACTIVITY_KIND = "secret-request.requested";
export const SECRET_REQUEST_RESOLVED_ACTIVITY_KIND = "secret-request.resolved";

/**
 * How a request ended. `saved`: the user entered a value. `declined`: the user
 * chose not to. `cancelled`: the agent's turn ended or moved on first.
 * `timed_out`: nobody answered in time.
 */
export const SecretRequestStatus = Schema.Literals(["saved", "declined", "cancelled", "timed_out"]);
export type SecretRequestStatus = typeof SecretRequestStatus.Type;

export const SecretRequestRequestedPayload = Schema.Struct({
  secretRequestId: TrimmedNonEmptyString,
  label: TrimmedNonEmptyString,
  reason: TrimmedNonEmptyString,
  placeholder: Schema.optional(TrimmedNonEmptyString),
});
export type SecretRequestRequestedPayload = typeof SecretRequestRequestedPayload.Type;

export const SecretRequestResolvedPayload = Schema.Struct({
  secretRequestId: TrimmedNonEmptyString,
  status: SecretRequestStatus,
});
export type SecretRequestResolvedPayload = typeof SecretRequestResolvedPayload.Type;

// Not trimmed: leading or trailing whitespace can be part of a password.
const SecretValue = Schema.String.check(
  Schema.makeFilter((value: string) => value.length > 0, { expected: "a non-empty string" }),
);

/** The user's answer from the card. */
export const SecretRequestAnswerInput = Schema.Struct({
  threadId: ThreadId,
  secretRequestId: TrimmedNonEmptyString,
  answer: Schema.Union([
    Schema.Struct({ type: Schema.Literal("save"), secret: SecretValue }),
    Schema.Struct({ type: Schema.Literal("decline") }),
  ]),
});
export type SecretRequestAnswerInput = typeof SecretRequestAnswerInput.Type;

const SECRET_REQUEST_FAILURE_MESSAGES = {
  not_waiting: "The agent is no longer waiting for this secret.",
  store_failed: "Could not store the secret. Try again.",
} as const;

export const SecretRequestFailureReason = Schema.Literals(
  Object.keys(SECRET_REQUEST_FAILURE_MESSAGES) as Array<
    keyof typeof SECRET_REQUEST_FAILURE_MESSAGES
  >,
);
export type SecretRequestFailureReason = typeof SecretRequestFailureReason.Type;

/**
 * Answering a secret request failed. The message is written for the user and
 * never echoes the request payload, so it is safe to show on the card.
 */
export class SecretRequestError extends Schema.TaggedErrorClass<SecretRequestError>()(
  "SecretRequestError",
  { reason: SecretRequestFailureReason },
) {
  override get message(): string {
    return SECRET_REQUEST_FAILURE_MESSAGES[this.reason];
  }
}
