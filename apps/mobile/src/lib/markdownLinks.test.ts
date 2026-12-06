import { describe, expect, it } from "vite-plus/test";

import { resolveMarkdownLinkPresentation } from "@t3tools/mobile-markdown-text/links";
import { parseSideChatLinkTarget, sideChatReferenceLink } from "@t3tools/shared/sideChat";

describe("resolveMarkdownLinkPresentation", () => {
  it("keeps a side chat link tappable, so the app can open the side chat", () => {
    const link = sideChatReferenceLink({ threadId: "thread-side-1", title: "Why is CI red?" });
    const href = /\]\(([^)]+)\)$/.exec(link)?.[1] ?? "";
    expect(resolveMarkdownLinkPresentation(href)).toEqual({ kind: "link", href });
    expect(parseSideChatLinkTarget(href)).toBe("thread-side-1");
  });

  it("extracts external link hosts", () => {
    expect(resolveMarkdownLinkPresentation("https://example.com/docs?q=1")).toEqual({
      kind: "external",
      href: "https://example.com/docs?q=1",
      host: "example.com",
    });
  });

  it("renders file URLs as basename pills with positions", () => {
    expect(
      resolveMarkdownLinkPresentation("file:///Users/julius/project/src/main.ts#L42C7"),
    ).toEqual({
      kind: "file",
      icon: "typescript",
      label: "main.ts:42:7",
      target: "/Users/julius/project/src/main.ts:42:7",
    });
  });

  it("recognizes relative source paths and bare filenames", () => {
    expect(resolveMarkdownLinkPresentation("apps/mobile/src/index.ts:10")).toEqual({
      kind: "file",
      icon: "typescript",
      label: "index.ts:10",
      target: "apps/mobile/src/index.ts:10",
    });
    expect(resolveMarkdownLinkPresentation("AGENTS.md")).toEqual({
      kind: "file",
      icon: "agents",
      label: "AGENTS.md",
      target: "AGENTS.md",
    });
    expect(resolveMarkdownLinkPresentation("package.json")).toEqual({
      kind: "file",
      icon: "package",
      label: "package.json",
      target: "package.json",
    });
  });

  it("uses the Pierre complete icon mappings", () => {
    expect(resolveMarkdownLinkPresentation("src/Button.tsx")).toMatchObject({
      kind: "file",
      icon: "react",
    });
    expect(resolveMarkdownLinkPresentation("vite.config.ts")).toMatchObject({
      kind: "file",
      icon: "vite",
    });
    expect(resolveMarkdownLinkPresentation("Dockerfile")).toMatchObject({
      kind: "file",
      icon: "docker",
    });
    expect(resolveMarkdownLinkPresentation("pnpm-lock.yaml")).toMatchObject({
      kind: "file",
      icon: "pnpm",
    });
  });

  it("does not style app routes as file links", () => {
    expect(resolveMarkdownLinkPresentation("/chat/settings")).toEqual({
      kind: "link",
      href: null,
    });
  });
});
