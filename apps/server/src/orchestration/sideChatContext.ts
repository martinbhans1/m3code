/**
 * sideChatContext — what an agent is told about a side chat's other half.
 *
 * A side chat is its own agent session, so it does not share the main
 * conversation's memory. Two moments bridge that, both as text built from the
 * messages this app stores:
 *
 * - A side chat's first message goes to its agent with the main conversation
 *   so far, so the quick question is asked with the same context.
 * - A message in the main conversation that links one of its side chats
 *   ("Add to chat", or `@` in the composer) goes to the main agent with that
 *   side chat's messages, so what was learned there is not lost.
 *
 * The stored messages, and so what the user sees, are untouched. Both blocks
 * are bounded the same way a rebuilt session's history is.
 *
 * @module sideChatContext
 */
import type { OrchestrationThread } from "@t3tools/contracts";
import { extractSideChatReferenceIds } from "@t3tools/shared/sideChat";

import { renderHistoryDigest, type SeedHistoryMessage } from "../provider/sessionSeedHistory.ts";

export const SIDE_CHAT_PARENT_CONTEXT_TAG = "main-conversation-context";
export const SIDE_CHAT_REFERENCE_TAG = "side-chat";
// Delegations use the side panel and its lifecycle, but receive only their
// explicit brief. Never forward the entire parent transcript to a second model.
export const DELEGATION_PREFIX = "delegation-";

type DigestThread = Pick<OrchestrationThread, "title" | "messages">;

/**
 * The conversation as the user sees it: user and assistant messages with text,
 * in order. Side-thread replies are left out the same way the seed leaves them
 * out. Unlike a rebuilt session, the unanswered tail is kept, and so is a reply
 * still being written: a side chat is usually opened while the main agent is
 * busy, and what it is busy with is the context the user is asking about.
 */
function digestMessages(thread: DigestThread): SeedHistoryMessage[] {
  return thread.messages.flatMap((message) =>
    message.replyToMessageId == null &&
    (message.role === "user" || message.role === "assistant") &&
    message.text.trim().length > 0
      ? [
          {
            role: message.role,
            text: message.streaming ? `${message.text}\n[… still being written]` : message.text,
            createdAt: message.createdAt,
          },
        ]
      : [],
  );
}

function quoteTitle(title: string): string {
  return `"${title.replace(/\s+/g, " ").trim()}"`;
}

/** The main conversation, as handed to a side chat's first message. */
export function renderSideChatParentContext(parent: DigestThread): string | undefined {
  return renderHistoryDigest(digestMessages(parent), {
    tag: SIDE_CHAT_PARENT_CONTEXT_TAG,
    introLines: [
      `This is a side chat. The user opened it beside their main conversation ${quoteTitle(parent.title)}`,
      "to ask something without interrupting it. Below is that conversation so far, rebuilt",
      "from the messages this app stores, so it is text only: no tool output or reasoning.",
      "Another agent may still be working in it, in the same workspace. Answer the user's",
      "question below with this as your context, and do not change files or start work the",
      "main conversation is doing unless the user asks you to.",
    ],
  })?.text;
}

/** One side chat, as handed to the main conversation when a message links it. */
export function renderSideChatReference(sideChat: DigestThread): string | undefined {
  return renderHistoryDigest(digestMessages(sideChat), {
    tag: SIDE_CHAT_REFERENCE_TAG,
    introLines: [
      `The user linked their side chat ${quoteTitle(sideChat.title)} in the message above. They`,
      "had it beside this conversation to ask something without interrupting you. Its",
      "messages follow, as text; use what was worked out there.",
    ],
  })?.text;
}

/**
 * Whether a side chat's next message is its first to reach an agent, and so
 * should carry the main conversation. Keyed on "no reply yet" rather than "one
 * message", so a first message that failed to start keeps its context when the
 * user sends again.
 */
export function needsSideChatParentContext(
  thread: Pick<OrchestrationThread, "id" | "sideChat" | "sourceThreadId" | "messages">,
): boolean {
  return (
    thread.sideChat &&
    !thread.id.startsWith(DELEGATION_PREFIX) &&
    thread.sourceThreadId !== null &&
    !thread.messages.some((message) => message.role === "assistant")
  );
}

/**
 * The side chats of `thread` that `messageText` links, in link order. A link to
 * anything else — another conversation's side chat, a thread that is gone — is
 * left as plain text.
 */
export function referencedSideChatIds(
  thread: Pick<OrchestrationThread, "id">,
  messageText: string,
): string[] {
  return extractSideChatReferenceIds(messageText).filter((id) => id !== thread.id);
}

/** Prepend or append the side chat blocks to the text going to the agent. */
export function withSideChatContext(
  input: string | undefined,
  blocks: {
    readonly parentContext?: string | undefined;
    readonly references?: ReadonlyArray<string>;
  },
): string | undefined {
  // A slash command takes its arguments from the rest of the line, so nothing
  // can be put in front of it, and anything after it would become arguments.
  if (!input || input.trimStart().startsWith("/")) return input;
  const references = blocks.references ?? [];
  const parts = [...(blocks.parentContext ? [blocks.parentContext] : []), input, ...references];
  return parts.join("\n\n");
}
