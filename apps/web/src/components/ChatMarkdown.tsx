import { DiffsHighlighter, getSharedHighlighter, SupportedLanguages } from "@pierre/diffs";
import {
  CheckIcon,
  ChevronRightIcon,
  CodeIcon,
  CopyIcon,
  GlobeIcon,
  Maximize2Icon,
  Minimize2Icon,
  WorkflowIcon,
  WrapTextIcon,
} from "lucide-react";
import type { EnvironmentId, ScopedThreadRef, ServerProviderSkill } from "@t3tools/contracts";
import { resolveOwningWorkspaceRoot } from "@t3tools/shared/path";
import { parseSideChatLinkTarget } from "@t3tools/shared/sideChat";
import React, {
  Children,
  Suspense,
  lazy,
  type ClipboardEvent as ReactClipboardEvent,
  type ComponentProps,
  type MouseEvent as ReactMouseEvent,
  isValidElement,
  use,
  useCallback,
  memo,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { Components } from "react-markdown";
import ReactMarkdown from "react-markdown";
import { defaultUrlTransform } from "react-markdown";
import rehypeRaw from "rehype-raw";
import rehypeSanitize from "rehype-sanitize";
import remarkBreaks from "remark-breaks";
import remarkGfm from "remark-gfm";
import { renderSkillInlineMarkdownChildren } from "./chat/SkillInlineText";
import { RenderErrorBoundary } from "./RenderErrorBoundary";
import { MarkdownMath } from "./chat/MarkdownMath";
import { openExpandedImage } from "./chat/expandedImageStore";
import { ChatImage } from "./chat/ChatImage";
import { MERMAID_FENCE_LANGUAGE, mermaidFenceView } from "../lib/markdownDiagram";
import { CHAT_FILE_TAG_CHIP_CLASS_NAME, FileTagChipContent } from "./chat/FileTagChip";
import { PierreEntryIcon } from "./chat/PierreEntryIcon";
import { hasSpecificPierreIconForFileName, syntheticFileNameForLanguageId } from "../pierre-icons";
import { Tooltip, TooltipPopup, TooltipTrigger } from "./ui/tooltip";
import { Button } from "./ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "./ui/collapsible";
import { ScrollArea } from "./ui/scroll-area";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "./ui/menu";
import { stackedThreadToast, toastManager } from "./ui/toast";
import { openInPreferredEditor } from "../editorPreferences";
import { resolveDiffThemeName, type DiffThemeName } from "../lib/diffRendering";
import { fnv1a32 } from "../lib/diffRendering";
import { LRUCache } from "../lib/lruCache";
import { localImageLinkPath, localImagePathFromHref } from "@t3tools/shared/localImage";
import { useAssetUrl } from "../assets/assetUrls";
import { CHAT_MARKDOWN_SANITIZE_SCHEMA } from "../lib/chatMarkdownSanitize";
import { mathKind, remarkChatMath } from "../lib/markdownMath";
import { useTheme } from "../hooks/useTheme";
import { useClientSetting } from "../hooks/useSettings";
import {
  chatMarkdownClipboardPayload,
  serializeTableElementForChat,
  serializeTableElementToCsv,
  serializeTableElementToMarkdown,
} from "../markdown-clipboard";
import {
  canWriteClipboardItems,
  writeClipboardPng,
  writeClipboardTextAndHtml,
} from "../lib/richClipboard";
import {
  normalizeMarkdownLinkDestination,
  resolveMarkdownFileLinkMeta,
  resolveMarkdownFileLinkTarget,
  rewriteMarkdownFileUriHref,
} from "../markdown-links";
import {
  selectProjectsAcrossEnvironments,
  selectThreadShellsAcrossEnvironments,
  useStore,
} from "../store";
import { readLocalApi } from "../localApi";
import { cn } from "../lib/utils";
import { useRightPanelStore } from "../rightPanelStore";
import { isPreviewSupportedInRuntime } from "../previewStateStore";
import {
  isBrowserPreviewFile,
  openFileInPreview,
  openUrlInPreview,
} from "../browser/openFileInPreview";

interface ChatMarkdownProps {
  text: string;
  cwd: string | undefined;
  threadRef?: ScopedThreadRef | undefined;
  onTaskListChange?: ((input: { markerOffset: number; checked: boolean }) => void) | undefined;
  isStreaming?: boolean;
  skills?: ReadonlyArray<Pick<ServerProviderSkill, "name" | "displayName">>;
  className?: string;
  /** Treat single newlines as hard breaks — chat-style user input. */
  lineBreaks?: boolean;
}

const EMPTY_MARKDOWN_SKILLS: ReadonlyArray<Pick<ServerProviderSkill, "name" | "displayName">> = [];

const CODE_FENCE_LANGUAGE_REGEX = /(?:^|\s)language-([^\s]+)/;
const MAX_HIGHLIGHT_CACHE_ENTRIES = 500;
const MAX_HIGHLIGHT_CACHE_MEMORY_BYTES = 50 * 1024 * 1024;
const highlightedCodeCache = new LRUCache<string>(
  MAX_HIGHLIGHT_CACHE_ENTRIES,
  MAX_HIGHLIGHT_CACHE_MEMORY_BYTES,
);
const highlighterPromiseCache = new Map<string, Promise<DiffsHighlighter>>();

function findTaskListMarkerOffset(markdown: string, listItemStart: number): number | null {
  const firstLineEnd = markdown.indexOf("\n", listItemStart);
  const firstLine = markdown.slice(
    listItemStart,
    firstLineEnd === -1 ? markdown.length : firstLineEnd,
  );
  const match = firstLine.match(/^(?:\s*(?:[-+*]|\d+[.)])\s+)(\[[ xX]\])/);
  if (!match?.[1]) return null;
  return listItemStart + firstLine.indexOf(match[1]);
}

function extractFenceLanguage(className: string | undefined): string {
  const match = className?.match(CODE_FENCE_LANGUAGE_REGEX);
  const raw = match?.[1] ?? "text";
  // Shiki doesn't bundle a gitignore grammar; ini is a close match (#685)
  return raw === "gitignore" ? "ini" : raw;
}

const FENCE_TITLE_ATTR_REGEX = /(?:^|\s)(?:title|file(?:name)?)=(?:"([^"]+)"|'([^']+)'|(\S+))/i;
const FENCE_FILENAME_TOKEN_REGEX = /^[\w@][\w@./-]*\.[A-Za-z0-9]+$/;

/** Pulls a filename out of fence meta: ```ts title="x.ts" / ```ts src/main.ts */
function extractFenceTitle(meta: string | undefined): string | null {
  if (!meta) return null;
  const attrMatch = FENCE_TITLE_ATTR_REGEX.exec(meta);
  const attrTitle = attrMatch?.[1] ?? attrMatch?.[2] ?? attrMatch?.[3];
  if (attrTitle) return attrTitle;
  return meta.split(/\s+/).find((candidate) => FENCE_FILENAME_TOKEN_REGEX.test(candidate)) ?? null;
}

function extractPreCodeMeta(node: unknown): string | undefined {
  const children = (
    node as
      | {
          children?: Array<{
            type?: string;
            tagName?: string;
            data?: { meta?: unknown };
            properties?: { dataCodeMeta?: unknown };
          }>;
        }
      | undefined
  )?.children;
  const codeNode = children?.find((child) => child?.type === "element" && child.tagName === "code");
  const meta = codeNode?.properties?.dataCodeMeta ?? codeNode?.data?.meta;
  return typeof meta === "string" && meta.trim().length > 0 ? meta.trim() : undefined;
}

type MarkdownAstNode = {
  type?: string;
  meta?: unknown;
  data?: {
    hProperties?: Record<string, unknown>;
  };
  children?: MarkdownAstNode[];
};

function remarkPreserveCodeMeta() {
  return (tree: MarkdownAstNode) => {
    const visit = (node: MarkdownAstNode) => {
      if (node.type === "code" && typeof node.meta === "string" && node.meta.trim().length > 0) {
        node.data = {
          ...node.data,
          hProperties: {
            ...node.data?.hProperties,
            dataCodeMeta: node.meta.trim(),
          },
        };
      }
      node.children?.forEach(visit);
    };

    visit(tree);
  };
}

/**
 * Copy a workspace-file href onto `data-file-href` before the sanitizer runs.
 *
 * `rehypeSanitize` enforces a protocol allow-list on `href`, and it decides
 * something has a protocol by finding a colon before the first slash. That is
 * true of two shapes we very much want to keep: `notes.sql:7` (it reads
 * `notes.sql:` as the scheme) and `C:/repo/file.ts` (it reads `C:`). Both get
 * their href stripped, the link then renders as an external one, and on desktop
 * an `<a target="_blank">` is handed to the system browser.
 *
 * Rather than widen the allow-list — which would also admit `javascript:` and
 * friends — the href is stashed on an attribute the schema permits, and only
 * for values we have already recognised as a file path. Mirrors how fence meta
 * survives as `dataCodeMeta`.
 */
function rehypePreserveFileHrefs(cwd: string | undefined) {
  return () => (tree: MarkdownAstNode) => {
    const visit = (node: MarkdownAstNode) => {
      const element = node as MarkdownAstNode & {
        tagName?: string;
        properties?: Record<string, unknown>;
      };
      if (element.tagName === "a") {
        const href = element.properties?.href;
        if (typeof href === "string" && resolveMarkdownFileLinkTarget(href, cwd) !== null) {
          element.properties = { ...element.properties, dataFileHref: href };
        }
      }
      node.children?.forEach(visit);
    };
    visit(tree);
  };
}

/**
 * Keep the disk path of a picture an agent embedded (`![shot](C:/.../a.png)`).
 * The sanitizer drops a `src` whose colon it reads as a scheme, and even a
 * surviving `/C:/...` could never load in the page, so the path is stashed for
 * `MarkdownImage` to turn into a signed server link.
 */
function rehypePreserveLocalImageSrcs() {
  return (tree: MarkdownAstNode) => {
    const visit = (node: MarkdownAstNode) => {
      const element = node as MarkdownAstNode & {
        tagName?: string;
        properties?: Record<string, unknown>;
      };
      // A link to a picture file becomes the picture: agents often link a
      // screenshot rather than embed it, and a path is useless on a phone.
      if (element.tagName === "a") {
        const href = element.properties?.href;
        const linkedImagePath = typeof href === "string" ? localImageLinkPath(href) : null;
        if (linkedImagePath) {
          element.tagName = "img";
          element.properties = {
            src: href,
            alt: hastText(element),
            dataLocalImagePath: linkedImagePath,
          };
          element.children = [];
        }
      }
      if (element.tagName === "img") {
        const src = element.properties?.src;
        const localPath = typeof src === "string" ? localImagePathFromHref(src) : null;
        if (localPath) {
          element.properties = { ...element.properties, dataLocalImagePath: localPath };
        }
      }
      node.children?.forEach(visit);
    };
    visit(tree);
  };
}

function hastText(node: MarkdownAstNode): string {
  const value = (node as { value?: unknown }).value;
  if (typeof value === "string") return value;
  return (node.children ?? []).map(hastText).join("");
}

function nodeToPlainText(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") {
    return String(node);
  }
  if (Array.isArray(node)) {
    return node.map((child) => nodeToPlainText(child)).join("");
  }
  if (isValidElement<{ children?: ReactNode }>(node)) {
    return nodeToPlainText(node.props.children);
  }
  return "";
}

function extractCodeBlock(
  children: ReactNode,
): { className: string | undefined; code: string } | null {
  const childNodes = Children.toArray(children);
  if (childNodes.length !== 1) {
    return null;
  }

  const onlyChild = childNodes[0];
  if (
    !isValidElement<{ className?: string; children?: ReactNode; node?: { tagName?: string } }>(
      onlyChild,
    ) ||
    (onlyChild.type !== "code" && onlyChild.props.node?.tagName !== "code")
  ) {
    return null;
  }

  return {
    className: onlyChild.props.className,
    code: nodeToPlainText(onlyChild.props.children),
  };
}

function createHighlightCacheKey(code: string, language: string, themeName: DiffThemeName): string {
  return `${fnv1a32(code).toString(36)}:${code.length}:${language}:${themeName}`;
}

function estimateHighlightedSize(html: string, code: string): number {
  return Math.max(html.length * 2, code.length * 3);
}

function getHighlighterPromise(language: string): Promise<DiffsHighlighter> {
  const cached = highlighterPromiseCache.get(language);
  if (cached) return cached;

  const promise = getSharedHighlighter({
    themes: [resolveDiffThemeName("dark"), resolveDiffThemeName("light")],
    langs: [language as SupportedLanguages],
    preferredHighlighter: "shiki-js",
  }).catch((err) => {
    highlighterPromiseCache.delete(language);
    if (language === "text") {
      // "text" itself failed — Shiki cannot initialize at all, surface the error
      throw err;
    }
    // Language not supported by Shiki — fall back to "text"
    return getHighlighterPromise("text");
  });
  highlighterPromiseCache.set(language, promise);
  return promise;
}

type TableCopyFormat = "markdown" | "csv" | "text" | "image";

// Loaded on first use; the clipboard write still starts inside the click.
const renderTablePng = (table: HTMLTableElement) =>
  import("./chat/tablePng").then((module) => module.renderTablePng(table));

function MarkdownTable({
  children,
  node: _node,
  ...props
}: ComponentProps<"table"> & { node?: unknown }) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [expanded, setExpanded] = useState(true);
  const [copied, setCopied] = useState(false);
  const copiedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const expandLabel = expanded ? "Collapse table cells" : "Expand table cells";
  const copyLabel = copied ? "Copied" : "Copy table";

  // Expanding hands column sizing back to the browser's auto table layout: the
  // table fills the (wider) container and cells wrap, so nothing is ellipsised.
  // Pinning the collapsed widths here would carry the truncation over.
  function toggleExpanded() {
    setExpanded((value) => !value);
  }

  const handleCopy = useCallback((format: TableCopyFormat) => {
    const table = containerRef.current?.querySelector("table");
    if (!table || typeof navigator === "undefined" || navigator.clipboard == null) {
      return;
    }
    let write: Promise<void>;
    if (format === "image") {
      write = writeClipboardPng(() => renderTablePng(table));
    } else if (format === "text") {
      const { text, html } = serializeTableElementForChat(table);
      write = writeClipboardTextAndHtml(text, html);
    } else {
      write = navigator.clipboard.writeText(
        format === "markdown"
          ? serializeTableElementToMarkdown(table)
          : serializeTableElementToCsv(table),
      );
    }
    void write.then(
      () => {
        if (copiedTimerRef.current != null) {
          clearTimeout(copiedTimerRef.current);
        }
        setCopied(true);
        copiedTimerRef.current = setTimeout(() => {
          setCopied(false);
          copiedTimerRef.current = null;
        }, 1200);
      },
      (error: unknown) => {
        // Plain-text copies have always failed quietly; the new formats say why.
        if (format !== "image" && format !== "text") return;
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title:
              format === "image"
                ? "Couldn't copy the table as an image"
                : "Couldn't copy the table",
            description: error instanceof Error ? error.message : "The clipboard refused the copy.",
          }),
        );
      },
    );
  }, []);

  useEffect(
    () => () => {
      if (copiedTimerRef.current != null) {
        clearTimeout(copiedTimerRef.current);
        copiedTimerRef.current = null;
      }
    },
    [],
  );

  return (
    <div
      ref={containerRef}
      className="chat-markdown-table-container"
      data-expanded={expanded ? "true" : "false"}
    >
      <ScrollArea
        chainVerticalScroll
        scrollFade
        hideScrollbars
        className="w-full max-w-full rounded-none"
      >
        <table {...props}>{children}</table>
      </ScrollArea>
      <div className="chat-markdown-table-footer select-none">
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                className="chat-markdown-chrome-action"
                aria-pressed={expanded}
                onClick={toggleExpanded}
                aria-label={expandLabel}
              />
            }
          >
            {expanded ? <Minimize2Icon className="size-3" /> : <Maximize2Icon className="size-3" />}
          </TooltipTrigger>
          <TooltipPopup side="top">{expandLabel}</TooltipPopup>
        </Tooltip>
        <Menu>
          <Tooltip>
            <TooltipTrigger
              render={
                <MenuTrigger
                  render={
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      className="chat-markdown-chrome-action"
                      aria-label={copyLabel}
                    />
                  }
                />
              }
            >
              {copied ? <CheckIcon className="size-3" /> : <CopyIcon className="size-3" />}
            </TooltipTrigger>
            <TooltipPopup side="top">{copyLabel}</TooltipPopup>
          </Tooltip>
          <MenuPopup align="end">
            <MenuItem onClick={() => handleCopy("markdown")}>Copy as Markdown</MenuItem>
            <MenuItem onClick={() => handleCopy("csv")}>Copy as CSV</MenuItem>
            <MenuItem onClick={() => handleCopy("text")}>Copy as text</MenuItem>
            {canWriteClipboardItems() ? (
              <MenuItem onClick={() => handleCopy("image")}>Copy as image</MenuItem>
            ) : null}
          </MenuPopup>
        </Menu>
      </div>
    </div>
  );
}

function MarkdownDetails({
  children,
  open = false,
}: Pick<React.ComponentProps<"details">, "children" | "open">) {
  const [isOpen, setIsOpen] = useState(open);
  const childNodes = Children.toArray(children);
  const summaryIndex = childNodes.findIndex(
    (child) => isValidElement(child) && child.type === "summary",
  );
  const summaryNode = summaryIndex >= 0 ? childNodes[summaryIndex] : null;
  const summary =
    isValidElement<{ children?: ReactNode }>(summaryNode) && summaryNode.props.children
      ? summaryNode.props.children
      : "Details";
  const content = childNodes.filter((_, index) => index !== summaryIndex);

  return (
    <Collapsible
      defaultOpen={open}
      onOpenChange={setIsOpen}
      className="chat-markdown-details my-2 border-y border-border/60"
      data-markdown-details=""
      data-markdown-details-open={isOpen ? "true" : "false"}
    >
      <CollapsibleTrigger
        className="flex w-full items-center gap-2 py-2 text-left text-sm font-medium text-foreground data-panel-open:[&_svg]:rotate-90"
        data-markdown-details-summary=""
      >
        <ChevronRightIcon
          className="size-4 shrink-0 text-muted-foreground transition-transform"
          aria-hidden
        />
        <span>{summary}</span>
      </CollapsibleTrigger>
      <CollapsiblePanel>
        <div className="pb-3 ps-6 text-foreground/80" data-markdown-details-content="">
          {content}
        </div>
      </CollapsiblePanel>
    </Collapsible>
  );
}

/**
 * Filename titles render icon + text; language-only titles render just the
 * icon (redundant next to its own name) and fall back to the language text
 * when no specific icon exists or it fails to load.
 */
function MarkdownCodeBlockTitleContent({
  fenceTitle,
  language,
  theme,
}: {
  fenceTitle: string | null;
  language: string;
  theme: "light" | "dark";
}) {
  if (fenceTitle) {
    return (
      <>
        <PierreEntryIcon pathValue={fenceTitle} kind="file" theme={theme} className="size-3.5" />
        <span className="truncate">{fenceTitle}</span>
      </>
    );
  }

  const fileName = syntheticFileNameForLanguageId(language);
  if (!hasSpecificPierreIconForFileName(fileName)) {
    return <span className="truncate">{language}</span>;
  }
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span className="inline-flex shrink-0 rounded-sm" aria-label={`Language: ${language}`} />
        }
      >
        <PierreEntryIcon pathValue={fileName} kind="file" theme={theme} className="size-3.5" />
      </TooltipTrigger>
      <TooltipPopup side="top">{language}</TooltipPopup>
    </Tooltip>
  );
}

function MarkdownCodeBlock({
  code,
  language,
  fenceTitle,
  theme,
  actions,
  canWrap = true,
  children,
}: {
  code: string;
  language: string;
  fenceTitle: string | null;
  theme: "light" | "dark";
  /** Extra header buttons, before wrap and copy. */
  actions?: ReactNode;
  canWrap?: boolean;
  children: ReactNode;
}) {
  const [copied, setCopied] = useState(false);
  const [wrapped, setWrapped] = useState(false);
  const copiedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const wrapLabel = wrapped ? "Disable line wrap" : "Wrap lines";
  const copyLabel = copied ? "Copied" : "Copy code";
  const handleCopy = useCallback(() => {
    if (typeof navigator === "undefined" || navigator.clipboard == null) {
      return;
    }
    void navigator.clipboard
      .writeText(code)
      .then(() => {
        if (copiedTimerRef.current != null) {
          clearTimeout(copiedTimerRef.current);
        }
        setCopied(true);
        copiedTimerRef.current = setTimeout(() => {
          setCopied(false);
          copiedTimerRef.current = null;
        }, 1200);
      })
      .catch(() => undefined);
  }, [code]);

  useEffect(
    () => () => {
      if (copiedTimerRef.current != null) {
        clearTimeout(copiedTimerRef.current);
        copiedTimerRef.current = null;
      }
    },
    [],
  );

  return (
    <div
      className="chat-markdown-codeblock leading-snug"
      data-language={language}
      data-wrap={wrapped ? "true" : "false"}
    >
      <div className="chat-markdown-codeblock-header select-none">
        <span className="chat-markdown-codeblock-title">
          <MarkdownCodeBlockTitleContent
            fenceTitle={fenceTitle}
            language={language}
            theme={theme}
          />
        </span>
        <span className="flex items-center gap-0.5">
          {actions}
          {canWrap ? (
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    className="chat-markdown-chrome-action"
                    aria-pressed={wrapped}
                    onClick={() => setWrapped((value) => !value)}
                    aria-label={wrapLabel}
                  />
                }
              >
                <WrapTextIcon className="size-3" />
              </TooltipTrigger>
              <TooltipPopup side="top">{wrapLabel}</TooltipPopup>
            </Tooltip>
          ) : null}
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  className="chat-markdown-chrome-action"
                  onClick={handleCopy}
                  aria-label={copyLabel}
                />
              }
            >
              {copied ? <CheckIcon className="size-3" /> : <CopyIcon className="size-3" />}
            </TooltipTrigger>
            <TooltipPopup side="top">{copyLabel}</TooltipPopup>
          </Tooltip>
        </span>
      </div>
      {children}
    </div>
  );
}

const MermaidDiagram = lazy(() => import("./chat/MermaidDiagram"));

/**
 * A ```mermaid fence: highlighted source while the reply streams, then the
 * drawn diagram, with a header toggle back to the source.
 */
function MarkdownMermaidCodeBlock({
  code,
  fenceTitle,
  theme,
  isStreaming,
  children,
}: {
  code: string;
  fenceTitle: string | null;
  theme: "light" | "dark";
  isStreaming: boolean;
  children: ReactNode;
}) {
  const [showCode, setShowCode] = useState(false);
  const view = mermaidFenceView({ code, isStreaming, showCode });
  const toggleLabel = showCode ? "Show diagram" : "Show code";
  return (
    <MarkdownCodeBlock
      code={code}
      language="mermaid"
      fenceTitle={fenceTitle}
      theme={theme}
      canWrap={view !== "diagram"}
      actions={
        isStreaming ? null : (
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  className="chat-markdown-chrome-action"
                  onClick={() => setShowCode((value) => !value)}
                  aria-label={toggleLabel}
                />
              }
            >
              {showCode ? <WorkflowIcon className="size-3" /> : <CodeIcon className="size-3" />}
            </TooltipTrigger>
            <TooltipPopup side="top">{toggleLabel}</TooltipPopup>
          </Tooltip>
        )
      }
    >
      {view === "diagram" ? (
        <RenderErrorBoundary resetKeys={[code]} fallback={children}>
          <Suspense
            fallback={
              <pre className="invisible" aria-hidden>
                {code}
              </pre>
            }
          >
            <MermaidDiagram
              source={code}
              onExpand={(url) =>
                openExpandedImage({ images: [{ src: url, name: "Mermaid diagram" }], index: 0 })
              }
            />
          </Suspense>
        </RenderErrorBoundary>
      ) : (
        children
      )}
    </MarkdownCodeBlock>
  );
}

interface SuspenseShikiCodeBlockProps {
  className: string | undefined;
  code: string;
  themeName: DiffThemeName;
  isStreaming: boolean;
}

function SuspenseShikiCodeBlock({
  className,
  code,
  themeName,
  isStreaming,
}: SuspenseShikiCodeBlockProps) {
  const language = extractFenceLanguage(className);
  const cacheKey = createHighlightCacheKey(code, language, themeName);
  const cachedHighlightedHtml = !isStreaming ? highlightedCodeCache.get(cacheKey) : null;

  if (cachedHighlightedHtml != null) {
    return (
      <div
        className="chat-markdown-shiki"
        dangerouslySetInnerHTML={{ __html: cachedHighlightedHtml }}
      />
    );
  }

  return (
    <UncachedShikiCodeBlock
      code={code}
      language={language}
      themeName={themeName}
      cacheKey={cacheKey}
      isStreaming={isStreaming}
    />
  );
}

interface UncachedShikiCodeBlockProps {
  code: string;
  language: string;
  themeName: DiffThemeName;
  cacheKey: string;
  isStreaming: boolean;
}

function UncachedShikiCodeBlock({
  code,
  language,
  themeName,
  cacheKey,
  isStreaming,
}: UncachedShikiCodeBlockProps) {
  const highlighter = use(getHighlighterPromise(language));
  const highlightedHtml = useMemo(() => {
    try {
      return highlighter.codeToHtml(code, { lang: language, theme: themeName });
    } catch (error) {
      // Log highlighting failures for debugging while falling back to plain text
      console.warn(
        `Code highlighting failed for language "${language}", falling back to plain text.`,
        error instanceof Error ? error.message : error,
      );
      // If highlighting fails for this language, render as plain text
      return highlighter.codeToHtml(code, { lang: "text", theme: themeName });
    }
  }, [code, highlighter, language, themeName]);

  useEffect(() => {
    if (!isStreaming) {
      highlightedCodeCache.set(
        cacheKey,
        highlightedHtml,
        estimateHighlightedSize(highlightedHtml, code),
      );
    }
  }, [cacheKey, code, highlightedHtml, isStreaming]);

  return (
    <div className="chat-markdown-shiki" dangerouslySetInnerHTML={{ __html: highlightedHtml }} />
  );
}

interface MarkdownFileLinkProps {
  href: string;
  targetPath: string;
  iconPath: string;
  displayPath: string;
  workspaceRelativePath: string | null;
  line?: number | undefined;
  label: string;
  copyMarkdown: string;
  theme: "light" | "dark";
  threadRef?: ScopedThreadRef | undefined;
  className?: string | undefined;
}

const MARKDOWN_LINK_HREF_PATTERN = /\[[^\]]*]\(([^)\s]+)(?:\s+["'][^"']*["'])?\)/g;
const MARKDOWN_FILE_LINK_CLASS_NAME =
  "chat-markdown-file-link cursor-pointer transition-colors hover:bg-accent/70";

function pathParentSegments(path: string): string[] {
  const normalized = path.replaceAll("\\", "/");
  const segments = normalized.split("/").filter((segment) => segment.length > 0);
  return segments.slice(0, -1);
}

function buildFileLinkParentSuffixByPath(filePaths: ReadonlyArray<string>): Map<string, string> {
  const groups = new Map<string, Set<string>>();
  for (const filePath of filePaths) {
    const pathSegments = filePath
      .replaceAll("\\", "/")
      .split("/")
      .filter((segment) => segment.length > 0);
    const basename = pathSegments[pathSegments.length - 1];
    if (!basename) continue;
    const group = groups.get(basename) ?? new Set<string>();
    group.add(filePath);
    groups.set(basename, group);
  }

  const suffixByPath = new Map<string, string>();
  for (const group of groups.values()) {
    const uniquePaths = [...group];
    if (uniquePaths.length < 2) continue;

    const parentSegmentsByPath = new Map(
      uniquePaths.map((filePath) => [filePath, pathParentSegments(filePath)]),
    );
    const minUniqueDepthByPath = new Map<string, number>();

    for (const filePath of uniquePaths) {
      const segments = parentSegmentsByPath.get(filePath) ?? [];
      let resolvedDepth = segments.length;
      for (let depth = 1; depth <= segments.length; depth += 1) {
        const candidate = segments.slice(-depth).join("/");
        const collision = uniquePaths.some((otherPath) => {
          if (otherPath === filePath) return false;
          const otherSegments = parentSegmentsByPath.get(otherPath) ?? [];
          return otherSegments.slice(-depth).join("/") === candidate;
        });
        if (!collision) {
          resolvedDepth = depth;
          break;
        }
      }
      minUniqueDepthByPath.set(filePath, resolvedDepth);
    }

    for (const filePath of uniquePaths) {
      const segments = parentSegmentsByPath.get(filePath) ?? [];
      if (segments.length === 0) continue;
      const minUniqueDepth = minUniqueDepthByPath.get(filePath) ?? 1;
      const suffixDepth = Math.min(segments.length, Math.max(minUniqueDepth, 2));
      suffixByPath.set(filePath, segments.slice(-suffixDepth).join("/"));
    }
  }

  return suffixByPath;
}

function extractMarkdownLinkHrefs(text: string): string[] {
  const hrefs: string[] = [];
  for (const match of text.matchAll(MARKDOWN_LINK_HREF_PATTERN)) {
    const href = match[1]?.trim();
    if (!href) continue;
    hrefs.push(href);
  }
  return hrefs;
}

function normalizeMarkdownLinkHrefKey(href: string): string {
  const normalizedHref = normalizeMarkdownLinkDestination(href);
  return rewriteMarkdownFileUriHref(normalizedHref) ?? normalizedHref;
}

const MARKDOWN_LINK_FAVICON_CLASS_NAME = "block size-full shrink-0 select-none";

/** Hosts whose favicon request already failed this session — skip straight to the globe. */
const failedFaviconHosts = new Set<string>();

function resolveExternalLinkHost(href: string | undefined): string | null {
  if (!href) return null;
  try {
    const url = new URL(href);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    return url.hostname || null;
  } catch {
    return null;
  }
}

const MARKDOWN_IMAGE_CLASS_NAME =
  "my-2 block h-auto max-h-[28rem] max-w-full cursor-zoom-in rounded-lg border border-border/60 bg-muted/30 object-contain";

/**
 * A picture in an agent reply. Web images load as they are; a picture saved on
 * the computer goes through a signed, short-lived server link, which is what
 * lets it show in a browser or on a phone that cannot read that disk.
 */
const MarkdownImage = memo(function MarkdownImage(props: {
  readonly src: string | undefined;
  readonly localPath: string | null;
  readonly alt: string;
  readonly environmentId: EnvironmentId | undefined;
}) {
  if (props.localPath && props.environmentId) {
    return (
      <LocalMarkdownImage
        environmentId={props.environmentId}
        path={props.localPath}
        alt={props.alt}
      />
    );
  }
  if (!props.src || !/^(https?:|data:image\/)/i.test(props.src)) {
    return props.alt ? <span className="text-muted-foreground">[{props.alt}]</span> : null;
  }
  return (
    <ExpandableMarkdownImage
      src={props.src}
      alt={props.alt}
      sizeKey={/^https?:/i.test(props.src) ? props.src : null}
    />
  );
});

export const LocalMarkdownImage = memo(function LocalMarkdownImage(props: {
  readonly environmentId: EnvironmentId;
  readonly path: string;
  readonly alt: string;
}) {
  const url = useAssetUrl(props.environmentId, { _tag: "local-image", path: props.path }, "");
  if (url === "")
    return (
      <span className="my-2 block break-all rounded-lg bg-muted/40 p-3 text-xs text-muted-foreground">
        Image unavailable: {props.path}
      </span>
    );
  if (!url) {
    return (
      <span className="my-2 block h-40 w-full max-w-md animate-pulse rounded-lg bg-muted/40" />
    );
  }
  return (
    <ExpandableMarkdownImage
      src={url}
      alt={props.alt}
      sizeKey={JSON.stringify(["local", props.environmentId, props.path])}
    />
  );
});

const ExpandableMarkdownImage = memo(function ExpandableMarkdownImage(props: {
  readonly src: string;
  readonly alt: string;
  readonly sizeKey: string | null;
}) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  if (failedSrc === props.src) {
    return (
      <span className="my-2 block rounded-lg bg-muted/40 px-4 py-6 text-center text-xs text-muted-foreground">
        This image could not load{props.alt ? `: ${props.alt}` : "."}
      </span>
    );
  }
  return (
    <ChatImage
      sizeKey={props.sizeKey}
      placeholderHeight={160}
      src={props.src}
      alt={props.alt}
      loading="lazy"
      className={MARKDOWN_IMAGE_CLASS_NAME}
      onClick={() =>
        openExpandedImage({ images: [{ src: props.src, name: props.alt || "Image" }], index: 0 })
      }
      onError={() => setFailedSrc(props.src)}
    />
  );
});

const MarkdownLinkFavicon = memo(function MarkdownLinkFavicon({ host }: { host: string }) {
  const [failedHost, setFailedHost] = useState<string | null>(null);
  return (
    <span className="chat-markdown-link-favicon" aria-hidden>
      {failedHost === host || failedFaviconHosts.has(host) ? (
        <GlobeIcon className={MARKDOWN_LINK_FAVICON_CLASS_NAME} />
      ) : (
        <img
          src={`https://www.google.com/s2/favicons?domain=${encodeURIComponent(host)}&sz=32`}
          alt=""
          loading="lazy"
          draggable={false}
          className={cn(MARKDOWN_LINK_FAVICON_CLASS_NAME, "rounded-sm")}
          onError={() => {
            failedFaviconHosts.add(host);
            setFailedHost(host);
          }}
        />
      )}
    </span>
  );
});

function leadingExternalLinkTextLength(text: string): number {
  const protocol = /^(?:https?:\/\/)/i.exec(text)?.[0];
  if (protocol) return protocol.length;
  return Math.min(text.length, 1);
}

function breakableExternalLinkText(text: string): ReactNode[] {
  return Array.from(text, (character, index) => (
    <React.Fragment key={`${index}:${character}`}>
      {character}
      <wbr />
    </React.Fragment>
  ));
}

function plainHastText(node: unknown): string | null {
  if (!node || typeof node !== "object" || !("children" in node) || !Array.isArray(node.children)) {
    return null;
  }
  const parts = node.children.map((child) => {
    if (
      child &&
      typeof child === "object" &&
      "type" in child &&
      child.type === "text" &&
      "value" in child &&
      typeof child.value === "string"
    ) {
      return child.value;
    }
    return null;
  });
  return parts.every((part) => part !== null) ? parts.join("") : null;
}

const SANITIZED_FRAGMENT_PREFIX = "user-content-";

function decodeMarkdownFragmentId(href: string): string {
  const encodedId = href.slice(1);
  try {
    return decodeURIComponent(encodedId);
  } catch {
    return encodedId;
  }
}

function normalizeSanitizedFragmentId(id: string): string {
  let normalizedId = id;
  while (normalizedId.startsWith(SANITIZED_FRAGMENT_PREFIX)) {
    normalizedId = normalizedId.slice(SANITIZED_FRAGMENT_PREFIX.length);
  }
  return normalizedId;
}

function findMarkdownFragmentTarget(anchor: HTMLAnchorElement, href: string): HTMLElement | null {
  const decodedId = decodeMarkdownFragmentId(href);
  const normalizedId = normalizeSanitizedFragmentId(decodedId);
  const matchesFragment = (element: HTMLElement) =>
    element.id === decodedId || normalizeSanitizedFragmentId(element.id) === normalizedId;
  const markdownRoot = anchor.closest<HTMLElement>(".chat-markdown");
  if (markdownRoot) {
    const localTargets = Array.from(markdownRoot.querySelectorAll<HTMLElement>("[id]"));
    const localTarget = localTargets.find(matchesFragment);
    if (localTarget) return localTarget;
  }

  return (
    document.getElementById(decodedId) ??
    Array.from(document.querySelectorAll<HTMLElement>("[id]")).find(matchesFragment) ??
    null
  );
}

function handleMarkdownFragmentClick(event: ReactMouseEvent<HTMLAnchorElement>, href: string) {
  if (
    event.defaultPrevented ||
    event.button !== 0 ||
    event.metaKey ||
    event.ctrlKey ||
    event.shiftKey ||
    event.altKey
  ) {
    return;
  }

  const target = findMarkdownFragmentTarget(event.currentTarget, href);
  if (!target) return;

  event.preventDefault();
  const nextUrl = new URL(window.location.href);
  nextUrl.hash = href.slice(1);
  window.history.pushState(window.history.state, "", nextUrl);
  target.scrollIntoView({ block: "nearest" });
}

function MarkdownExternalLinkContent({
  host,
  plainText,
  children,
}: {
  host: string;
  plainText: string | null;
  children: ReactNode;
}) {
  if (plainText) {
    const leadingLength = leadingExternalLinkTextLength(plainText);
    return (
      <>
        <span className="chat-markdown-link-leading">
          <MarkdownLinkFavicon host={host} />
          {plainText.slice(0, leadingLength)}
        </span>
        {breakableExternalLinkText(plainText.slice(leadingLength))}
      </>
    );
  }

  const childNodes = Children.toArray(children);
  const firstChild = childNodes[0];

  if (typeof firstChild === "string" && firstChild.length > 0) {
    const leadingLength = leadingExternalLinkTextLength(firstChild);
    return (
      <>
        <span className="chat-markdown-link-leading">
          <MarkdownLinkFavicon host={host} />
          {firstChild.slice(0, leadingLength)}
        </span>
        {breakableExternalLinkText(firstChild.slice(leadingLength))}
        {childNodes.slice(1)}
      </>
    );
  }

  return (
    <>
      <span className="chat-markdown-link-leading">
        <MarkdownLinkFavicon host={host} />
        {firstChild}
      </span>
      {childNodes.slice(1)}
    </>
  );
}

// A side chat link (`side-chat:<id>`) would lose its href to the sanitizer's
// protocol allow-list and then open as an empty external link. As a fragment
// it survives, and the link renderer turns it back into the side chat.
const SIDE_CHAT_DISPLAY_HREF_PREFIX = "#side-chat:";
const SIDE_CHAT_LINK_TARGET_REGEX = /\]\(side-chat:([^)\s]+)\)/g;

function rewriteSideChatLinksForDisplay(text: string): string {
  return text.includes("](side-chat:")
    ? text.replace(SIDE_CHAT_LINK_TARGET_REGEX, `](${SIDE_CHAT_DISPLAY_HREF_PREFIX}$1)`)
    : text;
}

function sideChatIdFromDisplayHref(href: string | undefined): string | null {
  if (!href?.startsWith(SIDE_CHAT_DISPLAY_HREF_PREFIX)) return null;
  return parseSideChatLinkTarget(`side-chat:${href.slice(SIDE_CHAT_DISPLAY_HREF_PREFIX.length)}`);
}

function MarkdownExternalLink({
  href,
  threadRef,
  children,
  ...props
}: React.ComponentProps<"a"> & {
  href: string;
  threadRef?: ScopedThreadRef | undefined;
}) {
  const handleContextMenu = useCallback(
    async (event: ReactMouseEvent<HTMLAnchorElement>) => {
      if (!threadRef || !isPreviewSupportedInRuntime()) return;
      event.preventDefault();
      event.stopPropagation();

      const api = readLocalApi();
      if (!api) return;
      const clicked = await api.contextMenu.show(
        [
          { id: "open-in-browser", label: "Open in integrated browser" },
          { id: "open-external", label: "Open in system browser" },
        ] as const,
        { x: event.clientX, y: event.clientY },
      );
      if (clicked === "open-in-browser") {
        void openUrlInPreview(threadRef, href).catch((error) => {
          toastManager.add(
            stackedThreadToast({
              type: "error",
              title: "Unable to open link in browser",
              description: error instanceof Error ? error.message : "An error occurred.",
            }),
          );
        });
      } else if (clicked === "open-external") {
        void api.shell.openExternal(href);
      }
    },
    [href, threadRef],
  );

  return (
    <a {...props} href={href} onContextMenu={handleContextMenu}>
      {children}
    </a>
  );
}

const MarkdownFileLink = memo(function MarkdownFileLink({
  href,
  targetPath,
  iconPath,
  displayPath,
  workspaceRelativePath,
  line,
  label,
  copyMarkdown,
  theme,
  threadRef,
  className,
}: MarkdownFileLinkProps) {
  const handleOpenInEditor = useCallback(() => {
    const api = readLocalApi();
    if (!api) {
      toastManager.add({
        type: "error",
        title: "Open in editor is unavailable",
      });
      return;
    }

    void openInPreferredEditor(api, targetPath).catch((error) => {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: "Unable to open file",
          description: error instanceof Error ? error.message : "An error occurred.",
        }),
      );
    });
  }, [targetPath]);

  const handleOpenInFilePreview = useCallback(() => {
    if (!threadRef) {
      handleOpenInEditor();
      return;
    }
    if (workspaceRelativePath) {
      useRightPanelStore.getState().openFile(threadRef, workspaceRelativePath, line);
      return;
    }
    // The path sits outside this conversation's own workspace, which is normal
    // whenever a conversation discusses another project's code. Find the
    // project that actually owns it and read from there, rather than shelling
    // out to an external editor as if the file were unreachable.
    const state = useStore.getState();
    const owning = resolveOwningWorkspaceRoot(targetPath, [
      ...selectProjectsAcrossEnvironments(state).map((project) => project.cwd),
      ...selectThreadShellsAcrossEnvironments(state).map((thread) => thread.worktreePath),
    ]);
    if (owning) {
      useRightPanelStore
        .getState()
        .openFile(threadRef, owning.relativePath, line, owning.workspaceRoot);
      return;
    }
    handleOpenInEditor();
  }, [handleOpenInEditor, line, targetPath, threadRef, workspaceRelativePath]);

  const handleOpenInBrowser = useCallback(() => {
    if (!threadRef) return;
    void openFileInPreview(threadRef, iconPath).catch((error) => {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: "Unable to open file in browser",
          description: error instanceof Error ? error.message : "An error occurred.",
        }),
      );
    });
  }, [iconPath, threadRef]);

  const handleCopy = useCallback((value: string, title: string) => {
    if (typeof window === "undefined" || !navigator.clipboard?.writeText) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: `Failed to copy ${title.toLowerCase()}`,
          description: "Clipboard API unavailable.",
        }),
      );
      return;
    }

    void navigator.clipboard.writeText(value).then(
      () => {
        toastManager.add({
          type: "success",
          title: `${title} copied`,
          description: value,
        });
      },
      (error) => {
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: `Failed to copy ${title.toLowerCase()}`,
            description: error instanceof Error ? error.message : "An error occurred.",
          }),
        );
      },
    );
  }, []);

  const handleContextMenu = useCallback(
    async (event: ReactMouseEvent<HTMLAnchorElement>) => {
      event.preventDefault();
      event.stopPropagation();

      const api = readLocalApi();
      if (!api) return;

      const canOpenInBrowser =
        Boolean(threadRef) && isPreviewSupportedInRuntime() && isBrowserPreviewFile(iconPath);
      const clicked = await api.contextMenu.show(
        [
          { id: "open", label: "Open in editor" },
          ...(canOpenInBrowser
            ? ([{ id: "open-in-browser", label: "Open in integrated browser" }] as const)
            : []),
          { id: "copy-relative", label: "Copy relative path" },
          { id: "copy-full", label: "Copy full path" },
        ] as const,
        { x: event.clientX, y: event.clientY },
      );

      if (clicked === "open") {
        handleOpenInEditor();
        return;
      }
      if (clicked === "open-in-browser") {
        handleOpenInBrowser();
        return;
      }
      if (clicked === "copy-relative") {
        handleCopy(displayPath, "Relative path");
        return;
      }
      if (clicked === "copy-full") {
        handleCopy(targetPath, "Full path");
      }
    },
    [
      displayPath,
      handleCopy,
      handleOpenInBrowser,
      handleOpenInEditor,
      iconPath,
      targetPath,
      threadRef,
    ],
  );

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <a
            href={href}
            className={cn(CHAT_FILE_TAG_CHIP_CLASS_NAME, MARKDOWN_FILE_LINK_CLASS_NAME, className)}
            data-markdown-copy={copyMarkdown}
            onClick={(event) => {
              event.preventDefault();
              event.stopPropagation();
              if (threadRef && isPreviewSupportedInRuntime() && isBrowserPreviewFile(iconPath)) {
                handleOpenInBrowser();
                return;
              }
              handleOpenInFilePreview();
            }}
            onContextMenu={handleContextMenu}
          >
            <FileTagChipContent path={iconPath} label={label} theme={theme} selectable />
          </a>
        }
      />
      <TooltipPopup
        side="top"
        className="max-w-[min(40rem,calc(100vw-2rem))] font-mono text-[11px] leading-tight"
      >
        <div className="markdown-file-link-tooltip-scroll overflow-x-auto whitespace-nowrap">
          {displayPath}
        </div>
      </TooltipPopup>
    </Tooltip>
  );
}, areMarkdownFileLinkPropsEqual);

function areMarkdownFileLinkPropsEqual(
  previous: Readonly<MarkdownFileLinkProps>,
  next: Readonly<MarkdownFileLinkProps>,
): boolean {
  return (
    previous.href === next.href &&
    previous.targetPath === next.targetPath &&
    previous.iconPath === next.iconPath &&
    previous.displayPath === next.displayPath &&
    previous.workspaceRelativePath === next.workspaceRelativePath &&
    previous.line === next.line &&
    previous.label === next.label &&
    previous.copyMarkdown === next.copyMarkdown &&
    previous.theme === next.theme &&
    previous.threadRef?.environmentId === next.threadRef?.environmentId &&
    previous.threadRef?.threadId === next.threadRef?.threadId &&
    previous.className === next.className
  );
}

type RemarkPlugins = NonNullable<ComponentProps<typeof ReactMarkdown>["remarkPlugins"]>;
const CHAT_MARKDOWN_REMARK_PLUGINS: RemarkPlugins = [remarkGfm, remarkPreserveCodeMeta];
const CHAT_MARKDOWN_REMARK_PLUGINS_WITH_BREAKS: RemarkPlugins = [
  remarkGfm,
  remarkBreaks,
  remarkPreserveCodeMeta,
];
const CHAT_MARKDOWN_REMARK_PLUGINS_WITH_MATH: RemarkPlugins = [
  remarkGfm,
  remarkChatMath,
  remarkPreserveCodeMeta,
];
const CHAT_MARKDOWN_REMARK_PLUGINS_WITH_BREAKS_AND_MATH: RemarkPlugins = [
  remarkGfm,
  remarkChatMath,
  remarkBreaks,
  remarkPreserveCodeMeta,
];

const NO_MARKDOWN_FILE_LINKS = new Map<
  string,
  NonNullable<ReturnType<typeof resolveMarkdownFileLinkMeta>>
>();

function MarkdownBody({
  text,
  cwd,
  threadRef,
  onTaskListChange,
  isStreaming = false,
  skills = EMPTY_MARKDOWN_SKILLS,
  className,
  lineBreaks = false,
}: ChatMarkdownProps) {
  const { resolvedTheme } = useTheme();
  const diffThemeName = resolveDiffThemeName(resolvedTheme);
  const mathEnabled = useClientSetting((settings) => settings.mathRenderingEnabled);
  const displayText = useMemo(() => rewriteSideChatLinksForDisplay(text), [text]);
  const markdownFileLinkMetaByHref = useMemo(() => {
    const metaByHref = new Map<
      string,
      NonNullable<ReturnType<typeof resolveMarkdownFileLinkMeta>>
    >();
    for (const href of extractMarkdownLinkHrefs(text)) {
      const normalizedHref = normalizeMarkdownLinkHrefKey(href);
      if (metaByHref.has(normalizedHref)) continue;
      const meta = resolveMarkdownFileLinkMeta(normalizedHref, cwd);
      if (meta) {
        metaByHref.set(normalizedHref, meta);
      }
    }
    return metaByHref.size ? metaByHref : NO_MARKDOWN_FILE_LINKS;
  }, [cwd, text]);
  const fileLinkParentSuffixByPath = useMemo(() => {
    const filePaths = [...markdownFileLinkMetaByHref.values()].map((meta) => meta.filePath);
    return buildFileLinkParentSuffixByPath(filePaths);
  }, [markdownFileLinkMetaByHref]);
  const rehypePlugins = useMemo<ComponentProps<typeof ReactMarkdown>["rehypePlugins"]>(
    // The stash must run before the sanitizer, which is what strips the href.
    () => [
      rehypeRaw,
      rehypePreserveFileHrefs(cwd),
      rehypePreserveLocalImageSrcs,
      [rehypeSanitize, CHAT_MARKDOWN_SANITIZE_SCHEMA],
    ],
    [cwd],
  );
  const markdownUrlTransform = useCallback(
    (href: string) => {
      const rewritten = rewriteMarkdownFileUriHref(href);
      if (rewritten !== null) return rewritten;
      // A Windows drive path — `C:/repo/src/foo.ts` — trips react-markdown's
      // protocol allowlist, which reads the `C:` as a scheme it does not
      // recognise and blanks the href to "". An empty href then falls through
      // to the external-link branch below, and on desktop an `<a target=_blank>`
      // is handed straight to the system browser. Keep any href we have already
      // resolved to a workspace file so it stays a file link.
      //
      // Keyed identically to the lookup below, so the two cannot disagree.
      if (markdownFileLinkMetaByHref.has(normalizeMarkdownLinkHrefKey(href))) {
        return href;
      }
      return defaultUrlTransform(href);
    },
    [markdownFileLinkMetaByHref],
  );
  // Re-emit highlighted content as markdown so copying out of the rendered
  // view keeps links, emphasis, lists, and code fences intact.
  const handleCopy = useCallback((event: ReactClipboardEvent<HTMLDivElement>) => {
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed || !event.clipboardData) return;
    const payload = chatMarkdownClipboardPayload(selection);
    if (!payload) return;
    event.preventDefault();
    event.clipboardData.setData("text/plain", payload.text);
    event.clipboardData.setData("text/html", payload.html);
  }, []);
  // Task offsets are only needed for interactive checkboxes. Keep renderer
  // identities stable when ordinary paragraphs stream in so prior DOM survives.
  const taskListText = onTaskListChange ? text : "";
  const markdownComponents = useMemo<Components>(
    () => ({
      p({ node: _node, children, ...props }) {
        return <p {...props}>{renderSkillInlineMarkdownChildren(children, skills)}</p>;
      },
      li({ node, children, ...props }) {
        const listItemStart = node?.position?.start.offset;
        const markerOffset =
          taskListText && typeof listItemStart === "number"
            ? findTaskListMarkerOffset(taskListText, listItemStart)
            : null;
        return (
          <li {...props} data-task-marker-offset={markerOffset ?? undefined}>
            {renderSkillInlineMarkdownChildren(children, skills)}
          </li>
        );
      },
      input({ node: _node, type, checked, disabled: _disabled, ...props }) {
        if (type !== "checkbox" || !onTaskListChange) {
          return (
            <input
              {...props}
              type={type}
              checked={checked}
              disabled={_disabled}
              readOnly={type === "checkbox"}
            />
          );
        }
        return (
          <input
            {...props}
            type="checkbox"
            name="markdown-task"
            aria-label="Toggle task"
            checked={checked}
            onChange={(event) => {
              const markerOffset = Number(
                event.currentTarget.closest("li")?.dataset.taskMarkerOffset,
              );
              if (!Number.isSafeInteger(markerOffset)) return;
              onTaskListChange({ markerOffset, checked: event.currentTarget.checked });
            }}
          />
        );
      },
      a({ node, href, children, ...props }) {
        // The sanitizer blanks hrefs whose colon it mistook for a scheme, so the
        // real one may only survive on the stash attribute.
        const stashedHref = (node as { properties?: { dataFileHref?: unknown } } | undefined)
          ?.properties?.dataFileHref;
        const sideChatThreadId = sideChatIdFromDisplayHref(href);
        if (sideChatThreadId !== null) {
          // A side chat brought into this conversation: opens beside it.
          return (
            <button
              type="button"
              className="inline cursor-pointer rounded-sm bg-muted/70 px-1 font-medium text-foreground underline decoration-muted-foreground/50 underline-offset-2 hover:bg-muted"
              onClick={() => {
                if (threadRef)
                  useRightPanelStore.getState().openSideChat(threadRef, sideChatThreadId);
              }}
            >
              {children}
            </button>
          );
        }
        const effectiveHref = typeof stashedHref === "string" && stashedHref ? stashedHref : href;
        const normalizedHref = effectiveHref ? normalizeMarkdownLinkHrefKey(effectiveHref) : "";
        const fileLinkMeta = normalizedHref ? markdownFileLinkMetaByHref.get(normalizedHref) : null;
        if (!fileLinkMeta) {
          const faviconHost = resolveExternalLinkHost(href);
          const isSameDocumentLink = href?.startsWith("#") ?? false;
          const onClick = props.onClick;
          const link = (
            <MarkdownExternalLink
              {...props}
              href={href ?? ""}
              threadRef={faviconHost && isPreviewSupportedInRuntime() ? threadRef : undefined}
              target={isSameDocumentLink ? undefined : "_blank"}
              rel={isSameDocumentLink ? undefined : "noopener noreferrer"}
              onClick={(event) => {
                onClick?.(event);
                if (isSameDocumentLink && href) {
                  handleMarkdownFragmentClick(event, href);
                }
              }}
            >
              {faviconHost ? (
                <MarkdownExternalLinkContent host={faviconHost} plainText={plainHastText(node)}>
                  {children}
                </MarkdownExternalLinkContent>
              ) : (
                children
              )}
            </MarkdownExternalLink>
          );
          if (!faviconHost || !href) {
            return link;
          }
          return (
            <Tooltip>
              <TooltipTrigger render={link} />
              <TooltipPopup
                side="top"
                className="max-w-[min(36rem,calc(100vw-2rem))] whitespace-normal leading-tight wrap-anywhere"
              >
                {href}
              </TooltipPopup>
            </Tooltip>
          );
        }

        const parentSuffix = fileLinkParentSuffixByPath.get(fileLinkMeta.filePath);
        const labelParts = [fileLinkMeta.basename];
        if (typeof parentSuffix === "string" && parentSuffix.length > 0) {
          labelParts.push(parentSuffix);
        }
        if (fileLinkMeta.line) {
          labelParts.push(
            `L${fileLinkMeta.line}${fileLinkMeta.column ? `:C${fileLinkMeta.column}` : ""}`,
          );
        }

        return (
          <MarkdownFileLink
            href={fileLinkMeta.targetPath}
            targetPath={fileLinkMeta.targetPath}
            iconPath={fileLinkMeta.filePath}
            displayPath={fileLinkMeta.displayPath}
            workspaceRelativePath={fileLinkMeta.workspaceRelativePath}
            line={fileLinkMeta.line}
            label={labelParts.join(" · ")}
            copyMarkdown={`[${fileLinkMeta.basename}](${normalizedHref})`}
            theme={resolvedTheme}
            threadRef={threadRef}
            className={props.className}
          />
        );
      },
      code({ node: _node, className, children, ...props }) {
        const math = mathEnabled ? mathKind(className) : null;
        if (math) {
          return <MarkdownMath tex={nodeToPlainText(children)} display={math === "display"} />;
        }
        return (
          <code {...props} className={className}>
            {children}
          </code>
        );
      },
      img({ node, src, alt }) {
        const localPath = (node as { properties?: { dataLocalImagePath?: unknown } } | undefined)
          ?.properties?.dataLocalImagePath;
        return (
          <MarkdownImage
            src={typeof src === "string" ? src : undefined}
            localPath={typeof localPath === "string" ? localPath : null}
            alt={alt ?? ""}
            environmentId={threadRef?.environmentId}
          />
        );
      },
      table: MarkdownTable,
      details({ node: _node, children, open: detailsOpen }) {
        return <MarkdownDetails open={detailsOpen}>{children}</MarkdownDetails>;
      },
      pre({ node, children, ...props }) {
        const codeBlock = extractCodeBlock(children);
        if (!codeBlock) {
          return <pre {...props}>{children}</pre>;
        }

        const language = extractFenceLanguage(codeBlock.className);
        // `$$` blocks render straight away (an unfinished one shows its TeX);
        // a ```math fence waits for the reply to settle, like other code.
        if (
          mathEnabled &&
          language === "math" &&
          (mathKind(codeBlock.className) === "display" || !isStreaming)
        ) {
          return <MarkdownMath tex={codeBlock.code} display />;
        }
        const fenceTitle = extractFenceTitle(extractPreCodeMeta(node));
        const highlightedCode = (
          <RenderErrorBoundary fallback={<pre {...props}>{children}</pre>}>
            <Suspense fallback={<pre {...props}>{children}</pre>}>
              <SuspenseShikiCodeBlock
                className={codeBlock.className}
                code={codeBlock.code}
                themeName={diffThemeName}
                isStreaming={isStreaming}
              />
            </Suspense>
          </RenderErrorBoundary>
        );
        if (language === MERMAID_FENCE_LANGUAGE) {
          return (
            <MarkdownMermaidCodeBlock
              code={codeBlock.code}
              fenceTitle={fenceTitle}
              theme={resolvedTheme}
              isStreaming={isStreaming}
            >
              {highlightedCode}
            </MarkdownMermaidCodeBlock>
          );
        }
        return (
          <MarkdownCodeBlock
            code={codeBlock.code}
            language={language}
            fenceTitle={fenceTitle}
            theme={resolvedTheme}
          >
            {highlightedCode}
          </MarkdownCodeBlock>
        );
      },
    }),
    [
      diffThemeName,
      fileLinkParentSuffixByPath,
      isStreaming,
      markdownFileLinkMetaByHref,
      mathEnabled,
      onTaskListChange,
      threadRef,
      resolvedTheme,
      skills,
      taskListText,
    ],
  );

  return (
    <div
      className={cn(
        "chat-markdown w-full min-w-0 text-sm leading-relaxed text-foreground/80",
        className,
      )}
      onCopy={handleCopy}
    >
      <ReactMarkdown
        remarkPlugins={
          mathEnabled
            ? lineBreaks
              ? CHAT_MARKDOWN_REMARK_PLUGINS_WITH_BREAKS_AND_MATH
              : CHAT_MARKDOWN_REMARK_PLUGINS_WITH_MATH
            : lineBreaks
              ? CHAT_MARKDOWN_REMARK_PLUGINS_WITH_BREAKS
              : CHAT_MARKDOWN_REMARK_PLUGINS
        }
        rehypePlugins={rehypePlugins}
        components={markdownComponents}
        urlTransform={markdownUrlTransform}
      >
        {displayText}
      </ReactMarkdown>
    </div>
  );
}

const RenderedMarkdown = memo(MarkdownBody);

// The stream supplies complete snapshots. Parse at most once per animation
// frame and catch up on visibility changes, without buffering individual tokens.
// Settled messages bypass scheduling entirely, including while hidden.
function StreamingMarkdown(props: ChatMarkdownProps) {
  const [painted, setPainted] = useState(props.text);
  const latest = useRef(props.text);
  const pending = painted !== props.text;
  useLayoutEffect(() => {
    latest.current = props.text;
  }, [props.text]);
  useLayoutEffect(() => {
    if (!pending) return;
    let frame: number | undefined;
    const schedule = () => {
      if (frame !== undefined) window.cancelAnimationFrame(frame);
      if (document.visibilityState === "hidden") return;
      frame = window.requestAnimationFrame(() => {
        frame = undefined;
        setPainted(latest.current);
      });
    };
    schedule();
    document.addEventListener("visibilitychange", schedule);
    return () => {
      if (frame !== undefined) window.cancelAnimationFrame(frame);
      document.removeEventListener("visibilitychange", schedule);
    };
  }, [pending, painted]);
  return <RenderedMarkdown {...props} text={painted} />;
}

export default memo(function ChatMarkdown(props: ChatMarkdownProps) {
  return props.isStreaming ? <StreamingMarkdown {...props} /> : <RenderedMarkdown {...props} />;
});
