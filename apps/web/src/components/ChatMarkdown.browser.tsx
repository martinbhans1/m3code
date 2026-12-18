import "../index.css";

import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { page } from "vite-plus/test/browser";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { render } from "vitest-browser-react";

const {
  contextMenuShowMock,
  openFileInPreviewMock,
  openInPreferredEditorMock,
  openUrlInPreviewMock,
  readLocalApiMock,
  resolveAssetPathMock,
} = vi.hoisted(() => ({
  resolveAssetPathMock: vi.fn(
    (path: string) => `https://server.test/api/assets/${encodeURIComponent(path)}`,
  ),
  contextMenuShowMock: vi.fn(),
  openFileInPreviewMock: vi.fn(async () => undefined),
  openInPreferredEditorMock: vi.fn(async () => "vscode"),
  openUrlInPreviewMock: vi.fn(async () => undefined),
  readLocalApiMock: vi.fn(() => ({
    contextMenu: { show: contextMenuShowMock },
    server: { getConfig: vi.fn(async () => ({ availableEditors: ["vscode"] })) },
    shell: {
      openExternal: vi.fn(async () => undefined),
      openInEditor: vi.fn(async () => undefined),
    },
  })),
}));

vi.mock("../editorPreferences", () => ({
  openInPreferredEditor: openInPreferredEditorMock,
}));

vi.mock("../localApi", () => ({
  ensureLocalApi: vi.fn(() => {
    throw new Error("ensureLocalApi not implemented in browser test");
  }),
  readLocalApi: readLocalApiMock,
}));

vi.mock("../assets/assetUrls", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../assets/assetUrls")>()),
  useAssetUrl: (_environmentId: string, resource: { _tag: string; path?: string }) =>
    resource._tag === "local-image" && resource.path ? resolveAssetPathMock(resource.path) : null,
}));

vi.mock("../previewStateStore", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../previewStateStore")>()),
  isPreviewSupportedInRuntime: () => true,
}));

vi.mock("../browser/openFileInPreview", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../browser/openFileInPreview")>()),
  openFileInPreview: openFileInPreviewMock,
  openUrlInPreview: openUrlInPreviewMock,
}));

import ChatMarkdown from "./ChatMarkdown";
import {
  serializeTableElementForChat,
  serializeTableElementToCsv,
  serializeTableElementToMarkdown,
} from "../markdown-clipboard";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { selectThreadRightPanelState, useRightPanelStore } from "../rightPanelStore";

const threadRef = {
  environmentId: EnvironmentId.make("environment-test"),
  threadId: ThreadId.make("thread-test"),
};

describe("ChatMarkdown", () => {
  it("profiles streamed Markdown updates in a visible and hidden window", async () => {
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    const original = Object.getOwnPropertyDescriptor(document, "visibilityState");
    let visibility = "visible";
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => visibility,
    });
    const body = Array.from(
      { length: 60 },
      (_, i) => "Paragraph " + i + " with **emphasis** and a `command`.",
    ).join("\n\n");
    let text = body;
    function update(streaming: boolean) {
      flushSync(() =>
        root.render(<ChatMarkdown text={text} cwd="/repo" isStreaming={streaming} />),
      );
    }
    const frame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    try {
      update(true);
      await frame();
      for (const state of ["visible", "hidden"]) {
        visibility = state;
        document.dispatchEvent(new Event("visibilitychange"));
        const originalParagraph = host.querySelector("p");
        const before = host.textContent;
        let removed = 0;
        let committedAt = 0;
        const observer = new MutationObserver((records) => {
          for (const record of records) removed += record.removedNodes.length;
          if (!committedAt && host.textContent?.endsWith(state + "23"))
            committedAt = performance.now();
        });
        observer.observe(host, { childList: true, characterData: true, subtree: true });
        const start = performance.now();
        for (let i = 0; i < 24; i++) {
          text += " " + state + i;
          update(true);
        }
        if (state === "visible") {
          await vi.waitFor(() => expect(committedAt).toBeGreaterThan(0));
          console.log(
            "markdown-burst visible through final DOM commit",
            (committedAt - start).toFixed(1),
            "ms",
            removed,
            "removed nodes",
          );
          expect(host.querySelector("p") === originalParagraph).toBe(true);
        } else {
          await frame();
          console.log("markdown-burst hidden", removed, "removed nodes");
          expect(host.textContent === before).toBe(true);
          visibility = "visible";
          document.dispatchEvent(new Event("visibilitychange"));
          await vi.waitFor(() => expect(host.textContent).toContain("hidden23"));
        }
        observer.disconnect();
        expect(removed).toBe(0);
      }
      visibility = "hidden";
      document.dispatchEvent(new Event("visibilitychange"));
      text += " pending";
      update(true);
      text += " final";
      update(false);
      expect(host.textContent).toContain("pending final");
    } finally {
      root.unmount();
      host.remove();
      if (original) Object.defineProperty(document, "visibilityState", original);
      else Reflect.deleteProperty(document, "visibilityState");
    }
  });

  afterEach(() => {
    openInPreferredEditorMock.mockClear();
    openFileInPreviewMock.mockClear();
    openUrlInPreviewMock.mockClear();
    contextMenuShowMock.mockReset();
    readLocalApiMock.mockClear();
    useRightPanelStore.setState({ byThreadKey: {} });
    localStorage.clear();
    document.body.innerHTML = "";
  });

  it("makes task-list checkboxes interactive when a change handler is provided", async () => {
    const onTaskListChange = vi.fn();
    const screen = await render(
      <ChatMarkdown
        text={"- [ ] Ship it"}
        cwd="/repo/project"
        onTaskListChange={onTaskListChange}
      />,
    );

    try {
      const checkbox = page.getByRole("checkbox", { name: "Toggle task" });
      await expect.element(checkbox).not.toBeDisabled();
      await checkbox.click();
      expect(onTaskListChange).toHaveBeenCalledWith({ markerOffset: 2, checked: true });
    } finally {
      await screen.unmount();
    }
  });

  it("typesets maths and leaves prices as text", async () => {
    const screen = await render(
      <ChatMarkdown text={"It costs $5 and $10, so $x^2$ is the area."} cwd="/repo/project" />,
    );

    try {
      await vi.waitFor(() => {
        expect(document.querySelector('[data-markdown-math="inline"] .katex')).not.toBeNull();
      });
      expect(document.querySelectorAll("[data-markdown-math]")).toHaveLength(1);
      expect(document.querySelector(".chat-markdown")?.textContent).toContain("$5 and $10");
    } finally {
      await screen.unmount();
    }
  });

  it("shows a mermaid fence as source while streaming and as a diagram once settled", async () => {
    const text = "```mermaid\ngraph TD\n  A --> B\n```";
    const screen = await render(<ChatMarkdown text={text} cwd="/repo/project" isStreaming />);

    try {
      expect(document.querySelector("[data-markdown-mermaid]")).toBeNull();
      await expect.element(page.getByRole("button", { name: "Show code" })).not.toBeInTheDocument();

      await screen.rerender(<ChatMarkdown text={text} cwd="/repo/project" />);
      await vi.waitFor(
        () => {
          expect(document.querySelector("[data-markdown-mermaid] svg")).not.toBeNull();
        },
        { timeout: 10_000 },
      );
      expect(document.querySelector("[data-markdown-mermaid] script")).toBeNull();

      await page.getByRole("button", { name: "Show code" }).click();
      expect(document.querySelector("[data-markdown-mermaid]")).toBeNull();
      await expect.element(page.getByRole("button", { name: "Show diagram" })).toBeVisible();
    } finally {
      await screen.unmount();
    }
  });

  it("rewrites file uri hrefs into direct paths before rendering", async () => {
    const filePath =
      "/Users/yashsingh/p/sco/claude-code-extract/src/utils/permissions/PermissionRule.ts";
    const screen = await render(
      <ChatMarkdown text={`[PermissionRule.ts](file://${filePath})`} cwd="/repo/project" />,
    );

    try {
      const link = page.getByRole("link", { name: "PermissionRule.ts" });
      await expect.element(link).toBeInTheDocument();
      await expect.element(link).toHaveAttribute("href", filePath);

      await link.click();

      await vi.waitFor(() => {
        expect(openInPreferredEditorMock).toHaveBeenCalledWith(expect.anything(), filePath);
      });
    } finally {
      await screen.unmount();
    }
  });

  it("keeps line anchors working after rewriting file uri hrefs", async () => {
    const filePath =
      "/Users/yashsingh/p/sco/claude-code-extract/src/utils/permissions/PermissionRule.ts";
    const screen = await render(
      <ChatMarkdown text={`[PermissionRule.ts:1](file://${filePath}#L1)`} cwd="/repo/project" />,
    );

    try {
      const link = page.getByRole("link", { name: "PermissionRule.ts · L1" });
      await expect.element(link).toBeInTheDocument();
      await expect.element(link).toHaveAttribute("href", `${filePath}:1`);

      await link.click();

      await vi.waitFor(() => {
        expect(openInPreferredEditorMock).toHaveBeenCalledWith(expect.anything(), `${filePath}:1`);
      });
    } finally {
      await screen.unmount();
    }
  });

  // Both of these used to be blanked by react-markdown's protocol allow-list:
  // it scans for a colon before any slash and treats what precedes it as a URL
  // scheme, so `notes.sql:7` looks like the scheme `notes.sql:` and `C:/x`
  // looks like `C:`. Neither is in the safe list, so the href became "" and the
  // link fell through to the external-link branch — which on desktop hands an
  // `<a target="_blank">` straight to the system browser.
  it("keeps a path:line link clickable rather than treating the colon as a scheme", async () => {
    const screen = await render(
      <ChatMarkdown text={"[notes.sql:7](notes.sql:7)"} cwd="/repo/project" />,
    );

    try {
      const link = page.getByRole("link", { name: /notes\.sql/ });
      await expect.element(link).toBeInTheDocument();
      await expect.element(link).toHaveClass(/chat-markdown-file-link/);
      await expect.element(link).not.toHaveAttribute("target", "_blank");
    } finally {
      await screen.unmount();
    }
  });

  it("keeps a Windows absolute path clickable rather than treating the drive as a scheme", async () => {
    const filePath = "C:/repo/project/notes.sql";
    const screen = await render(
      <ChatMarkdown text={`[notes.sql](${filePath})`} cwd="C:/repo/project" />,
    );

    try {
      const link = page.getByRole("link", { name: /notes\.sql/ });
      await expect.element(link).toBeInTheDocument();
      await expect.element(link).toHaveClass(/chat-markdown-file-link/);
      await expect.element(link).not.toHaveAttribute("target", "_blank");
    } finally {
      await screen.unmount();
    }
  });

  it("shows column information inline when present", async () => {
    const filePath =
      "/Users/yashsingh/p/sco/claude-code-extract/src/utils/permissions/PermissionRule.ts";
    const screen = await render(
      <ChatMarkdown text={`[PermissionRule.ts](file://${filePath}#L1C7)`} cwd="/repo/project" />,
    );

    try {
      const link = page.getByRole("link", { name: "PermissionRule.ts · L1:C7" });
      await expect.element(link).toBeInTheDocument();
      await expect.element(link).toHaveAttribute("href", `${filePath}:1:7`);

      await link.click();

      await vi.waitFor(() => {
        expect(openInPreferredEditorMock).toHaveBeenCalledWith(
          expect.anything(),
          `${filePath}:1:7`,
        );
      });
    } finally {
      await screen.unmount();
    }
  });

  it("disambiguates duplicate file basenames inline", async () => {
    const firstPath = "/Users/yashsingh/p/t3code/apps/web/src/components/chat/MessagesTimeline.tsx";
    const secondPath = "/Users/yashsingh/p/t3code/apps/web/src/components/MessagesTimeline.tsx";
    const screen = await render(
      <ChatMarkdown
        text={`See [MessagesTimeline.tsx](file://${firstPath}) and [MessagesTimeline.tsx](file://${secondPath}).`}
        cwd="/repo/project"
      />,
    );

    try {
      await expect
        .element(page.getByRole("link", { name: "MessagesTimeline.tsx · components/chat" }))
        .toBeInTheDocument();
      await expect
        .element(page.getByRole("link", { name: "MessagesTimeline.tsx · src/components" }))
        .toBeInTheDocument();
    } finally {
      await screen.unmount();
    }
  });

  it("reserves a screenshot's height across virtualized remounts and signed URL changes", async () => {
    const host = document.createElement("div");
    host.style.width = "760px";
    document.body.append(host);
    const root = createRoot(host);
    const mount = (version: number, height: number) => {
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1440" height="${height}"/>`;
      resolveAssetPathMock.mockReturnValueOnce(
        "data:image/svg+xml," + encodeURIComponent(svg) + "#" + version,
      );
      flushSync(() =>
        root.render(
          <ChatMarkdown
            key={version}
            text="![Shot](C:/shots/reserved.png)"
            cwd="/repo"
            threadRef={threadRef}
          />,
        ),
      );
      return host.querySelector("img")!;
    };
    try {
      const first = mount(1, 705);
      await vi.waitFor(() => expect(first.naturalHeight).toBe(705));
      const initialHeight = first.offsetHeight;
      expect(initialHeight).toBeGreaterThan(300);
      const second = mount(2, 1760);
      // Synchronous layout, before the new image has decoded.
      expect(second.offsetHeight).toBe(initialHeight);
      await vi.waitFor(() => expect(second.naturalHeight).toBe(1760));
      expect(second.offsetHeight).toBeGreaterThan(initialHeight);
      const updatedHeight = second.offsetHeight;
      expect(mount(3, 1760).offsetHeight).toBe(updatedHeight);
    } finally {
      root.unmount();
      host.remove();
    }
  });

  it("shows a picture an agent saved on the computer through a signed server link", async () => {
    const screen = await render(
      <ChatMarkdown
        text={"Here it is:\n\n![Settings after the fix](C:/Users/me/shots/settings.png)"}
        cwd="/repo/project"
        threadRef={threadRef}
      />,
    );

    try {
      const image = page.getByRole("img", { name: "Settings after the fix" });
      await expect.element(image).toBeInTheDocument();
      expect(image.element().getAttribute("src")).toBe(
        `https://server.test/api/assets/${encodeURIComponent("C:/Users/me/shots/settings.png")}`,
      );
      expect(resolveAssetPathMock).toHaveBeenCalledWith("C:/Users/me/shots/settings.png");
    } finally {
      await screen.unmount();
    }
  });

  it("shows a picture the agent only linked to, instead of a path the phone cannot open", async () => {
    const screen = await render(
      <ChatMarkdown
        text={"See [the new header](C:/Users/me/shots/header.png)."}
        cwd="/repo/project"
        threadRef={threadRef}
      />,
    );
    try {
      const image = page.getByRole("img", { name: "the new header" });
      await expect.element(image).toBeInTheDocument();
      expect(image.element().getAttribute("src")).toBe(
        `https://server.test/api/assets/${encodeURIComponent("C:/Users/me/shots/header.png")}`,
      );
    } finally {
      await screen.unmount();
    }
  });

  it("never sends a network path to the server as a local picture", async () => {
    resolveAssetPathMock.mockClear();
    const screen = await render(
      <ChatMarkdown
        text={"![x](//evil.example/share/x.png)"}
        cwd="/repo/project"
        threadRef={threadRef}
      />,
    );
    try {
      expect(resolveAssetPathMock).not.toHaveBeenCalled();
    } finally {
      await screen.unmount();
    }
  });

  it("keeps normal web links unchanged", async () => {
    const screen = await render(
      <ChatMarkdown text="[OpenAI](https://openai.com/docs)" cwd="/repo/project" />,
    );

    try {
      const link = page.getByRole("link", { name: "OpenAI" });
      await expect.element(link).toBeInTheDocument();
      await expect.element(link).toHaveAttribute("href", "https://openai.com/docs");
      await expect.element(link).toHaveAttribute("target", "_blank");
      const favicon = link.element().querySelector<HTMLElement>(".chat-markdown-link-favicon");
      const leading = link.element().querySelector<HTMLElement>(".chat-markdown-link-leading");
      expect(favicon).not.toBeNull();
      expect(leading).not.toBeNull();
      expect(leading?.contains(favicon)).toBe(true);
      expect(getComputedStyle(leading!).display).toBe("inline");
      expect(getComputedStyle(leading!).whiteSpace).toBe("nowrap");
      expect(getComputedStyle(favicon!).verticalAlign).not.toBe("baseline");
      expect(leading?.textContent).toBe("O");
      expect(link.element().textContent).toBe("OpenAI");
      expect(getComputedStyle(link.element()).textDecorationLine).toBe("none");
      expect(link.element().querySelector("img, svg")?.getBoundingClientRect().width).toBe(14);
      await link.hover();
      expect(getComputedStyle(link.element()).backgroundImage).not.toBe("none");
      await expect.element(page.getByText("https://openai.com/docs")).toBeVisible();
    } finally {
      await screen.unmount();
    }
  });

  it("opens web links in the integrated browser from the context menu", async () => {
    contextMenuShowMock.mockResolvedValue("open-in-browser");
    const screen = await render(
      <ChatMarkdown
        text="[OpenAI](https://openai.com/docs)"
        cwd="/repo/project"
        threadRef={threadRef}
      />,
    );

    try {
      const link = page.getByRole("link", { name: "OpenAI" }).element();
      link.dispatchEvent(
        new MouseEvent("contextmenu", {
          bubbles: true,
          cancelable: true,
          clientX: 12,
          clientY: 24,
        }),
      );

      await vi.waitFor(() => {
        expect(contextMenuShowMock).toHaveBeenCalled();
        expect(openUrlInPreviewMock).toHaveBeenCalledWith(threadRef, "https://openai.com/docs");
      });
    } finally {
      await screen.unmount();
    }
  });

  it("offers integrated browser opening for HTML file links", async () => {
    contextMenuShowMock.mockResolvedValue("open-in-browser");
    const filePath = "/repo/project/report.html";
    const screen = await render(
      <ChatMarkdown text="[report.html](report.html)" cwd="/repo/project" threadRef={threadRef} />,
    );

    try {
      const link = page.getByRole("link", { name: "report.html" }).element();
      link.dispatchEvent(
        new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 4, clientY: 8 }),
      );

      await vi.waitFor(() => {
        expect(contextMenuShowMock).toHaveBeenCalledWith(
          expect.arrayContaining([
            expect.objectContaining({
              id: "open-in-browser",
              label: "Open in integrated browser",
            }),
          ]),
          { x: 4, y: 8 },
        );
        expect(openFileInPreviewMock).toHaveBeenCalledWith(threadRef, filePath);
      });
    } finally {
      await screen.unmount();
    }
  });

  it("opens code file links in the right-panel file preview", async () => {
    const screen = await render(
      <ChatMarkdown
        text="[ChatMarkdown.tsx](apps/web/src/components/ChatMarkdown.tsx#L978)"
        cwd="/repo/project"
        threadRef={threadRef}
      />,
    );

    try {
      await page.getByRole("link", { name: "ChatMarkdown.tsx · L978" }).click();

      await vi.waitFor(() => {
        expect(
          selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, threadRef),
        ).toMatchObject({
          isOpen: true,
          activeSurfaceId: "file:apps/web/src/components/ChatMarkdown.tsx",
          surfaces: [
            expect.objectContaining({
              relativePath: "apps/web/src/components/ChatMarkdown.tsx",
              revealLine: 978,
              revealRequestId: 1,
            }),
          ],
        });
        expect(openInPreferredEditorMock).not.toHaveBeenCalled();
        expect(openFileInPreviewMock).not.toHaveBeenCalled();
      });
    } finally {
      await screen.unmount();
    }
  });

  it("opens HTML and PDF file links in the integrated browser preview", async () => {
    const screen = await render(
      <ChatMarkdown
        text="[report.html](report.html) [report.pdf](report.pdf)"
        cwd="/repo/project"
        threadRef={threadRef}
      />,
    );

    try {
      await page.getByRole("link", { name: "report.html" }).click();
      await page.getByRole("link", { name: "report.pdf" }).click();

      await vi.waitFor(() => {
        expect(openFileInPreviewMock).toHaveBeenNthCalledWith(
          1,
          threadRef,
          "/repo/project/report.html",
        );
        expect(openFileInPreviewMock).toHaveBeenNthCalledWith(
          2,
          threadRef,
          "/repo/project/report.pdf",
        );
        expect(openInPreferredEditorMock).not.toHaveBeenCalled();
      });
    } finally {
      await screen.unmount();
    }
  });

  it("keeps opening file links in the editor from the context menu", async () => {
    contextMenuShowMock.mockResolvedValue("open");
    const filePath = "/repo/project/src/index.ts";
    const screen = await render(
      <ChatMarkdown text="[index.ts](src/index.ts)" cwd="/repo/project" threadRef={threadRef} />,
    );

    try {
      page
        .getByRole("link", { name: "index.ts" })
        .element()
        .dispatchEvent(
          new MouseEvent("contextmenu", {
            bubbles: true,
            cancelable: true,
            clientX: 4,
            clientY: 8,
          }),
        );

      await vi.waitFor(() => {
        expect(openInPreferredEditorMock).toHaveBeenCalledWith(expect.anything(), filePath);
      });
    } finally {
      await screen.unmount();
    }
  });

  it("keeps a favicon with the leading segment of a wrapping URL", async () => {
    const url = "https://github.com/pingdotgg/t3code/pull/3017/changes";
    const screen = await render(
      <div style={{ width: 180 }}>
        <ChatMarkdown text={`[${url}](${url})`} cwd="/repo/project" />
      </div>,
    );

    try {
      const link = page.getByRole("link", { name: url });
      const leading = link.element().querySelector<HTMLElement>(".chat-markdown-link-leading");
      const favicon = link.element().querySelector<HTMLElement>(".chat-markdown-link-favicon");
      expect(leading).not.toBeNull();
      expect(favicon).not.toBeNull();
      expect(leading?.contains(favicon)).toBe(true);
      expect(leading?.textContent).toBe("https://");
      expect(getComputedStyle(leading!).display).toBe("inline");
      expect(getComputedStyle(leading!).whiteSpace).toBe("nowrap");
      expect(getComputedStyle(favicon!).verticalAlign).not.toBe("baseline");
      expect(link.element().textContent).toBe(url);
      expect(link.element().querySelectorAll("wbr").length).toBeGreaterThan(0);
      const markdownRoot = link.element().closest<HTMLElement>(".chat-markdown");
      expect(markdownRoot).not.toBeNull();
      expect(markdownRoot!.scrollWidth).toBeLessThanOrEqual(markdownRoot!.clientWidth);
    } finally {
      await screen.unmount();
    }
  });

  it("renders file links with the shared file tag chip treatment", async () => {
    const screen = await render(
      <ChatMarkdown text="[package.json](path/to/package.json)" cwd="/repo/project" />,
    );

    try {
      const link = page.getByRole("link", { name: "package.json" });
      await expect.element(link).toHaveClass(/chat-markdown-file-link/);
      const element = document.querySelector<HTMLElement>(".chat-markdown-file-link");
      expect(element?.querySelector("img, svg")).not.toBeNull();
      expect(getComputedStyle(element!).display).toBe("inline-flex");
      expect(getComputedStyle(element!).textDecorationLine).toBe("none");
      expect(getComputedStyle(element!).borderStyle).toBe("solid");
      expect(getComputedStyle(element!).userSelect).not.toBe("none");
    } finally {
      await screen.unmount();
    }
  });

  it("renders sanitized details with the design-system collapsible", async () => {
    const source = [
      "<details open>",
      "<summary>Expandable details section</summary>",
      "",
      "This content includes **formatted text**.",
      "",
      '<span title="native tooltip should be stripped">Safe inline HTML</span>',
      "<script>window.__unsafeMarkdownScript = true</script>",
      "</details>",
    ].join("\n");
    const screen = await render(<ChatMarkdown text={source} cwd="/repo/project" />);

    try {
      const details = document.querySelector<HTMLElement>("[data-markdown-details]");
      const trigger = page.getByRole("button", { name: "Expandable details section" });
      expect(details).not.toBeNull();
      expect(details?.tagName).toBe("DIV");
      await expect.element(trigger).toHaveAttribute("aria-expanded", "true");
      expect(details?.querySelector("strong")?.textContent).toBe("formatted text");
      expect(details?.querySelector("script")).toBeNull();
      expect(details?.querySelector("[title]")).toBeNull();

      await trigger.click();
      await expect.element(trigger).toHaveAttribute("aria-expanded", "false");
      await trigger.click();
      await expect.element(trigger).toHaveAttribute("aria-expanded", "true");
    } finally {
      await screen.unmount();
    }
  });

  it("renders footnotes as same-document references", async () => {
    const source = [
      "A claim with supporting context.[^context]",
      "",
      "[^context]: Supporting **footnote text**.",
    ].join("\n");
    const screen = await render(<ChatMarkdown text={source} cwd="/repo/project" />);

    try {
      const reference = document.querySelector<HTMLAnchorElement>(
        '.chat-markdown a[data-footnote-ref=""]',
      );
      const footnotes = document.querySelector<HTMLElement>(
        ".chat-markdown section[data-footnotes]",
      );
      expect(reference).not.toBeNull();
      expect(reference?.getAttribute("href")).toMatch(/^#user-content-fn-/);
      expect(reference?.hasAttribute("target")).toBe(false);
      expect(footnotes).not.toBeNull();
      expect(footnotes?.querySelector("strong")?.textContent).toBe("footnote text");
      expect(footnotes?.querySelector<HTMLAnchorElement>("a[data-footnote-backref]")?.target).toBe(
        "",
      );
    } finally {
      await screen.unmount();
    }
  });

  it("navigates hash links within the clicked markdown message", async () => {
    const source = [
      "A claim with supporting context.[^context]",
      "",
      "[^context]: Supporting footnote text.",
    ].join("\n");
    const originalUrl = window.location.href;
    const scrollIntoView = vi
      .spyOn(HTMLElement.prototype, "scrollIntoView")
      .mockImplementation(() => undefined);
    const screen = await render(
      <div>
        <ChatMarkdown text={source} cwd="/repo/project" />
        <ChatMarkdown text={source} cwd="/repo/project" />
      </div>,
    );

    try {
      const markdownRoots = document.querySelectorAll<HTMLElement>(".chat-markdown");
      const secondRoot = markdownRoots[1];
      const secondReference =
        secondRoot?.querySelector<HTMLAnchorElement>('a[data-footnote-ref=""]');
      const secondFootnote = secondRoot?.querySelector<HTMLElement>(
        "section[data-footnotes] li[id]",
      );
      expect(secondReference).not.toBeNull();
      expect(secondFootnote).not.toBeNull();

      secondReference?.click();

      expect(scrollIntoView).toHaveBeenCalledTimes(1);
      expect(scrollIntoView.mock.instances[0]).toBe(secondFootnote);
      expect(window.location.hash).toBe(secondReference?.hash);

      const secondBackref = secondRoot?.querySelector<HTMLAnchorElement>(
        "a[data-footnote-backref]",
      );
      expect(secondBackref).not.toBeNull();
      secondBackref?.click();

      const secondReferenceTarget = secondReference?.closest<HTMLElement>("[id]");
      expect(scrollIntoView).toHaveBeenCalledTimes(2);
      expect(scrollIntoView.mock.instances[1]).toBe(secondReferenceTarget);
    } finally {
      scrollIntoView.mockRestore();
      window.history.replaceState(window.history.state, "", originalUrl);
      await screen.unmount();
    }
  });

  describe("code block chrome", () => {
    it("shows icon-only language titles, text fallbacks, and filename overrides", async () => {
      const source = [
        "```ts",
        "const a = 1;",
        "```",
        "",
        '```ts title="src/main.ts"',
        "const b = 2;",
        "```",
        "",
        "```text",
        "plain",
        "```",
      ].join("\n");
      const screen = await render(<ChatMarkdown text={source} cwd="/repo/project" />);

      try {
        const titles = [...document.querySelectorAll(".chat-markdown-codeblock-title")];
        expect(titles).toHaveLength(3);

        // Language with a known icon: icon XOR text — never the redundant pair.
        const languageOnly = titles[0]!;
        const hasIcon = languageOnly.querySelector("svg[data-pierre-icon]") != null;
        const hasText = (languageOnly.textContent ?? "").includes("ts");
        expect(hasIcon || hasText).toBe(true);
        expect(hasIcon && hasText).toBe(false);
        if (hasIcon) {
          const languageTrigger = page.getByLabelText("Language: ts").first();
          await languageTrigger.hover();
          await vi.waitFor(() => {
            const tooltip = document.querySelector<HTMLElement>('[data-slot="tooltip-popup"]');
            expect(tooltip?.textContent).toContain("ts");
          });
        }

        // Explicit filename: text always shown.
        expect(titles[1]!.textContent).toBe("src/main.ts");

        // Unknown language: no icon attempt, text label.
        expect(titles[2]!.querySelector("svg[data-pierre-icon]")).toBeNull();
        expect(titles[2]!.textContent).toBe("text");
      } finally {
        await screen.unmount();
      }
    });

    it("toggles line wrapping per block", async () => {
      const screen = await render(
        <ChatMarkdown text={'```ts\nconst x = "long";\n```'} cwd="/repo/project" />,
      );

      try {
        const block = document.querySelector(".chat-markdown-codeblock");
        expect(block?.getAttribute("data-wrap")).toBe("false");

        const toggle = page.getByRole("button", { name: "Wrap lines" });
        await expect.element(toggle).not.toHaveAttribute("title");
        await toggle.hover();
        await vi.waitFor(() => {
          const tooltip = document.querySelector<HTMLElement>('[data-slot="tooltip-popup"]');
          expect(tooltip?.textContent).toContain("Wrap lines");
        });
        await toggle.click();
        expect(block?.getAttribute("data-wrap")).toBe("true");

        await page.getByRole("button", { name: "Disable line wrap" }).click();
        expect(block?.getAttribute("data-wrap")).toBe("false");
      } finally {
        await screen.unmount();
      }
    });
  });

  it("scrolls wide tables horizontally instead of letter-wrapping cells", async () => {
    const header = `| ${Array.from({ length: 8 }, (_, i) => `ColumnHeading${i}`).join(" | ")} |`;
    const separator = `| ${Array.from({ length: 8 }, () => "---").join(" | ")} |`;
    const row = `| ${Array.from({ length: 8 }, () => "averylongunbrokencellvalue@example-domain.com").join(" | ")} |`;
    const screen = await render(
      <ChatMarkdown text={[header, separator, row].join("\n")} cwd="/repo/project" />,
    );

    try {
      const viewport = document.querySelector(
        '.chat-markdown-table-container [data-slot="scroll-area-viewport"]',
      );
      expect(viewport).not.toBeNull();
      expect(viewport!.querySelector("table")).not.toBeNull();
      // Content exceeds the container — the scroll-fade viewport scrolls
      // horizontally rather than squishing columns.
      expect(viewport!.scrollWidth).toBeGreaterThan(viewport!.clientWidth);
      // And cells keep their longest word intact instead of breaking mid-word.
      const cell = viewport!.querySelector("td");
      expect(cell!.getBoundingClientRect().width).toBeGreaterThan(100);
    } finally {
      await screen.unmount();
    }
  });

  describe("table chrome", () => {
    const longCell =
      "This service has been experiencing intermittent latency spikes during peak traffic hours and the on-call team is investigating.";

    it("expands cells by default and supports collapsing them from the footer toggle", async () => {
      const source = ["| Name | Notes |", "| --- | --- |", `| api | ${longCell} |`].join("\n");
      const screen = await render(<ChatMarkdown text={source} cwd="/repo/project" />);

      try {
        const container = document.querySelector(".chat-markdown-table-container");
        expect(container?.getAttribute("data-expanded")).toBe("true");
        await page.getByRole("button", { name: "Collapse table cells" }).click();

        const noteCell = [...document.querySelectorAll(".chat-markdown td")].at(-1)!;
        expect(getComputedStyle(noteCell).whiteSpace).toBe("nowrap");
        expect(noteCell.scrollWidth).toBeGreaterThan(noteCell.clientWidth);

        const expandButton = page.getByRole("button", { name: "Expand table cells" });
        await expect.element(expandButton).not.toHaveAttribute("title");
        await expandButton.hover();
        await vi.waitFor(() => {
          const tooltip = document.querySelector<HTMLElement>('[data-slot="tooltip-popup"]');
          expect(tooltip?.textContent).toContain("Expand table cells");
        });
        await expandButton.click();
        expect(container?.getAttribute("data-expanded")).toBe("true");
        expect(getComputedStyle(noteCell).whiteSpace).not.toBe("nowrap");

        await page.getByRole("button", { name: "Collapse table cells" }).click();
        expect(container?.getAttribute("data-expanded")).toBe("false");

        const copyButton = page.getByRole("button", { name: "Copy table" });
        await expect.element(copyButton).not.toHaveAttribute("title");
        await copyButton.hover();
        await vi.waitFor(() => {
          const tooltip = document.querySelector<HTMLElement>('[data-slot="tooltip-popup"]');
          expect(tooltip?.textContent).toContain("Copy table");
        });
        expect(document.querySelector(".chat-markdown [title]")).toBeNull();
      } finally {
        await screen.unmount();
      }
    });

    it("preserves the table toggle when streamed content updates", async () => {
      const source = ["| Name | Notes |", "| --- | --- |", `| api | ${longCell} |`].join("\n");
      const screen = await render(<ChatMarkdown text={source} cwd="/repo/project" />);
      try {
        await page.getByRole("button", { name: "Collapse table cells" }).click();
        await screen.rerender(
          <ChatMarkdown text={`${source}\n\nMore content`} cwd="/repo/project" />,
        );
        await expect
          .element(page.getByRole("button", { name: "Expand table cells" }))
          .toBeInTheDocument();
        await page.getByRole("button", { name: "Expand table cells" }).click();
        await screen.rerender(
          <ChatMarkdown text={`${source}\n\nUpdated content`} cwd="/repo/project" />,
        );
        await expect
          .element(page.getByRole("button", { name: "Collapse table cells" }))
          .toBeInTheDocument();
      } finally {
        await screen.unmount();
      }
    });

    it("shows every cell in full when expanded", async () => {
      const source = [
        "| # | What we want | Where we stand today |",
        "| --- | --- | --- |",
        `| 1 | Templates so setup is not a blank page | ${longCell} |`,
      ].join("\n");
      const screen = await render(<ChatMarkdown text={source} cwd="/repo/project" />);

      try {
        const viewport = document.querySelector(
          '.chat-markdown-table-container [data-slot="scroll-area-viewport"]',
        )!;
        // Every cell wraps in full — nothing is ellipsised or clipped — and the
        // table fits the container, so no sideways scrolling is needed.
        [...document.querySelectorAll(".chat-markdown th, .chat-markdown td")].forEach((cell) => {
          expect(cell.scrollWidth).toBeLessThanOrEqual(cell.clientWidth + 1);
        });
        expect(viewport.scrollWidth).toBeLessThanOrEqual(viewport.clientWidth + 1);
      } finally {
        await screen.unmount();
      }
    });

    it("keeps expanded columns readable and scrollable when there are too many", async () => {
      const source = [
        "| ID | Owner | Status | Priority | Region | Summary | Long Description | Metrics | Payload | Notes |",
        "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
        '| 1001 | Ada Lovelace | Active | High | us-west-2 | Payment workflow migration | This cell has enough text to wrap across several lines when expanded without shrinking its column. | Requests: 128,440; Error rate: 0.04%; P95: 212ms | `{ "feature": "billing", "version": 3 }` | Needs post-release monitoring for 24 hours. |',
      ].join("\n");
      const screen = await render(<ChatMarkdown text={source} cwd="/repo/project" />);

      try {
        const viewport = document.querySelector(
          '.chat-markdown-table-container [data-slot="scroll-area-viewport"]',
        )!;
        expect(viewport.scrollWidth).toBeGreaterThan(viewport.clientWidth);

        // Columns never collapse below their longest word, so the table stays
        // legible and the rest of it is reachable by scrolling right.
        [...document.querySelectorAll(".chat-markdown td")].forEach((cell) => {
          expect(cell.scrollWidth).toBeLessThanOrEqual(cell.clientWidth + 1);
        });
        expect(viewport.scrollWidth).toBeGreaterThan(viewport.clientWidth);
        viewport.scrollLeft = viewport.scrollWidth;
        expect(viewport.scrollLeft).toBeGreaterThan(0);
      } finally {
        await screen.unmount();
      }
    });

    it("lets assistant tables run wider than the reading column", async () => {
      const columns = ["Name", "Owner", "Status", "Region", "Summary", "Notes"];
      const source = [
        `| ${columns.join(" | ")} |`,
        `| ${columns.map(() => "---").join(" | ")} |`,
        `| api | Ada Lovelace | Active | us-west-2 | Payment workflow migration | ${longCell} |`,
      ].join("\n");
      const screen = await render(
        // Mirrors the timeline row: a full-width inline-size container holding
        // the centred max-w-3xl reading column.
        <div className="chat-timeline-row" style={{ width: "1200px" }}>
          <div className="mx-auto w-full min-w-0 max-w-3xl">
            <ChatMarkdown text={source} cwd="/repo/project" className="chat-markdown-wide-tables" />
          </div>
        </div>,
      );

      try {
        const shell = document.querySelector<HTMLElement>(".chat-timeline-row")!;
        const column = shell.firstElementChild as HTMLElement;
        const container = document.querySelector<HTMLElement>(".chat-markdown-table-container")!;

        const shellRight = shell.getBoundingClientRect().right;
        const columnRight = column.getBoundingClientRect().right;
        const tableRight = container.getBoundingClientRect().right;

        // Wider than the text column, but never past the room beside it.
        expect(tableRight).toBeGreaterThan(columnRight + 1);
        expect(tableRight).toBeLessThanOrEqual(shellRight + 1);
      } finally {
        await screen.unmount();
      }
    });

    it("exports tables as markdown and csv", async () => {
      const source = [
        "| Name | Count |",
        "| --- | ---: |",
        '| widget, "deluxe" | 2 |',
        "| plain | 1 |",
      ].join("\n");
      const screen = await render(<ChatMarkdown text={source} cwd="/repo/project" />);

      try {
        const table = document.querySelector(".chat-markdown table")!;
        expect(serializeTableElementToMarkdown(table)).toBe(
          ["| Name | Count |", "| --- | ---: |", '| widget, "deluxe" | 2 |', "| plain | 1 |"].join(
            "\n",
          ),
        );
        expect(serializeTableElementToCsv(table)).toBe(
          ["Name,Count", '"widget, ""deluxe""",2', "plain,1"].join("\n"),
        );
      } finally {
        await screen.unmount();
      }
    });

    it("lines a table up with spaces for chat apps, counting wide characters twice", async () => {
      const source = [
        "| City | Amount |",
        "| --- | ---: |",
        "| **Oslo** | 1,200 |",
        "| 東京 | 5 |",
        "| 🇺🇸 `NYC` | 12 |",
      ].join("\n");
      const screen = await render(<ChatMarkdown text={source} cwd="/repo/project" />);

      try {
        const table = document.querySelector(".chat-markdown table")!;
        const aligned = [
          "City    Amount",
          "------  ------",
          "Oslo     1,200",
          "東京         5",
          "🇺🇸 NYC      12",
        ].join("\n");
        expect(serializeTableElementForChat(table)).toEqual({
          text: `\`\`\`\n${aligned}\n\`\`\``,
          html: `<meta charset="utf-8"><pre>${aligned}</pre>`,
        });
      } finally {
        await screen.unmount();
      }
    });

    it("copies a table as text and as an image from the copy menu", async () => {
      const source = ["| Name | Count |", "| --- | ---: |", "| alpha | 2 |"].join("\n");
      const written: ClipboardItem[] = [];
      const write = vi
        .spyOn(navigator.clipboard, "write")
        .mockImplementation(async (items: ClipboardItems) => {
          written.push(...items);
        });
      const screen = await render(<ChatMarkdown text={source} cwd="/repo/project" />);

      try {
        await page.getByRole("button", { name: "Copy table" }).click();
        await page.getByRole("menuitem", { name: "Copy as text" }).click();
        await vi.waitFor(() => expect(written).toHaveLength(1));
        const textItem = written[0]!;
        expect(textItem.types).toEqual(["text/plain", "text/html"]);
        expect(await (await textItem.getType("text/plain")).text()).toBe(
          ["```", "Name   Count", "-----  -----", "alpha      2", "```"].join("\n"),
        );

        await page.getByRole("button", { name: "Copied" }).click();
        await page.getByRole("menuitem", { name: "Copy as image" }).click();
        await vi.waitFor(() => expect(written).toHaveLength(2));
        const imageItem = written[1]!;
        expect(imageItem.types).toEqual(["image/png"]);
        const png = await imageItem.getType("image/png");
        expect(png.type).toBe("image/png");
        const bitmap = await createImageBitmap(png);
        const table = document.querySelector(".chat-markdown table")!.getBoundingClientRect();
        expect(bitmap.width).toBeGreaterThan(table.width);
        expect(bitmap.height).toBeGreaterThan(table.height);
      } finally {
        write.mockRestore();
        await screen.unmount();
      }
    });
  });

  describe("copying rendered markdown", () => {
    function copySelectedMarkdown(): { text: string; html: string } {
      const root = document.querySelector(".chat-markdown");
      if (!root) throw new Error("chat-markdown root not rendered");
      const selection = window.getSelection();
      if (!selection) throw new Error("selection unavailable");
      selection.removeAllRanges();
      const range = document.createRange();
      range.selectNodeContents(root);
      selection.addRange(range);

      const clipboardData = new DataTransfer();
      root.dispatchEvent(
        new ClipboardEvent("copy", { clipboardData, bubbles: true, cancelable: true }),
      );
      selection.removeAllRanges();
      return {
        text: clipboardData.getData("text/plain"),
        html: clipboardData.getData("text/html"),
      };
    }

    it("round-trips links, emphasis, and inline code", async () => {
      const screen = await render(
        <ChatMarkdown
          text="Check out [Anthropic](https://anthropic.com), **bold**, *italic*, and `code`."
          cwd="/repo/project"
        />,
      );

      try {
        const { text, html } = copySelectedMarkdown();
        expect(text).toBe(
          "Check out [Anthropic](https://anthropic.com), **bold**, *italic*, and `code`.",
        );
        expect(html).toContain('href="https://anthropic.com"');
      } finally {
        await screen.unmount();
      }
    });

    it("round-trips block structure: headings, lists, quotes, and fences", async () => {
      const source = [
        "## Heading",
        "",
        "- first",
        "- second",
        "  - nested",
        "",
        "1. one",
        "2. two",
        "",
        "- [x] done",
        "- [ ] todo",
        "",
        "> quoted",
        "",
        "```ts",
        "const x = 1;",
        "",
        "const y = 2;",
        "```",
      ].join("\n");
      const screen = await render(<ChatMarkdown text={source} cwd="/repo/project" />);

      try {
        const { text } = copySelectedMarkdown();
        expect(text).toBe(source);
      } finally {
        await screen.unmount();
      }
    });

    it("round-trips tables with alignment", async () => {
      const source = ["| Name | Count |", "| --- | ---: |", "| a | 1 |", "| b | 2 |"].join("\n");
      const screen = await render(<ChatMarkdown text={source} cwd="/repo/project" />);

      try {
        const { text } = copySelectedMarkdown();
        expect(text).toBe(source);
      } finally {
        await screen.unmount();
      }
    });

    it("round-trips details rendered through the collapsible", async () => {
      const source = [
        "<details open>",
        "<summary>Expandable details section</summary>",
        "",
        "This content includes **formatted text**.",
        "</details>",
      ].join("\n");
      const screen = await render(<ChatMarkdown text={source} cwd="/repo/project" />);

      try {
        const { text } = copySelectedMarkdown();
        expect(text).toBe(source);
      } finally {
        await screen.unmount();
      }
    });

    it("excludes the code block header chrome from copied markdown", async () => {
      const source = ["```ts", "const x = 1;", "```"].join("\n");
      const screen = await render(<ChatMarkdown text={source} cwd="/repo/project" />);

      try {
        const { text } = copySelectedMarkdown();
        expect(text).toBe(source);
      } finally {
        await screen.unmount();
      }
    });

    it("copies file links as markdown and skips UI affordances", async () => {
      const filePath = "/Users/yashsingh/p/t3code/src/utils/permissions/PermissionRule.ts";
      const screen = await render(
        <ChatMarkdown
          text={`See [PermissionRule.ts](file://${filePath}) for details.`}
          cwd="/repo/project"
        />,
      );

      try {
        const { text, html } = copySelectedMarkdown();
        expect(text).toBe(
          `See [PermissionRule.ts](/Users/yashsingh/p/t3code/src/utils/permissions/PermissionRule.ts) for details.`,
        );
        expect(html).toContain("PermissionRule.ts");
        expect(html).not.toContain("<img");
      } finally {
        await screen.unmount();
      }
    });

    it("copies skill and file chips with source encodings that recreate composer chips", async () => {
      const source =
        "Use $agent-browser with [package.json](path/to/package.json) before continuing.";
      const screen = await render(
        <ChatMarkdown
          text={source}
          cwd="/repo/project"
          skills={[{ name: "agent-browser", displayName: "Agent Browser" }]}
        />,
      );

      try {
        const root = document.querySelector(".chat-markdown")!;
        const selection = window.getSelection()!;
        selection.removeAllRanges();
        const range = document.createRange();
        range.selectNodeContents(root);
        selection.addRange(range);
        expect(selection.toString()).toContain("Agent Browser");
        expect(selection.toString()).toContain("package.json");
        selection.removeAllRanges();

        const { text, html } = copySelectedMarkdown();
        expect(text).toBe(source);
        expect(html).toContain("Agent Browser");
        expect(html).toContain("package.json");
        expect(html).not.toContain("<img");
      } finally {
        await screen.unmount();
      }
    });
  });
});
