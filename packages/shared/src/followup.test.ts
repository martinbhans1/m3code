import { describe, expect, it } from "vite-plus/test";
import type { OrchestrationFollowup } from "@t3tools/contracts";
import { sortFollowupsByRecency } from "./followup.ts";

function followup(id: string, createdAt: string, updatedAt = createdAt): OrchestrationFollowup {
  return {
    id,
    createdAt,
    updatedAt,
    title: id,
    detail: null,
    rationale: null,
    status: "pending",
    turnId: null,
    implementationThreadId: null,
  };
}

describe("follow-up recency", () => {
  it("shows new suggestions before older ones even if the older suggestion was just updated", () => {
    const input = [
      followup("old", "2026-10-01T10:00:00Z", "2026-10-08T10:00:00Z"),
      followup("new", "2026-10-07T10:00:00Z"),
    ];
    expect(sortFollowupsByRecency(input).map((f) => f.id)).toEqual(["new", "old"]);
    expect(sortFollowupsByRecency(input, "oldest").map((f) => f.id)).toEqual(["old", "new"]);
    expect(input.map((f) => f.id)).toEqual(["old", "new"]);
  });
  it("compares timestamps with different time zones and orders ties deterministically", () => {
    const input = [
      followup("c", "2026-10-08T10:00:00+02:00"),
      followup("b", "2026-10-08T09:00:00Z"),
      followup("a", "2026-10-08T09:00:00Z"),
      followup("invalid", "unknown"),
    ];
    expect(sortFollowupsByRecency(input).map((f) => f.id)).toEqual(["a", "b", "c", "invalid"]);
  });
});
