import { useAtomValue } from "@effect/atom-react";
import { useCallback, useEffect, useMemo } from "react";

import { CommandId, MessageId, type EnvironmentId, type ThreadId } from "@t3tools/contracts";
import { deriveActiveWorkStartedAt } from "@t3tools/shared/orchestrationTiming";

import type { QueuedThreadMessage } from "../lib/threadActivity";
import { makeQueuedMessageMetadata } from "../lib/commandMetadata";
import {
  convertPastedImagesToAttachments,
  pasteComposerClipboard,
  pickComposerAttachments,
} from "../lib/composerImages";
import type { DraftComposerAttachment } from "../lib/composerImages";
import { scopedThreadKey } from "../lib/scopedEntities";
import { buildThreadFeed } from "../lib/threadActivity";
import { appAtomRegistry } from "../state/atom-registry";
import {
  appendComposerDraftAttachments,
  appendComposerDraftText,
  clearComposerDraft,
  composerDraftsAtom,
  ensureComposerDraftsLoaded,
  removeComposerDraftAttachment,
  setComposerDraftText,
  useComposerDraft,
} from "./use-composer-drafts";
import { useQueueTurn, useThreadOutbox } from "./use-mobile-outbox";
import { setPendingConnectionError } from "./use-remote-environment-registry";
import { useSelectedThreadDetail } from "../state/use-thread-detail";
import { useThreadSelection } from "../state/use-thread-selection";

export function appendReviewCommentToDraft(input: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly text: string;
  readonly attachments?: ReadonlyArray<DraftComposerAttachment>;
}): void {
  const threadKey = scopedThreadKey(input.environmentId, input.threadId);
  const existing = appAtomRegistry.get(composerDraftsAtom)[threadKey]?.text ?? "";
  const separator = existing.trim().length > 0 && !existing.endsWith("\n") ? "\n\n" : "";
  setComposerDraftText(threadKey, `${existing}${separator}${input.text}`);
  if (input.attachments && input.attachments.length > 0) {
    appendComposerDraftAttachments(threadKey, input.attachments);
  }
}

export function useThreadDraftForThread(input: {
  readonly environmentId?: EnvironmentId;
  readonly threadId?: ThreadId;
}) {
  const threadKey =
    input.environmentId && input.threadId
      ? scopedThreadKey(input.environmentId, input.threadId)
      : null;
  const draft = useComposerDraft(threadKey);

  return {
    draftMessage: draft.text,
    draftAttachments: draft.attachments,
  };
}

export function useThreadComposerState() {
  const queueTurn = useQueueTurn();
  const { selectedThread: selectedThreadShell } = useThreadSelection();
  const selectedThread = useSelectedThreadDetail();
  const composerDrafts = useAtomValue(composerDraftsAtom);
  const {
    moveQueuedMessage,
    removeQueuedMessage,
    acknowledge,
    dispatchingQueuedMessageId,
    selectedThreadQueuedMessages,
    onSteerQueuedMessage,
  } = useThreadOutbox(selectedThreadShell?.environmentId, selectedThreadShell?.id);
  useEffect(() => {
    ensureComposerDraftsLoaded();
  }, []);

  const selectedThreadKey = selectedThreadShell
    ? scopedThreadKey(selectedThreadShell.environmentId, selectedThreadShell.id)
    : null;
  const selectedThreadFeed = useMemo(
    () =>
      selectedThread
        ? buildThreadFeed(selectedThread, selectedThreadQueuedMessages, dispatchingQueuedMessageId)
        : [],
    [dispatchingQueuedMessageId, selectedThread, selectedThreadQueuedMessages],
  );

  const selectedDraft = selectedThreadKey ? composerDrafts[selectedThreadKey] : null;
  const draftMessage = selectedDraft?.text ?? "";
  const draftAttachments = selectedDraft?.attachments ?? [];
  const selectedThreadQueueCount = selectedThreadQueuedMessages.length;

  const selectedThreadSessionActivity = useMemo(() => {
    if (!selectedThread?.session) {
      return null;
    }

    return {
      orchestrationStatus: selectedThread.session.status,
      activeTurnId: selectedThread.session.activeTurnId ?? undefined,
    };
  }, [selectedThread]);

  // Only a message actually being handed over counts as work starting. A
  // message merely waiting in the queue is not, or one left behind on an idle
  // thread keeps a "Working for…" timer running forever.
  const queuedSendStartedAt =
    selectedThreadQueuedMessages.find((message) => message.messageId === dispatchingQueuedMessageId)
      ?.createdAt ?? null;
  const activeWorkStartedAt = useMemo(() => {
    if (!selectedThread) {
      return null;
    }

    return deriveActiveWorkStartedAt(
      selectedThread.latestTurn,
      selectedThreadSessionActivity,
      queuedSendStartedAt,
    );
  }, [queuedSendStartedAt, selectedThread, selectedThreadSessionActivity]);

  const activeThreadBusy =
    !!selectedThread &&
    (selectedThread.session?.status === "running" || selectedThread.session?.status === "starting");

  useEffect(() => {
    if (selectedThread && selectedThreadQueuedMessages.length) {
      acknowledge(new Set(selectedThread.messages.map((message) => message.id)));
    }
  }, [acknowledge, selectedThread, selectedThreadQueuedMessages]);

  const composerModel = selectedThread?.modelSelection ?? selectedThreadShell?.modelSelection;
  const enqueueDraft = useCallback(
    (steer: boolean) => {
      if (!selectedThreadShell || !composerModel) return;
      const threadKey = scopedThreadKey(selectedThreadShell.environmentId, selectedThreadShell.id);
      const draft = appAtomRegistry.get(composerDraftsAtom)[threadKey];
      const text = draft?.text.trim() ?? "";
      const attachments = draft?.attachments ?? [];
      if (!text && !attachments.length) return;
      const metadata = makeQueuedMessageMetadata();
      const queued = queueTurn(
        selectedThreadShell.environmentId,
        {
          type: "thread.turn.start",
          commandId: CommandId.make(metadata.commandId),
          threadId: selectedThreadShell.id,
          message: {
            messageId: MessageId.make(metadata.messageId),
            role: "user",
            text,
            attachments,
          },
          modelSelection: composerModel,
          runtimeMode: selectedThreadShell.runtimeMode,
          interactionMode: selectedThreadShell.interactionMode,
          createdAt: metadata.createdAt,
        },
        steer,
      );
      if (queued !== null) clearComposerDraft(threadKey);
    },
    [composerModel, queueTurn, selectedThreadShell],
  );

  const onSendMessage = useCallback(() => enqueueDraft(false), [enqueueDraft]);
  const onSteerMessage = useCallback(() => enqueueDraft(true), [enqueueDraft]);

  const onChangeDraftMessage = useCallback(
    (value: string) => {
      if (!selectedThreadShell) {
        return;
      }

      const threadKey = scopedThreadKey(selectedThreadShell.environmentId, selectedThreadShell.id);
      setComposerDraftText(threadKey, value);
    },
    [selectedThreadShell],
  );

  const onPickDraftImages = useCallback(async () => {
    if (!selectedThreadShell) {
      return;
    }

    const threadKey = scopedThreadKey(selectedThreadShell.environmentId, selectedThreadShell.id);
    const result = await pickComposerAttachments({
      existingCount: composerDrafts[threadKey]?.attachments.length ?? 0,
    });
    if (result.attachments.length > 0) {
      appendComposerDraftAttachments(threadKey, result.attachments);
    }
    if (result.error) {
      setPendingConnectionError(result.error);
    }
  }, [composerDrafts, selectedThreadShell]);

  const onPasteIntoDraft = useCallback(async () => {
    if (!selectedThreadShell) {
      return;
    }

    const threadKey = scopedThreadKey(selectedThreadShell.environmentId, selectedThreadShell.id);
    const result = await pasteComposerClipboard({
      existingCount: composerDrafts[threadKey]?.attachments.length ?? 0,
    });
    if (result.images.length > 0) {
      appendComposerDraftAttachments(threadKey, result.images);
    }
    if (result.text) {
      appendComposerDraftText(threadKey, result.text);
    }
    if (result.error) {
      setPendingConnectionError(result.error);
    }
  }, [composerDrafts, selectedThreadShell]);

  const onNativePasteImages = useCallback(
    async (uris: ReadonlyArray<string>) => {
      if (!selectedThreadShell || uris.length === 0) {
        return;
      }

      const threadKey = scopedThreadKey(selectedThreadShell.environmentId, selectedThreadShell.id);
      try {
        const images = await convertPastedImagesToAttachments({
          uris,
          existingCount: composerDrafts[threadKey]?.attachments.length ?? 0,
        });
        if (images.length > 0) {
          appendComposerDraftAttachments(threadKey, images);
        }
      } catch (error) {
        console.error("[native paste] error converting images", error);
      }
    },
    [composerDrafts, selectedThreadShell],
  );

  const onRemoveDraftImage = useCallback(
    (imageId: string) => {
      if (!selectedThreadShell) {
        return;
      }

      const threadKey = scopedThreadKey(selectedThreadShell.environmentId, selectedThreadShell.id);
      removeComposerDraftAttachment(threadKey, imageId);
    },
    [selectedThreadShell],
  );

  return {
    selectedThreadQueuedMessages,
    dispatchingQueuedMessageId,
    moveQueuedMessage,
    removeQueuedMessage,
    queueThreadPrompt(
      input: Omit<QueuedThreadMessage, "messageId" | "commandId" | "createdAt" | "attachments">,
    ) {
      if (
        !selectedThreadShell ||
        !composerModel ||
        input.threadId !== selectedThreadShell.id ||
        input.environmentId !== selectedThreadShell.environmentId
      )
        return null;
      const metadata = makeQueuedMessageMetadata();
      return queueTurn(
        input.environmentId,
        {
          type: "thread.turn.start",
          commandId: CommandId.make(metadata.commandId),
          threadId: input.threadId,
          message: {
            messageId: MessageId.make(metadata.messageId),
            role: "user",
            text: input.text,
            attachments: [],
            ...(input.replyToMessageId ? { replyToMessageId: input.replyToMessageId } : {}),
          },
          ...(input.sourceProposedPlan ? { sourceProposedPlan: input.sourceProposedPlan } : {}),
          modelSelection: composerModel,
          runtimeMode: selectedThreadShell.runtimeMode,
          interactionMode: input.interactionMode ?? selectedThreadShell.interactionMode,
          createdAt: metadata.createdAt,
        },
        false,
        input.followupUpdate,
      );
    },
    sendQueuedMessage: (message: QueuedThreadMessage) => onSteerQueuedMessage(message.messageId),
    selectedThreadFeed,
    selectedThreadQueueCount,
    activeWorkStartedAt,
    draftMessage,
    draftAttachments,
    activeThreadBusy,
    onChangeDraftMessage,
    onPickDraftImages,
    onPasteIntoDraft,
    onNativePasteImages,
    onRemoveDraftImage,
    onSendMessage,
    onSteerMessage,
    onSteerQueuedMessage,
  };
}
