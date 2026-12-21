import { expect, it } from "vite-plus/test";
import { CommandId, EnvironmentId, MessageId, ThreadId, TurnId } from "@t3tools/contracts";
import type { ThreadFeedEntry } from "./threadActivity";
import { partitionMobileMessages } from "./messageThreads";
function message(
  id: string,
  role: "user" | "assistant",
  turn: string | null = null,
): ThreadFeedEntry {
  return {
    type: "message",
    id,
    createdAt: id,
    message: {
      id: MessageId.make(id),
      role,
      text: id,
      attachments: [],
      turnId: turn ? TurnId.make(turn) : null,
      replyToMessageId: null,
      streaming: false,
      createdAt: id,
      updatedAt: id,
    },
  };
}
it("shows a queued side reply without assigning the running turn to it", () => {
  const pending: ThreadFeedEntry = {
    type: "queued-message",
    id: "reply",
    createdAt: "3",
    sending: false,
    queuedMessage: {
      environmentId: EnvironmentId.make("desktop"),
      threadId: ThreadId.make("thread"),
      messageId: MessageId.make("reply"),
      commandId: CommandId.make("send"),
      text: "About the earlier answer",
      replyToMessageId: MessageId.make("2"),
      attachments: [],
      createdAt: "3",
    },
  };
  const result = partitionMobileMessages([
    message("1", "user"),
    message("2", "assistant", "main-turn"),
    pending,
    message("4", "assistant", "main-turn"),
  ]);
  expect(result.mainEntries.map((e) => e.id)).toEqual(["1", "2", "4"]);
  expect(result.threadsByAnchorId.get(MessageId.make("2"))?.entries.map((e) => e.id)).toEqual([
    "reply",
  ]);
  expect(result.anchorByTurnId.has(TurnId.make("main-turn"))).toBe(false);
  expect(result.trailingAnchorMessageId).toBeNull();
});
it("keeps replies to unloaded anchors visible in the main conversation", () => {
  const entry = message("reply", "user");
  if (entry.type !== "message") throw new Error("fixture");
  const result = partitionMobileMessages([
    { ...entry, message: { ...entry.message, replyToMessageId: MessageId.make("missing") } },
  ]);
  expect(result.mainEntries).toHaveLength(1);
});
it("keeps proposed plans with the side turn that produced them", () => {
  const entry = message("3", "user");
  if (entry.type !== "message") throw new Error("fixture");
  const plan: ThreadFeedEntry = {
    type: "proposed-plan",
    id: "plan",
    createdAt: "5",
    plan: {
      id: "p",
      turnId: TurnId.make("reply-turn"),
      planMarkdown: "# Plan",
      implementedAt: null,
      implementationThreadId: null,
      createdAt: "5",
      updatedAt: "5",
    },
  };
  const result = partitionMobileMessages([
    message("1", "user"),
    message("2", "assistant", "main-turn"),
    { ...entry, message: { ...entry.message, replyToMessageId: MessageId.make("2") } },
    message("4", "assistant", "reply-turn"),
    plan,
  ]);
  expect(result.threadsByAnchorId.get(MessageId.make("2"))?.entries.map((e) => e.id)).toEqual([
    "3",
    "4",
    "plan",
  ]);
});
