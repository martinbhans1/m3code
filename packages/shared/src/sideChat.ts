/**
 * How a message in a conversation points at one of its side chats.
 *
 * "Add to chat" and the composer's `@` picker both put the same markdown link
 * into the message: `[Side chat: <title>](side-chat:<threadId>)`. It reads as
 * the side chat's title wherever the message is shown, and the server finds the
 * link when the message is sent and hands the agent that side chat's messages
 * along with it. Shared so the clients that write the link and the server that
 * reads it cannot drift apart.
 *
 * @module sideChat
 */

export const SIDE_CHAT_LINK_SCHEME = "side-chat:";

/** Titles longer than this are cut in the link label; the link itself is exact. */
const SIDE_CHAT_LINK_LABEL_MAX_CHARS = 80;

const SIDE_CHAT_LINK_REGEX = /\]\(side-chat:([^)\s]+)\)/g;

/**
 * A title made safe for a markdown link label: brackets would end the label
 * early, and line breaks would split the link across lines.
 */
function sideChatLinkLabel(title: string): string {
  const flattened = title
    .replace(/[[\]]/g, (bracket) => (bracket === "[" ? "(" : ")"))
    .replace(/\s+/g, " ")
    .trim();
  const label =
    flattened.length > SIDE_CHAT_LINK_LABEL_MAX_CHARS
      ? `${flattened.slice(0, SIDE_CHAT_LINK_LABEL_MAX_CHARS - 1).trimEnd()}…`
      : flattened;
  return label.length > 0 ? label : "untitled";
}

/** The markdown link a message uses to bring a side chat into its conversation. */
export function sideChatReferenceLink(input: {
  readonly threadId: string;
  readonly title: string;
}): string {
  return `[Side chat: ${sideChatLinkLabel(input.title)}](${SIDE_CHAT_LINK_SCHEME}${encodeURIComponent(input.threadId)})`;
}

/** The side chat a link target points at, or null for any other link. */
export function parseSideChatLinkTarget(href: string): string | null {
  if (!href.startsWith(SIDE_CHAT_LINK_SCHEME)) return null;
  const encoded = href.slice(SIDE_CHAT_LINK_SCHEME.length);
  if (encoded.length === 0) return null;
  try {
    return decodeURIComponent(encoded);
  } catch {
    return null;
  }
}

/** Every side chat a message links to, once each, in the order they appear. */
export function extractSideChatReferenceIds(text: string): string[] {
  const ids: string[] = [];
  for (const match of text.matchAll(SIDE_CHAT_LINK_REGEX)) {
    const id = parseSideChatLinkTarget(`${SIDE_CHAT_LINK_SCHEME}${match[1] ?? ""}`);
    if (id !== null && !ids.includes(id)) ids.push(id);
  }
  return ids;
}
