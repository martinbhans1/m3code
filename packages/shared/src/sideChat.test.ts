import { describe, expect, it } from "vite-plus/test";

import {
  extractSideChatReferenceIds,
  parseSideChatLinkTarget,
  sideChatReferenceLink,
} from "./sideChat.ts";

describe("sideChatReferenceLink", () => {
  it("writes a link that reads as the side chat's title", () => {
    expect(sideChatReferenceLink({ threadId: "abc-123", title: "Which queue?" })).toBe(
      "[Side chat: Which queue?](side-chat:abc-123)",
    );
  });

  it("keeps a title with brackets or line breaks from breaking the link", () => {
    const link = sideChatReferenceLink({ threadId: "abc", title: "Fix [the]\nqueue" });
    expect(link).toBe("[Side chat: Fix (the) queue](side-chat:abc)");
    expect(extractSideChatReferenceIds(`see ${link} now`)).toEqual(["abc"]);
  });
});

describe("extractSideChatReferenceIds", () => {
  it("reads every side chat link once, in order, and ignores other links", () => {
    const text = [
      sideChatReferenceLink({ threadId: "b", title: "B" }),
      "[a file](src/index.ts)",
      sideChatReferenceLink({ threadId: "a", title: "A" }),
      sideChatReferenceLink({ threadId: "b", title: "B again" }),
    ].join(" ");
    expect(extractSideChatReferenceIds(text)).toEqual(["b", "a"]);
  });
});

describe("parseSideChatLinkTarget", () => {
  it("only accepts side chat links", () => {
    expect(parseSideChatLinkTarget("side-chat:abc")).toBe("abc");
    expect(parseSideChatLinkTarget("side-chat:")).toBeNull();
    expect(parseSideChatLinkTarget("https://example.com")).toBeNull();
  });
});
