import {
  type OrchestrationThreadActivity,
  SECRET_REQUEST_REQUESTED_ACTIVITY_KIND,
  SECRET_REQUEST_RESOLVED_ACTIVITY_KIND,
  ThreadId,
  TurnId,
} from "@t3tools/contracts";
import { assert, describe, it } from "vite-plus/test";

import {
  derivePendingSecretRequests,
  secretRequestAnswerInput,
  secretRequestFailureMessage,
} from "./secretRequest.ts";

const threadId = ThreadId.make("thread-1");
let nextId = 0;
const activity = (
  kind: string,
  payload: Record<string, unknown>,
  turnId: string | null = "turn-1",
): OrchestrationThreadActivity => {
  nextId += 1;
  return {
    id: `activity-${nextId}`,
    tone: "info",
    kind,
    summary: kind,
    payload,
    turnId: turnId === null ? null : TurnId.make(turnId),
    createdAt: `2026-12-01T10:00:${String(nextId).padStart(2, "0")}.000Z`,
  } as OrchestrationThreadActivity;
};
const requested = (id: string, turnId: string | null = "turn-1") =>
  activity(
    SECRET_REQUEST_REQUESTED_ACTIVITY_KIND,
    { secretRequestId: id, label: `Token ${id}`, reason: "Deploy" },
    turnId,
  );

describe("derivePendingSecretRequests", () => {
  it("keeps a card open until it is resolved", () => {
    const pending = derivePendingSecretRequests([
      requested("a"),
      requested("b"),
      activity(SECRET_REQUEST_RESOLVED_ACTIVITY_KIND, { secretRequestId: "a", status: "saved" }),
    ]);
    assert.deepStrictEqual(
      pending.map((request) => request.secretRequestId),
      ["b"],
    );
    assert.strictEqual(pending[0]?.label, "Token b");
    assert.strictEqual(pending[0]?.placeholder, null);
  });

  it("drops a card whose turn has been superseded, even if it was never closed", () => {
    const activities = [requested("old", "turn-1"), requested("new", "turn-2")];
    assert.deepStrictEqual(
      derivePendingSecretRequests(activities, { turnId: TurnId.make("turn-2") }).map(
        (request) => request.secretRequestId,
      ),
      ["new"],
    );
  });
});

describe("secretRequestAnswerInput", () => {
  it("sends the value exactly as typed, whitespace included", () => {
    assert.deepStrictEqual(
      secretRequestAnswerInput(
        threadId,
        { secretRequestId: "a" },
        {
          type: "save",
          secret: " pass word ",
        },
      ),
      {
        threadId,
        secretRequestId: "a",
        answer: { type: "save", secret: " pass word " },
      },
    );
  });

  it("refuses to save nothing", () => {
    assert.isNull(
      secretRequestAnswerInput(threadId, { secretRequestId: "a" }, { type: "save", secret: "  " }),
    );
  });

  it("declines without a value", () => {
    assert.deepStrictEqual(
      secretRequestAnswerInput(threadId, { secretRequestId: "a" }, { type: "decline" }),
      { threadId, secretRequestId: "a", answer: { type: "decline" } },
    );
  });
});

describe("secretRequestFailureMessage", () => {
  it("shows a server's own message", () => {
    assert.strictEqual(
      secretRequestFailureMessage({
        _tag: "SecretRequestError",
        message: "The agent is no longer waiting for this secret.",
      }),
      "The agent is no longer waiting for this secret.",
    );
  });

  it("never shows an unknown error's message, which could quote the value", () => {
    assert.strictEqual(
      secretRequestFailureMessage(new Error('could not encode {"secret":"hunter2"}')),
      "Could not answer the request. Try again.",
    );
  });
});
