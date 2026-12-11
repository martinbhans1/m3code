import { describe, expect, it } from "vite-plus/test";
import { CommandId, EnvironmentId, MessageId, ThreadId } from "@t3tools/contracts";
import { moveQueueItem, restoreMessageQueue } from "./messageQueue";
const message = {
  environmentId: EnvironmentId.make("desktop"),
  threadId: ThreadId.make("thread"),
  messageId: MessageId.make("message"),
  commandId: CommandId.make("command"),
  text: "Keep my draft",
  attachments: [],
  createdAt: "2026-10-04T10:00:00.000Z",
};
describe("message queue recovery", () => {
  it("preserves command identity and requires an explicit retry after restart", () => {
    const restored = restoreMessageQueue({ version: 1, queues: { "desktop:thread": [message] } });
    expect(restored["desktop:thread"]?.[0]).toMatchObject({
      ...message,
      error: "Restored after restarting. Send when you’re ready.",
    });
  });
  it("keeps the actual send failure", () =>
    expect(
      restoreMessageQueue({
        version: 1,
        queues: { "desktop:thread": [{ ...message, error: "Disconnected" }] },
      })["desktop:thread"]?.[0]?.error,
    ).toBe("Disconnected"));
  it("does not restore malformed commands or move messages into another environment", () => {
    expect(
      restoreMessageQueue({
        version: 1,
        queues: {
          "other:thread": [message],
          "desktop:thread": [{ ...message, createdAt: "invalid" }, null],
        },
      }),
    ).toEqual({ "other:thread": [], "desktop:thread": [] });
    expect(restoreMessageQueue(null)).toEqual({});
  });
});
it("moves only idle messages and keeps an in-flight message fixed", () => {
  const items = ["a", "b", "c"].map((messageId) => ({ messageId }));
  expect(moveQueueItem(items, "c", -1, "a").map((m) => m.messageId)).toEqual(["a", "c", "b"]);
  expect(moveQueueItem(items, "b", -1, "a")).toBe(items);
  expect(moveQueueItem(items, "a", 1, "a")).toBe(items);
  expect(moveQueueItem(items, "missing", 1, null)).toBe(items);
});
it("rejects a persisted follow-up update that contains an unrelated command", () => {
  const restored = restoreMessageQueue({
    version: 1,
    queues: {
      "desktop:thread": [
        {
          ...message,
          followupUpdate: { type: "thread.delete", commandId: "delete", threadId: "thread" },
        },
      ],
    },
  });
  expect(restored["desktop:thread"]).toEqual([]);
});
