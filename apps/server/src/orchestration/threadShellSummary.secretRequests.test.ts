import {
  EventId,
  SECRET_REQUEST_REQUESTED_ACTIVITY_KIND,
  SECRET_REQUEST_RESOLVED_ACTIVITY_KIND,
  ThreadId,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import type { ProjectionThreadActivity } from "../persistence/Services/ProjectionThreadActivities.ts";
import {
  derivePendingUserInputCountFromActivities,
  SHELL_SUMMARY_ACTIVITY_KINDS,
} from "./threadShellSummary.ts";

let nextId = 0;
const activity = (kind: string, payload: Record<string, unknown>): ProjectionThreadActivity => {
  nextId += 1;
  return {
    activityId: EventId.make(`activity-${nextId}`),
    threadId: ThreadId.make("thread-1"),
    turnId: null,
    tone: "info",
    kind,
    summary: kind,
    payload,
    createdAt: `2026-12-01T10:00:${String(nextId).padStart(2, "0")}.000Z`,
  };
};

describe("pending secret cards in the shell summary", () => {
  it("counts an open secret card as a question waiting on the user", () => {
    expect(
      derivePendingUserInputCountFromActivities([
        activity(SECRET_REQUEST_REQUESTED_ACTIVITY_KIND, { secretRequestId: "secret-a" }),
        activity(SECRET_REQUEST_REQUESTED_ACTIVITY_KIND, { secretRequestId: "secret-b" }),
        activity(SECRET_REQUEST_RESOLVED_ACTIVITY_KIND, {
          secretRequestId: "secret-a",
          status: "saved",
        }),
      ]),
    ).toBe(1);
  });

  it("never lets a secret card and a provider question with the same id cancel out", () => {
    expect(
      derivePendingUserInputCountFromActivities([
        activity("user-input.requested", { requestId: "shared" }),
        activity(SECRET_REQUEST_REQUESTED_ACTIVITY_KIND, { secretRequestId: "shared" }),
        activity(SECRET_REQUEST_RESOLVED_ACTIVITY_KIND, {
          secretRequestId: "shared",
          status: "declined",
        }),
      ]),
    ).toBe(1);
  });

  it("recomputes the summary when a secret card opens or closes", () => {
    expect(SHELL_SUMMARY_ACTIVITY_KINDS).toContain(SECRET_REQUEST_REQUESTED_ACTIVITY_KIND);
    expect(SHELL_SUMMARY_ACTIVITY_KINDS).toContain(SECRET_REQUEST_RESOLVED_ACTIVITY_KIND);
  });
});
