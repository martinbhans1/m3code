import { createContext, useContext } from "react";

/**
 * Receives the path of a file link the reader tapped, exactly as the message
 * wrote it (including any `:line` suffix). Without a provider, file chips are
 * not tappable.
 */
export type MarkdownFileLinkHandler = (target: string) => void;

const MarkdownFileLinkHandlerContext = createContext<MarkdownFileLinkHandler | null>(null);

export const MarkdownFileLinkHandlerProvider = MarkdownFileLinkHandlerContext.Provider;

export function useMarkdownFileLinkHandler(): MarkdownFileLinkHandler | null {
  return useContext(MarkdownFileLinkHandlerContext);
}

/**
 * Gets first say over a tapped link that is neither a web page nor a file,
 * such as a link to a side chat. Returns true when it handled the link;
 * otherwise the link opens the usual way.
 */
export type MarkdownAppLinkHandler = (href: string) => boolean;

const MarkdownAppLinkHandlerContext = createContext<MarkdownAppLinkHandler | null>(null);

export const MarkdownAppLinkHandlerProvider = MarkdownAppLinkHandlerContext.Provider;

export function useMarkdownAppLinkHandler(): MarkdownAppLinkHandler | null {
  return useContext(MarkdownAppLinkHandlerContext);
}
