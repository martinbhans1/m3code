import { expect, it } from "vite-plus/test";
import { CheckpointRef, MessageId, TurnId, type OrchestrationThread } from "@t3tools/contracts";
import { rewindTarget } from "./conversationActions";
const prompt = MessageId.make("prompt"),
  answer = MessageId.make("answer");
const thread = {
  messages: [
    { id: prompt, role: "user" },
    { id: answer, role: "assistant" },
  ],
  checkpoints: [
    {
      assistantMessageId: answer,
      checkpointTurnCount: 3,
      status: "ready",
      turnId: TurnId.make("turn"),
      checkpointRef: CheckpointRef.make("checkpoint"),
      files: [],
      completedAt: "2026-10-04T10:00:00.000Z",
    },
  ],
} as unknown as OrchestrationThread;
it("rewinds before the turn started by the selected prompt", () =>
  expect(rewindTarget(thread, prompt)).toBe(2));
it("never offers an unavailable checkpoint or crosses the next prompt", () => {
  expect(
    rewindTarget(
      { ...thread, checkpoints: [{ ...thread.checkpoints[0]!, status: "missing" }] },
      prompt,
    ),
  ).toBeNull();
  expect(
    rewindTarget(
      {
        ...thread,
        messages: [
          thread.messages[0]!,
          { ...thread.messages[0]!, id: MessageId.make("next") },
          thread.messages[1]!,
        ],
      },
      prompt,
    ),
  ).toBeNull();
  expect(rewindTarget(thread, MessageId.make("absent"))).toBeNull();
});
