/**
 * Side chats, as the web and phone clients share them.
 *
 * A side chat is a conversation started beside another one, to ask a quick
 * question without interrupting it. It is its own agent session, starts with
 * the main conversation's context (the server hands that over with its first
 * message), and stays attached to its main conversation instead of being
 * listed as a conversation of its own. Its answer comes back into the main
 * conversation through a link in a message there: "Add to chat", or `@` and
 * the side chat's title in the composer.
 *
 * @module sideChats
 */
import {
  DEFAULT_PROVIDER_INTERACTION_MODE,
  DEFAULT_RUNTIME_MODE,
  type ClientOrchestrationCommand,
  type CommandId,
  type MessageId,
  type ModelSelection,
  type OrchestrationThreadShell,
  type ProviderInteractionMode,
  type RuntimeMode,
  type ThreadId,
  type UploadChatAttachment,
} from "@t3tools/contracts";
import { sideChatReferenceLink } from "@t3tools/shared/sideChat";

export { sideChatReferenceLink };

/** The slash command that starts a side chat, typed in a conversation's composer. */
export const SIDE_CHAT_SLASH_COMMAND = "side";

export const SIDE_CHAT_SLASH_COMMAND_DESCRIPTION =
  "Ask a quick question in a side chat, without interrupting this conversation";

const SIDE_CHAT_COMMAND_REGEX = /^\s*\/side(?:\s+([\s\S]*))?$/i;

const SIDE_CHAT_TITLE_MAX_CHARS = 60;

/**
 * `/side <question>` as typed in a conversation's composer, or null for any
 * other text. A bare `/side` gives an empty prompt: open a side chat and let
 * the user type there.
 */
export function parseSideChatCommand(text: string): { readonly prompt: string } | null {
  const match = SIDE_CHAT_COMMAND_REGEX.exec(text);
  if (!match) return null;
  return { prompt: (match[1] ?? "").trim() };
}

/** A side chat is named after its first question. */
export function sideChatTitleFromPrompt(prompt: string): string {
  const firstLine = prompt.trim().split(/\r?\n/, 1)[0]?.replace(/\s+/g, " ").trim() ?? "";
  if (firstLine.length === 0) return "Side chat";
  return firstLine.length > SIDE_CHAT_TITLE_MAX_CHARS
    ? `${firstLine.slice(0, SIDE_CHAT_TITLE_MAX_CHARS - 1).trimEnd()}…`
    : firstLine;
}

/** What a side chat takes from the conversation it is opened beside. */
export interface SideChatParent {
  readonly id: ThreadId;
  readonly projectId: OrchestrationThreadShell["projectId"];
  readonly modelSelection: ModelSelection;
  readonly runtimeMode: RuntimeMode;
  readonly branch: string | null;
  readonly worktreePath: string | null;
}

/**
 * The one command that creates a side chat and sends its first message. One
 * command, so a failure cannot leave an empty side chat behind. The side chat
 * uses the parent checkout and, unless overridden, its model. Permissions
 * start at the app default independently of the parent.
 */
export function buildSideChatStartCommand(input: {
  readonly parent: SideChatParent;
  readonly threadId: ThreadId;
  readonly commandId: CommandId;
  readonly messageId: MessageId;
  readonly text: string;
  readonly attachments?: ReadonlyArray<UploadChatAttachment>;
  readonly modelSelection?: ModelSelection;
  readonly interactionMode?: ProviderInteractionMode;
  readonly createdAt: string;
}): Extract<ClientOrchestrationCommand, { type: "thread.turn.start" }> {
  const { parent } = input;
  const modelSelection = input.modelSelection ?? parent.modelSelection;
  const interactionMode = input.interactionMode ?? DEFAULT_PROVIDER_INTERACTION_MODE;
  const title = sideChatTitleFromPrompt(input.text);
  return {
    type: "thread.turn.start",
    commandId: input.commandId,
    threadId: input.threadId,
    message: {
      messageId: input.messageId,
      role: "user",
      text: input.text,
      attachments: [...(input.attachments ?? [])],
    },
    modelSelection,
    titleSeed: title,
    runtimeMode: DEFAULT_RUNTIME_MODE,
    interactionMode,
    bootstrap: {
      createThread: {
        projectId: parent.projectId,
        title,
        modelSelection,
        runtimeMode: DEFAULT_RUNTIME_MODE,
        interactionMode,
        branch: parent.branch,
        worktreePath: parent.worktreePath,
        sideChatOf: parent.id,
        createdAt: input.createdAt,
      },
    },
    createdAt: input.createdAt,
  };
}

interface SideChatLinkFields {
  readonly id: ThreadId;
  readonly sideChat?: boolean | undefined;
  readonly sourceThreadId: ThreadId | null;
}

export function isSideChat(thread: { readonly sideChat?: boolean | undefined }): boolean {
  return thread.sideChat === true;
}

/** Conversation lists show side chats beside their parent, never on their own. */
export function withoutSideChats<T extends { readonly sideChat?: boolean | undefined }>(
  threads: ReadonlyArray<T>,
): T[] {
  return threads.filter((thread) => !isSideChat(thread));
}

/** The side chats opened beside `parentId`, most recently active first. */
export function listSideChats<
  T extends SideChatLinkFields & {
    readonly archivedAt?: string | null | undefined;
    readonly createdAt: string;
    readonly updatedAt?: string | undefined;
  },
>(threads: ReadonlyArray<T>, parentId: ThreadId): T[] {
  return threads
    .filter(
      (thread) =>
        isSideChat(thread) &&
        thread.sourceThreadId === parentId &&
        (thread.archivedAt ?? null) === null,
    )
    .toSorted((left, right) =>
      (right.updatedAt ?? right.createdAt).localeCompare(left.updatedAt ?? left.createdAt),
    );
}

export interface SideChatMentionItem {
  readonly id: string;
  readonly threadId: ThreadId;
  readonly title: string;
  /** What choosing it puts into the message. */
  readonly link: string;
}

const SIDE_CHAT_MENTION_LIMIT = 5;

/**
 * The side chats the `@` picker offers in a conversation's composer: only that
 * conversation's own, matched on their title. A side chat with no message yet
 * has nothing to bring back, so it is left out.
 */
export function matchSideChatMentionItems<
  T extends SideChatLinkFields & {
    readonly title: string;
    readonly latestUserMessageAt: string | null;
    readonly archivedAt?: string | null | undefined;
    readonly createdAt: string;
    readonly updatedAt?: string | undefined;
  },
>(input: {
  readonly threads: ReadonlyArray<T>;
  readonly parentId: ThreadId;
  readonly query: string;
}): SideChatMentionItem[] {
  const query = input.query.trim().toLowerCase();
  return listSideChats(input.threads, input.parentId)
    .filter((thread) => thread.latestUserMessageAt !== null)
    .filter(
      (thread) =>
        query.length === 0 ||
        thread.title.toLowerCase().includes(query) ||
        "side chat".startsWith(query),
    )
    .slice(0, SIDE_CHAT_MENTION_LIMIT)
    .map((thread) => ({
      id: `side-chat:${thread.id}`,
      threadId: thread.id,
      title: thread.title,
      link: sideChatReferenceLink({ threadId: thread.id, title: thread.title }),
    }));
}

/**
 * Text with a side chat's link added for "Add to chat": on its own after what
 * is already typed, so it never splits a word, with a space after so the user
 * can keep typing.
 */
export function appendSideChatLink(
  draft: string,
  sideChat: { readonly id: ThreadId; readonly title: string },
): string {
  const link = sideChatReferenceLink({ threadId: sideChat.id, title: sideChat.title });
  if (draft.includes(link)) return draft;
  const separator = draft.length === 0 || /\s$/.test(draft) ? "" : " ";
  return `${draft}${separator}${link} `;
}
