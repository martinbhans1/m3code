import type { OrchestrationFollowup, OrchestrationThreadActivity } from "@t3tools/contracts";
type FollowupState = Pick<OrchestrationFollowup, "title" | "detail" | "rationale">;

/** Creation time reflects when the suggestion was made, not when its status last changed. */
export function sortFollowupsByRecency(
  followups: readonly OrchestrationFollowup[],
  order: "newest" | "oldest" = "newest",
): OrchestrationFollowup[] {
  const timestamp = (value: string) => {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : 0;
  };
  return [...followups].sort((a, b) => {
    const delta = timestamp(a.createdAt) - timestamp(b.createdAt);
    return (order === "newest" ? -delta : delta) || a.id.localeCompare(b.id);
  });
}

// Build the message that seeds a follow-up — either as a new turn in the
// current thread or as the opening message of a spun-off conversation.
//
// `extraContext` is what the user typed into the "Start custom…" dialog. It is
// labelled and placed last so the agent reads it as the operator's own
// amendment to the suggestion rather than as part of what the agent proposed —
// a follow-up is often too terse to act on, and the correction has to outrank
// the original wording when the two disagree.
export function buildFollowupPrompt(followup: FollowupState, extraContext?: string): string {
  const parts = [followup.title.trim()];
  if (followup.detail && followup.detail.trim().length > 0) {
    parts.push(followup.detail.trim());
  }
  if (followup.rationale && followup.rationale.trim().length > 0) {
    parts.push(`Why: ${followup.rationale.trim()}`);
  }
  const extra = extraContext?.trim() ?? "";
  if (extra.length > 0) {
    parts.push(
      `Additional context added by the user when starting this task (it takes precedence over the suggestion above):\n\n${extra}`,
    );
  }
  return parts.join("\n\n");
}

export function buildFollowupThreadTitle(followup: FollowupState): string {
  return followup.title.trim();
}

export function readRecordedFollowups(
  activities: readonly OrchestrationThreadActivity[],
): OrchestrationFollowup[] {
  const latest = new Map<string, OrchestrationFollowup>();
  const ordered = [...activities].sort((a, b) => {
    if (a.sequence !== undefined && b.sequence !== undefined) return a.sequence - b.sequence;
    if (a.sequence !== undefined) return 1;
    if (b.sequence !== undefined) return -1;
    return a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id);
  });
  for (const activity of ordered) {
    if (activity.kind !== "turn.followup.suggested") continue;
    const payload =
      activity.payload && typeof activity.payload === "object"
        ? (activity.payload as Record<string, unknown>)
        : null;
    const raw =
      payload?.followup && typeof payload.followup === "object"
        ? (payload.followup as Record<string, unknown>)
        : null;
    if (
      !raw ||
      typeof raw.id !== "string" ||
      !raw.id ||
      typeof raw.title !== "string" ||
      !raw.title.trim()
    )
      continue;
    latest.set(raw.id, {
      id: raw.id,
      title: raw.title.trim(),
      detail: typeof raw.detail === "string" && raw.detail.trim() ? raw.detail : null,
      rationale: typeof raw.rationale === "string" && raw.rationale.trim() ? raw.rationale : null,
      status:
        raw.status === "spunOff" || raw.status === "done" || raw.status === "dismissed"
          ? raw.status
          : "pending",
      implementationThreadId:
        typeof raw.implementationThreadId === "string"
          ? (raw.implementationThreadId as OrchestrationFollowup["implementationThreadId"])
          : null,
      turnId:
        typeof raw.turnId === "string" ? (raw.turnId as OrchestrationFollowup["turnId"]) : null,
      createdAt: typeof raw.createdAt === "string" ? raw.createdAt : activity.createdAt,
      updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : activity.createdAt,
    });
  }
  return [...latest.values()].sort(
    (a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id),
  );
}
