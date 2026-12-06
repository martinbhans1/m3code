import { parseSideChatCommand } from "@t3tools/client-runtime";

/**
 * Where a send from a conversation's composer goes. `/side <question>` starts a
 * side chat instead of reaching the conversation's own agent, so it is decided
 * before anything is queued.
 */
export type ComposerSendRoute =
  | { readonly kind: "message" }
  | { readonly kind: "side-chat"; readonly prompt: string }
  /** A bare `/side`: there is no question to start it with yet. */
  | { readonly kind: "side-chat-needs-question" }
  /** `/side` typed inside a side chat: side chats do not nest. */
  | { readonly kind: "side-chat-nested" };

export function routeComposerSend(input: {
  readonly text: string;
  readonly inSideChat: boolean;
}): ComposerSendRoute {
  const command = parseSideChatCommand(input.text);
  if (command === null) return { kind: "message" };
  if (input.inSideChat) return { kind: "side-chat-nested" };
  if (command.prompt.length === 0) return { kind: "side-chat-needs-question" };
  return { kind: "side-chat", prompt: command.prompt };
}
