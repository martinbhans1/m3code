import { CommandId, MessageId, ProjectId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import { extractSideChatReferenceIds } from "@t3tools/shared/sideChat";
import { describe, expect, it } from "vite-plus/test";

import {
  appendSideChatLink,
  buildSideChatStartCommand,
  listSideChats,
  matchSideChatMentionItems,
  parseSideChatCommand,
  sideChatTitleFromPrompt,
  withoutSideChats,
} from "./sideChats.ts";

const parentId = ThreadId.make("parent");

function thread(
  id: string,
  extra: Partial<{
    sideChat: boolean;
    sourceThreadId: ThreadId | null;
    title: string;
    latestUserMessageAt: string | null;
    archivedAt: string | null;
    updatedAt: string;
  }> = {},
) {
  return {
    id: ThreadId.make(id),
    sideChat: false,
    sourceThreadId: null as ThreadId | null,
    title: id,
    latestUserMessageAt: "2026-01-01T00:00:00.000Z" as string | null,
    archivedAt: null as string | null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...extra,
  };
}

describe("parseSideChatCommand", () => {
  it("reads the question after /side", () => {
    expect(parseSideChatCommand("/side which queue does it use?")).toEqual({
      prompt: "which queue does it use?",
    });
    expect(parseSideChatCommand("  /side\nfirst line\nsecond")).toEqual({
      prompt: "first line\nsecond",
    });
  });

  it("opens an empty side chat for a bare /side", () => {
    expect(parseSideChatCommand("/side")).toEqual({ prompt: "" });
    expect(parseSideChatCommand("/side   ")).toEqual({ prompt: "" });
  });

  it("ignores other text and other commands", () => {
    expect(parseSideChatCommand("/sidebar")).toBeNull();
    expect(parseSideChatCommand("/plan /side")).toBeNull();
    expect(parseSideChatCommand("ask about /side chats")).toBeNull();
  });
});

describe("sideChatTitleFromPrompt", () => {
  it("names the side chat after the first line of its question", () => {
    expect(sideChatTitleFromPrompt("Which queue?\nMore detail")).toBe("Which queue?");
    expect(sideChatTitleFromPrompt("")).toBe("Side chat");
    expect(sideChatTitleFromPrompt("x".repeat(100))).toHaveLength(60);
  });
});

describe("buildSideChatStartCommand", () => {
  it("creates the side chat beside its parent and sends the first message in one command", () => {
    const command = buildSideChatStartCommand({
      parent: {
        id: parentId,
        projectId: ProjectId.make("project-1"),
        modelSelection: { instanceId: ProviderInstanceId.make("claude"), model: "opus" },
        runtimeMode: "approval-required",
        branch: "feature/x",
        worktreePath: "/tmp/wt",
      },
      threadId: ThreadId.make("side-1"),
      commandId: CommandId.make("cmd-1"),
      messageId: MessageId.make("msg-1"),
      text: "Which queue?",
      createdAt: "2026-01-01T00:00:00.000Z",
    });
    expect(command.type).toBe("thread.turn.start");
    expect(command.runtimeMode).toBe("full-access");
    expect(command.bootstrap?.createThread?.runtimeMode).toBe("full-access");
    expect(command.bootstrap?.createThread).toMatchObject({
      projectId: "project-1",
      title: "Which queue?",
      branch: "feature/x",
      worktreePath: "/tmp/wt",
      sideChatOf: parentId,
    });
  });
});

describe("side chat lists", () => {
  const threads = [
    thread("parent"),
    thread("side-old", {
      sideChat: true,
      sourceThreadId: parentId,
      title: "Which queue?",
      updatedAt: "2026-01-01T00:00:01.000Z",
    }),
    thread("side-new", {
      sideChat: true,
      sourceThreadId: parentId,
      title: "Retry policy",
      updatedAt: "2026-01-01T00:00:02.000Z",
    }),
    thread("side-unused", {
      sideChat: true,
      sourceThreadId: parentId,
      title: "Untouched",
      latestUserMessageAt: null,
    }),
    thread("other-side", {
      sideChat: true,
      sourceThreadId: ThreadId.make("other"),
      title: "Which queue elsewhere",
    }),
    thread("spin-off", { sourceThreadId: parentId }),
  ];

  it("keeps side chats out of conversation lists, but not spin-offs", () => {
    expect(withoutSideChats(threads).map((entry) => entry.id)).toEqual(["parent", "spin-off"]);
  });

  it("lists a conversation's own side chats, most recently active first", () => {
    expect(listSideChats(threads, parentId).map((entry) => entry.id)).toEqual([
      "side-new",
      "side-old",
      "side-unused",
    ]);
  });

  it("offers only this conversation's side chats with a message to the @ picker", () => {
    const items = matchSideChatMentionItems({ threads, parentId, query: "queue" });
    expect(items.map((item) => item.threadId)).toEqual(["side-old"]);
    expect(extractSideChatReferenceIds(items[0]!.link)).toEqual(["side-old"]);
    expect(
      matchSideChatMentionItems({ threads, parentId, query: "" }).map((item) => item.threadId),
    ).toEqual(["side-new", "side-old"]);
  });
});

describe("appendSideChatLink", () => {
  const sideChat = { id: ThreadId.make("side-1"), title: "Which queue?" };

  it("adds the link after the draft without splitting a word, once", () => {
    const once = appendSideChatLink("Use this", sideChat);
    expect(once).toBe("Use this [Side chat: Which queue?](side-chat:side-1) ");
    expect(appendSideChatLink(once, sideChat)).toBe(once);
    expect(appendSideChatLink("", sideChat)).toBe("[Side chat: Which queue?](side-chat:side-1) ");
  });
});
