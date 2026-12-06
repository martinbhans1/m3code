import { useCallback, useMemo } from "react";

import {
  appendSideChatLink,
  buildSideChatStartCommand,
  isSideChat,
  listSideChats,
  type EnvironmentScopedThreadShell,
} from "@t3tools/client-runtime";
import { CommandId, MessageId, ThreadId, type UploadChatAttachment } from "@t3tools/contracts";

import { makeTurnCommandMetadata } from "../lib/commandMetadata";
import { scopedThreadKey } from "../lib/scopedEntities";
import { appAtomRegistry } from "./atom-registry";
import { getEnvironmentClient } from "./environment-session-registry";
import { composerDraftsAtom, setComposerDraftText } from "./use-composer-drafts";
import { useRemoteCatalog } from "./use-remote-catalog";
import { useThreadSelection } from "./use-thread-selection";

const NO_SIDE_CHATS: ReadonlyArray<EnvironmentScopedThreadShell> = [];

/**
 * The selected conversation's side chats, or, when the selected thread is
 * itself a side chat, the conversation it hangs off.
 */
export function useSelectedThreadSideChats() {
  const { threads } = useRemoteCatalog();
  const { selectedThread } = useThreadSelection();
  const environmentId = selectedThread?.environmentId ?? null;
  const selectedIsSideChat = selectedThread !== null && isSideChat(selectedThread);

  const sideChats = useMemo(() => {
    if (!selectedThread || selectedIsSideChat) return NO_SIDE_CHATS;
    return listSideChats(
      threads.filter((thread) => thread.environmentId === selectedThread.environmentId),
      selectedThread.id,
    );
  }, [selectedIsSideChat, selectedThread, threads]);

  const parentThread = useMemo(() => {
    if (!selectedThread || !selectedIsSideChat || selectedThread.sourceThreadId === null) {
      return null;
    }
    return (
      threads.find(
        (thread) =>
          thread.environmentId === selectedThread.environmentId &&
          thread.id === selectedThread.sourceThreadId,
      ) ?? null
    );
  }, [selectedIsSideChat, selectedThread, threads]);

  /**
   * Creates a side chat of the selected conversation and sends it `prompt`, in
   * one command so a failure cannot leave an empty side chat behind. Resolves
   * with the side chat's id so the caller can open it.
   */
  const startSideChat = useCallback(
    async (
      prompt: string,
      attachments: ReadonlyArray<UploadChatAttachment> = [],
    ): Promise<ThreadId> => {
      const client = environmentId ? getEnvironmentClient(environmentId) : null;
      if (!client || !selectedThread) {
        throw new Error("Not connected to your computer.");
      }
      if (selectedIsSideChat) {
        throw new Error("A side chat cannot start a side chat of its own.");
      }
      const metadata = makeTurnCommandMetadata();
      const threadId = ThreadId.make(metadata.threadId);
      await client.orchestration.dispatchCommand(
        buildSideChatStartCommand({
          parent: {
            id: selectedThread.id,
            projectId: selectedThread.projectId,
            modelSelection: selectedThread.modelSelection,
            runtimeMode: selectedThread.runtimeMode,
            branch: selectedThread.branch,
            worktreePath: selectedThread.worktreePath,
          },
          threadId,
          commandId: CommandId.make(metadata.commandId),
          messageId: MessageId.make(metadata.messageId),
          text: prompt,
          attachments,
          createdAt: metadata.createdAt,
        }),
      );
      return threadId;
    },
    [environmentId, selectedIsSideChat, selectedThread],
  );

  /** "Add to chat": a link to this side chat at the end of its conversation's draft. */
  const addToParentDraft = useCallback(() => {
    if (!selectedThread || !selectedIsSideChat || selectedThread.sourceThreadId === null) {
      return;
    }
    const parentKey = scopedThreadKey(selectedThread.environmentId, selectedThread.sourceThreadId);
    const existing = appAtomRegistry.get(composerDraftsAtom)[parentKey]?.text ?? "";
    setComposerDraftText(
      parentKey,
      appendSideChatLink(existing, { id: selectedThread.id, title: selectedThread.title }),
    );
  }, [selectedIsSideChat, selectedThread]);

  return {
    isSideChat: selectedIsSideChat,
    /** Only a side chat with a question in it has an answer to bring back. */
    canAddToParent:
      selectedIsSideChat &&
      selectedThread?.sourceThreadId != null &&
      selectedThread.latestUserMessageAt !== null,
    parentThreadId: selectedIsSideChat ? (selectedThread?.sourceThreadId ?? null) : null,
    parentThread,
    sideChats,
    startSideChat,
    addToParentDraft,
  };
}
