import { MessageId, ThreadId, type OrchestrationMessage } from "@t3tools/contracts";
import { sideChatReferenceLink } from "@t3tools/shared/sideChat";
import { describe, expect, it } from "vite-plus/test";

import {
  needsSideChatParentContext,
  referencedSideChatIds,
  renderSideChatParentContext,
  renderSideChatReference,
  withSideChatContext,
} from "./sideChatContext.ts";

function message(
  id: string,
  role: OrchestrationMessage["role"],
  text: string,
  extra?: Partial<OrchestrationMessage>,
): OrchestrationMessage {
  return {
    id: MessageId.make(id),
    role,
    text,
    turnId: null,
    replyToMessageId: null,
    streaming: false,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...extra,
  };
}

describe("renderSideChatParentContext", () => {
  it("hands over the whole conversation, including the unanswered turn the agent is still on", () => {
    const context = renderSideChatParentContext({
      title: "Invoice export",
      messages: [
        message("m1", "user", "Move the invoice export onto the new queue"),
        message("m2", "assistant", "Done with the producer side."),
        message("m3", "user", "Now the consumer"),
        message("m4", "assistant", "Working on the consumer", { streaming: true }),
        message("m5", "system", "Setup script started"),
        message("m6", "user", "a side-thread reply", {
          replyToMessageId: MessageId.make("m2"),
        }),
      ],
    });
    expect(context?.startsWith("<main-conversation-context>")).toBe(true);
    expect(context).toContain('"Invoice export"');
    expect(context).toContain("Now the consumer");
    expect(context).toContain("Working on the consumer\n[… still being written]");
    expect(context).not.toContain("Setup script started");
    expect(context).not.toContain("a side-thread reply");
  });

  it("has nothing to hand over for an empty conversation", () => {
    expect(renderSideChatParentContext({ title: "Empty", messages: [] })).toBeUndefined();
  });
});

describe("renderSideChatReference", () => {
  it("wraps the side chat's messages for the main conversation", () => {
    const block = renderSideChatReference({
      title: "Which queue?",
      messages: [
        message("s1", "user", "Which queue does it use?"),
        message("s2", "assistant", "The billing queue."),
      ],
    });
    expect(block?.startsWith("<side-chat>")).toBe(true);
    expect(block).toContain("The billing queue.");
  });
});

describe("needsSideChatParentContext", () => {
  const sideChat = {
    id: ThreadId.make("side-1"),
    sideChat: true,
    sourceThreadId: ThreadId.make("parent"),
    messages: [message("s1", "user", "First question")],
  };

  it("is needed until the side chat has a reply", () => {
    expect(needsSideChatParentContext(sideChat)).toBe(true);
    expect(
      needsSideChatParentContext({
        ...sideChat,
        messages: [...sideChat.messages, message("s2", "assistant", "An answer")],
      }),
    ).toBe(false);
  });

  it("is never needed outside a side chat", () => {
    expect(needsSideChatParentContext({ ...sideChat, sideChat: false })).toBe(false);
  });

  it("keeps the parent transcript out of independent delegations", () => {
    expect(needsSideChatParentContext({ ...sideChat, id: ThreadId.make("delegation-1") })).toBe(
      false,
    );
  });
});

describe("referencedSideChatIds", () => {
  it("finds linked side chats once each and never the conversation itself", () => {
    const link = sideChatReferenceLink({ threadId: "side-1", title: "Which [queue]?" });
    const self = sideChatReferenceLink({ threadId: "parent", title: "Me" });
    expect(
      referencedSideChatIds({ id: ThreadId.make("parent") }, `${link} and ${link} ${self}`),
    ).toEqual(["side-1"]);
  });
});

describe("withSideChatContext", () => {
  it("puts the main conversation first and linked side chats after the message", () => {
    expect(withSideChatContext("Question", { parentContext: "PARENT", references: ["SIDE"] })).toBe(
      "PARENT\n\nQuestion\n\nSIDE",
    );
  });

  it("leaves a slash command alone", () => {
    expect(withSideChatContext("/compact", { parentContext: "PARENT" })).toBe("/compact");
  });
});
