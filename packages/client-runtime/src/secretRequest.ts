import {
  type OrchestrationLatestTurn,
  type OrchestrationThreadActivity,
  SECRET_REQUEST_REQUESTED_ACTIVITY_KIND,
  SECRET_REQUEST_RESOLVED_ACTIVITY_KIND,
  type SecretRequestAnswerInput,
  type ThreadId,
  type TurnId,
} from "@t3tools/contracts";

/**
 * Client logic for the private card an agent opens when it needs a secret.
 * Shared by the desktop and mobile cards so both decide the same way which
 * cards are open, what they send, and what they may show when it fails.
 */

/** The one promise the card makes about the value, shown under the field. */
export const SECRET_REQUEST_PRIVACY_NOTE =
  "Saved to a private file for the agent. Never shown in the chat.";
export const SECRET_REQUEST_DEFAULT_PLACEHOLDER = "Paste the secret";

export interface PendingSecretRequest {
  readonly secretRequestId: string;
  readonly label: string;
  readonly reason: string;
  readonly placeholder: string | null;
  readonly turnId: TurnId | null;
  readonly createdAt: string;
}

const payloadOf = (activity: OrchestrationThreadActivity): Record<string, unknown> | null =>
  typeof activity.payload === "object" && activity.payload !== null
    ? (activity.payload as Record<string, unknown>)
    : null;

const stringField = (payload: Record<string, unknown> | null, key: string): string | null => {
  const value = payload?.[key];
  return typeof value === "string" && value.trim().length > 0 ? value : null;
};

/**
 * The secret cards still waiting for an answer, oldest first.
 *
 * A card belongs to the turn that asked. Once a newer turn has started, the
 * agent that asked has moved on and its card can never be delivered, so it is
 * not offered even if the server never got to close it (it restarted).
 */
export function derivePendingSecretRequests(
  activities: ReadonlyArray<OrchestrationThreadActivity>,
  latestTurn?: Pick<OrchestrationLatestTurn, "turnId"> | null,
): PendingSecretRequest[] {
  const open = new Map<string, PendingSecretRequest>();
  for (const activity of activities) {
    if (
      activity.kind !== SECRET_REQUEST_REQUESTED_ACTIVITY_KIND &&
      activity.kind !== SECRET_REQUEST_RESOLVED_ACTIVITY_KIND
    ) {
      continue;
    }
    const payload = payloadOf(activity);
    const secretRequestId = stringField(payload, "secretRequestId");
    if (secretRequestId === null) continue;
    if (activity.kind === SECRET_REQUEST_RESOLVED_ACTIVITY_KIND) {
      open.delete(secretRequestId);
      continue;
    }
    const label = stringField(payload, "label");
    const reason = stringField(payload, "reason");
    if (label === null || reason === null) continue;
    open.set(secretRequestId, {
      secretRequestId,
      label,
      reason,
      placeholder: stringField(payload, "placeholder"),
      turnId: activity.turnId,
      createdAt: activity.createdAt,
    });
  }
  return [...open.values()]
    .filter(
      (request) =>
        latestTurn === undefined ||
        request.turnId === null ||
        latestTurn === null ||
        request.turnId === latestTurn.turnId,
    )
    .toSorted((left, right) => left.createdAt.localeCompare(right.createdAt));
}

/**
 * The RPC payload for an answer. A save with nothing typed returns null, since
 * the server would reject it; callers keep Save disabled instead. The value is
 * sent exactly as typed: whitespace can be part of a password.
 */
export function secretRequestAnswerInput(
  threadId: ThreadId,
  request: Pick<PendingSecretRequest, "secretRequestId">,
  answer: { readonly type: "save"; readonly secret: string } | { readonly type: "decline" },
): SecretRequestAnswerInput | null {
  if (answer.type === "decline") {
    return { threadId, secretRequestId: request.secretRequestId, answer: { type: "decline" } };
  }
  if (answer.secret.trim().length === 0) return null;
  return {
    threadId,
    secretRequestId: request.secretRequestId,
    answer: { type: "save", secret: answer.secret },
  };
}

/** Failures whose message is written for the user and never echoes the request payload. */
const USER_FACING_FAILURE_TAGS = new Set(["SecretRequestError", "EnvironmentAuthorizationError"]);

/**
 * Inline error copy for a failed answer. Only known server errors pass their
 * message through; anything else (a transport or encoding failure, which could
 * quote the payload) gets generic copy, so the typed value never reaches the UI.
 */
export function secretRequestFailureMessage(failure: unknown): string {
  if (
    typeof failure === "object" &&
    failure !== null &&
    "_tag" in failure &&
    typeof failure._tag === "string" &&
    USER_FACING_FAILURE_TAGS.has(failure._tag) &&
    "message" in failure &&
    typeof failure.message === "string" &&
    failure.message.trim().length > 0
  ) {
    return failure.message;
  }
  return "Could not answer the request. Try again.";
}
