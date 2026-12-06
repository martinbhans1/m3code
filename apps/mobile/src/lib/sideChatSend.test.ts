import { describe, expect, it } from "vite-plus/test";

import { routeComposerSend } from "./sideChatSend";

describe("routeComposerSend", () => {
  it("sends ordinary text to the conversation", () => {
    expect(routeComposerSend({ text: "fix the build", inSideChat: false })).toEqual({
      kind: "message",
    });
  });

  it("does not treat a longer command that starts with /side as a side chat", () => {
    expect(routeComposerSend({ text: "/sidebar open", inSideChat: false })).toEqual({
      kind: "message",
    });
  });

  it("starts a side chat with the question after /side", () => {
    expect(
      routeComposerSend({ text: "  /side why is CI red?\nand what changed", inSideChat: false }),
    ).toEqual({ kind: "side-chat", prompt: "why is CI red?\nand what changed" });
  });

  it("asks for a question when /side has none", () => {
    expect(routeComposerSend({ text: "/side   ", inSideChat: false })).toEqual({
      kind: "side-chat-needs-question",
    });
  });

  it("never nests a side chat inside a side chat", () => {
    expect(routeComposerSend({ text: "/side what now?", inSideChat: true })).toEqual({
      kind: "side-chat-nested",
    });
  });
});
