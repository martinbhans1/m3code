import {
  type OrchestrationThreadActivity,
  UserInputQuestion,
  type ProviderUserInputAnswers,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";

export const AsyncUserInputRequest = Schema.Struct({
  requestId: Schema.String,
  responseMode: Schema.Literal("message"),
  questions: Schema.Array(UserInputQuestion),
});

export function formatAsyncUserInputAnswer(
  request: typeof AsyncUserInputRequest.Type,
  answers: ProviderUserInputAnswers,
): string | undefined {
  if (request.questions.length === 0) return undefined;
  const sections: string[] = [];
  for (const question of request.questions) {
    const raw = answers[question.id];
    const answer =
      typeof raw === "string"
        ? raw
        : Array.isArray(raw) && raw.every((value) => typeof value === "string")
          ? raw.join("\n")
          : undefined;
    if (!answer?.trim()) return undefined;
    sections.push(`${question.question}\n${answer.trim()}`);
  }
  return `Answers to your questions:\n\n${sections.join("\n\n")}`;
}

export const questionKinds = ["user-input.requested", "user-input.resolved"] as const;
export const isAsyncQuestion = Schema.is(AsyncUserInputRequest);

export function openAsyncQuestions(activities: readonly OrchestrationThreadActivity[]) {
  const open = new Map<string, typeof AsyncUserInputRequest.Type>();
  for (const { kind, payload } of activities) {
    if (
      !payload ||
      typeof payload !== "object" ||
      !("requestId" in payload) ||
      typeof payload.requestId !== "string"
    )
      continue;
    if (kind === "user-input.requested" && isAsyncQuestion(payload))
      open.set(payload.requestId, payload);
    else if (kind === "user-input.resolved" || kind === "user-input.requested")
      open.delete(payload.requestId);
  }
  return open;
}

// Only suppress exact, still-open repeats. A changed choice, order or wording
// can change the user's decision. Provider-generated question IDs can vary.
export function repeatedAsyncQuestion(
  incoming: OrchestrationThreadActivity,
  activities: readonly OrchestrationThreadActivity[],
) {
  if (incoming.kind !== "user-input.requested" || !isAsyncQuestion(incoming.payload)) return false;
  const key = (request: typeof AsyncUserInputRequest.Type) =>
    JSON.stringify(
      request.questions.map((q) => [
        q.header,
        q.question,
        !!q.multiSelect,
        q.options.map((o) => [o.label, o.description]),
      ]),
    );
  const target = key(incoming.payload);
  return [...openAsyncQuestions(activities).values()].some((request) => key(request) === target);
}
