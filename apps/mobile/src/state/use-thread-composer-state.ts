import { restoreMessageQueue, moveQueueItem } from "../lib/messageQueue";
import { useAtomValue } from "@effect/atom-react";
import { useCallback, useEffect, useMemo, useState } from "react";

import { EnvironmentScopedThreadShell, isTransportConnectionError } from "@t3tools/client-runtime";
import { CommandId, MessageId, type EnvironmentId, type ThreadId } from "@t3tools/contracts";
import { deriveActiveWorkStartedAt } from "@t3tools/shared/orchestrationTiming";
import { Atom } from "effect/unstable/reactivity";

import { makeQueuedMessageMetadata } from "../lib/commandMetadata";
import {
  convertPastedImagesToAttachments,
  pasteComposerClipboard,
  pickComposerImages,
} from "../lib/composerImages";
import type { DraftComposerImageAttachment } from "../lib/composerImages";
import { scopedThreadKey } from "../lib/scopedEntities";
import { buildThreadFeed, type QueuedThreadMessage } from "../lib/threadActivity";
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
import { getEnvironmentClient } from "./environment-session-registry";
import type { ConnectedEnvironmentSummary } from "../state/remote-runtime-types";
import {
  setPendingConnectionError,
  useRemoteConnectionStatus,
} from "../state/use-remote-environment-registry";
import { useRemoteCatalog } from "../state/use-remote-catalog";
import { useSelectedThreadDetail } from "../state/use-thread-detail";
import { useThreadSelection } from "../state/use-thread-selection";

const dispatchingQueuedMessageIdAtom = Atom.make<MessageId | null>(null).pipe(
  Atom.keepAlive,
  Atom.withLabel("mobile:thread-composer:dispatching-message-id"),
);

/**
 * A send that lost its connection is retried, not dropped: the server dedupes
 * by command id, so a retry of one it did take just confirms it. The pause
 * keeps a socket that reports "ready" but fails every call from spinning.
 */
const QUEUED_MESSAGE_RETRY_DELAY_MS = 3_000;
const queuedMessageRetryNotBefore = new Map<MessageId, number>();

const queuedMessagesByThreadKeyAtom = Atom.make<Record<string, ReadonlyArray<QueuedThreadMessage>>>(
  {},
).pipe(Atom.keepAlive, Atom.withLabel("mobile:thread-composer:queued-messages"));

let queueLoaded = false;
let queueWrites: Promise<unknown> = Promise.resolve();
function setQueuedMessages(next: Record<string, ReadonlyArray<QueuedThreadMessage>>) {
  appAtomRegistry.set(queuedMessagesByThreadKeyAtom, next);
  const dispatching = appAtomRegistry.get(dispatchingQueuedMessageIdAtom);
  const document = JSON.stringify({
    version: 1,
    queues: Object.fromEntries(
      Object.entries(next).map(([key, messages]) => [
        key,
        messages.map((m) => ({
          ...m,
          error:
            m.error ||
            (m.messageId === dispatching
              ? "Interrupted before sending was confirmed. Retry to check its status."
              : null),
        })),
      ]),
    ),
  });
  queueWrites = queueWrites
    .then(async () => {
      const { File, Paths } = await import("expo-file-system");
      const { writeAsStringAsync } = await import("expo-file-system/legacy");
      await writeAsStringAsync(new File(Paths.document, "message-queue.json").uri, document);
    })
    .catch((error) => console.warn("Could not save message queue", error));
}
function ensureQueueLoaded() {
  if (queueLoaded) return;
  queueLoaded = true;
  void (async () => {
    try {
      const { File, Paths } = await import("expo-file-system");
      const file = new File(Paths.document, "message-queue.json");
      if (!file.exists) return;
      const document = JSON.parse(await file.text());
      if (document.version !== 1 || !document.queues || typeof document.queues !== "object") return;
      const current = appAtomRegistry.get(queuedMessagesByThreadKeyAtom);
      const restored = restoreMessageQueue(document);
      setQueuedMessages({ ...restored, ...current });
    } catch (error) {
      console.warn("Could not restore message queue", error);
    }
  })();
}

export function appendReviewCommentToDraft(input: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly text: string;
  readonly attachments?: ReadonlyArray<DraftComposerImageAttachment>;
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

function beginDispatchingQueuedMessage(queuedMessageId: MessageId): void {
  appAtomRegistry.set(dispatchingQueuedMessageIdAtom, queuedMessageId);
}

function finishDispatchingQueuedMessage(queuedMessageId: MessageId): void {
  const current = appAtomRegistry.get(dispatchingQueuedMessageIdAtom);
  appAtomRegistry.set(dispatchingQueuedMessageIdAtom, current === queuedMessageId ? null : current);
}

export function enqueueQueuedMessage(message: QueuedThreadMessage): void {
  const current = appAtomRegistry.get(queuedMessagesByThreadKeyAtom);
  const threadKey = scopedThreadKey(message.environmentId, message.threadId);
  setQueuedMessages({
    ...current,
    [threadKey]: [...(current[threadKey] ?? []), message],
  });
}

export function removeQueuedMessage(
  environmentId: EnvironmentId,
  threadId: ThreadId,
  queuedMessageId: MessageId,
  confirmed = false,
): void {
  if (!confirmed && appAtomRegistry.get(dispatchingQueuedMessageIdAtom) === queuedMessageId) return;
  const current = appAtomRegistry.get(queuedMessagesByThreadKeyAtom);
  const threadKey = scopedThreadKey(environmentId, threadId);
  const existing = current[threadKey];
  if (!existing) {
    return;
  }

  const nextQueue = existing.filter((entry) => entry.messageId !== queuedMessageId);
  const next = { ...current };
  if (nextQueue.length === 0) {
    delete next[threadKey];
  } else {
    next[threadKey] = nextQueue;
  }

  setQueuedMessages(next);
}

function updateQueuedMessage(message: QueuedThreadMessage, patch: Partial<QueuedThreadMessage>) {
  const key = scopedThreadKey(message.environmentId, message.threadId);
  const current = appAtomRegistry.get(queuedMessagesByThreadKeyAtom);
  setQueuedMessages({
    ...current,
    [key]: (current[key] ?? []).map((m) =>
      m.messageId === message.messageId ? { ...m, ...patch } : m,
    ),
  });
}
export function moveQueuedMessage(message: QueuedThreadMessage, direction: -1 | 1) {
  if (appAtomRegistry.get(dispatchingQueuedMessageIdAtom) === message.messageId) return;
  const key = scopedThreadKey(message.environmentId, message.threadId);
  const current = appAtomRegistry.get(queuedMessagesByThreadKeyAtom);
  const items = current[key] ?? [];
  const next = moveQueueItem(
    items,
    message.messageId,
    direction,
    appAtomRegistry.get(dispatchingQueuedMessageIdAtom),
  );
  if (items !== next) setQueuedMessages({ ...current, [key]: next });
}
export function queueThreadPrompt(
  input: Omit<QueuedThreadMessage, "messageId" | "commandId" | "createdAt" | "attachments">,
) {
  const metadata = makeQueuedMessageMetadata();
  enqueueQueuedMessage({
    ...input,
    messageId: MessageId.make(metadata.messageId),
    commandId: CommandId.make(metadata.commandId),
    createdAt: metadata.createdAt,
    attachments: [],
  });
}
function useQueuedMessageSender(threads: ReadonlyArray<EnvironmentScopedThreadShell>) {
  return useCallback(
    async (queuedMessage: QueuedThreadMessage) => {
      // Take the lock before awaiting; multiple mounted routes can observe the same queue.
      if (appAtomRegistry.get(dispatchingQueuedMessageIdAtom) !== null) return;
      const queue = appAtomRegistry.get(queuedMessagesByThreadKeyAtom)[
        scopedThreadKey(queuedMessage.environmentId, queuedMessage.threadId)
      ];
      if (!queue?.some((m) => m.messageId === queuedMessage.messageId)) return;
      const client = getEnvironmentClient(queuedMessage.environmentId);
      const thread = threads.find(
        (t) => t.environmentId === queuedMessage.environmentId && t.id === queuedMessage.threadId,
      );
      if (!client || !thread) return;
      beginDispatchingQueuedMessage(queuedMessage.messageId);
      updateQueuedMessage(queuedMessage, { error: null });
      try {
        await client.orchestration.dispatchCommand({
          type: "thread.turn.start",
          commandId: queuedMessage.commandId,
          threadId: queuedMessage.threadId,
          message: {
            messageId: queuedMessage.messageId,
            role: "user",
            text: queuedMessage.text,
            attachments: queuedMessage.attachments,
            ...(queuedMessage.replyToMessageId
              ? { replyToMessageId: queuedMessage.replyToMessageId }
              : {}),
          },
          ...(queuedMessage.sourceProposedPlan
            ? { sourceProposedPlan: queuedMessage.sourceProposedPlan }
            : {}),
          modelSelection: thread.modelSelection,
          runtimeMode: thread.runtimeMode,
          interactionMode: queuedMessage.interactionMode ?? thread.interactionMode,
          createdAt: queuedMessage.createdAt,
        });
        queuedMessageRetryNotBefore.delete(queuedMessage.messageId);
        if (queuedMessage.followupUpdate)
          await client.orchestration.dispatchCommand(queuedMessage.followupUpdate);
        removeQueuedMessage(
          queuedMessage.environmentId,
          queuedMessage.threadId,
          queuedMessage.messageId,
          true,
        );
      } catch (error) {
        if (isTransportConnectionError(error)) {
          queuedMessageRetryNotBefore.set(
            queuedMessage.messageId,
            Date.now() + QUEUED_MESSAGE_RETRY_DELAY_MS,
          );
          return;
        }
        queuedMessageRetryNotBefore.delete(queuedMessage.messageId);
        updateQueuedMessage(queuedMessage, {
          error: error instanceof Error ? error.message : "Could not send. Your message is saved.",
        });
      } finally {
        finishDispatchingQueuedMessage(queuedMessage.messageId);
      }
    },
    [threads],
  );
}
export function ThreadQueueDrainer() {
  const { threads } = useRemoteCatalog();
  const { connectedEnvironments } = useRemoteConnectionStatus();
  const dispatchingQueuedMessageId = useAtomValue(dispatchingQueuedMessageIdAtom);
  const queuedMessagesByThreadKey = useAtomValue(queuedMessagesByThreadKeyAtom);
  const sendQueuedMessage = useQueuedMessageSender(threads);
  useEffect(ensureQueueLoaded, []);
  useQueueDrain({
    threads,
    environments: connectedEnvironments,
    dispatchingQueuedMessageId,
    queuedMessagesByThreadKey,
    sendQueuedMessage,
  });
  return null;
}

function useQueueDrain(input: {
  readonly dispatchingQueuedMessageId: MessageId | null;
  readonly queuedMessagesByThreadKey: Record<string, ReadonlyArray<QueuedThreadMessage>>;
  readonly threads: ReadonlyArray<EnvironmentScopedThreadShell>;
  readonly environments: ReadonlyArray<ConnectedEnvironmentSummary>;
  readonly sendQueuedMessage: (message: QueuedThreadMessage) => Promise<void>;
}) {
  const {
    dispatchingQueuedMessageId,
    environments,
    queuedMessagesByThreadKey,
    sendQueuedMessage,
    threads,
  } = input;
  const [retryTick, setRetryTick] = useState(0);

  useEffect(() => {
    if (dispatchingQueuedMessageId !== null) {
      return;
    }

    let nextRetryAt: number | null = null;

    for (const [threadKey, queuedMessages] of Object.entries(queuedMessagesByThreadKey)) {
      const nextQueuedMessage = queuedMessages[0];
      if (!nextQueuedMessage || nextQueuedMessage.error) {
        continue;
      }

      const thread = threads.find(
        (candidate) => scopedThreadKey(candidate.environmentId, candidate.id) === threadKey,
      );
      if (!thread) {
        continue;
      }

      const environment = environments.find(
        (candidate) => candidate.environmentId === nextQueuedMessage.environmentId,
      );
      if (!environment || environment.connectionState !== "ready") {
        continue;
      }

      const threadStatus = thread.session?.status;
      if (threadStatus === "running" || threadStatus === "starting") {
        continue;
      }

      const retryNotBefore = queuedMessageRetryNotBefore.get(nextQueuedMessage.messageId);
      if (retryNotBefore !== undefined && retryNotBefore > Date.now()) {
        nextRetryAt = Math.min(nextRetryAt ?? retryNotBefore, retryNotBefore);
        continue;
      }

      void sendQueuedMessage(nextQueuedMessage);
      return;
    }

    if (nextRetryAt === null) {
      return;
    }
    const timer = setTimeout(
      () => setRetryTick((tick) => tick + 1),
      Math.max(0, nextRetryAt - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [
    retryTick,
    dispatchingQueuedMessageId,
    environments,
    queuedMessagesByThreadKey,
    sendQueuedMessage,
    threads,
  ]);
}

export function useThreadComposerState() {
  const { threads } = useRemoteCatalog();
  const { selectedThread: selectedThreadShell } = useThreadSelection();
  const selectedThread = useSelectedThreadDetail();
  const composerDrafts = useAtomValue(composerDraftsAtom);
  const dispatchingQueuedMessageId = useAtomValue(dispatchingQueuedMessageIdAtom);
  const queuedMessagesByThreadKey = useAtomValue(queuedMessagesByThreadKeyAtom);

  useEffect(() => {
    ensureComposerDraftsLoaded();
  }, []);

  const selectedThreadKey = selectedThreadShell
    ? scopedThreadKey(selectedThreadShell.environmentId, selectedThreadShell.id)
    : null;
  const selectedThreadQueuedMessages = useMemo(
    () => (selectedThreadKey ? (queuedMessagesByThreadKey[selectedThreadKey] ?? []) : []),
    [queuedMessagesByThreadKey, selectedThreadKey],
  );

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

  const sendQueuedMessage = useQueuedMessageSender(threads);

  // A queued message the conversation already shows was delivered, whatever
  // the send call reported. Clear it so it cannot linger as pending.
  useEffect(() => {
    if (!selectedThread || selectedThreadQueuedMessages.length === 0) {
      return;
    }
    const deliveredIds = new Set<string>(selectedThread.messages.map((message) => message.id));
    for (const queuedMessage of selectedThreadQueuedMessages) {
      if (deliveredIds.has(queuedMessage.messageId) && !queuedMessage.followupUpdate) {
        queuedMessageRetryNotBefore.delete(queuedMessage.messageId);
        removeQueuedMessage(
          queuedMessage.environmentId,
          queuedMessage.threadId,
          queuedMessage.messageId,
          true,
        );
      }
    }
  }, [selectedThread, selectedThreadQueuedMessages]);

  const enqueueDraft = useCallback((): QueuedThreadMessage | null => {
    if (!selectedThreadShell) {
      return null;
    }

    const threadKey = scopedThreadKey(selectedThreadShell.environmentId, selectedThreadShell.id);
    const draft = composerDrafts[threadKey];
    const text = (draft?.text ?? "").trim();
    const attachments = draft?.attachments ?? [];
    if (text.length === 0 && attachments.length === 0) {
      return null;
    }

    const metadata = makeQueuedMessageMetadata();
    const message: QueuedThreadMessage = {
      environmentId: selectedThreadShell.environmentId,
      threadId: selectedThreadShell.id,
      messageId: MessageId.make(metadata.messageId),
      commandId: CommandId.make(metadata.commandId),
      text,
      attachments,
      createdAt: metadata.createdAt,
    };
    enqueueQueuedMessage(message);
    clearComposerDraft(threadKey);
    return message;
  }, [composerDrafts, selectedThreadShell]);

  const onSendMessage = useCallback(() => {
    enqueueDraft();
  }, [enqueueDraft]);

  // Steering sends straight into the running turn instead of waiting for it to
  // finish — the same command a normal send uses, just not held in the queue.
  const onSteerMessage = useCallback(() => {
    const message = enqueueDraft();
    if (message) {
      void sendQueuedMessage(message);
    }
  }, [enqueueDraft, sendQueuedMessage]);

  const onSteerQueuedMessage = useCallback(
    (messageId: MessageId) => {
      if (dispatchingQueuedMessageId === messageId) {
        return;
      }
      const message = selectedThreadQueuedMessages.find(
        (candidate) => candidate.messageId === messageId,
      );
      if (message) {
        void sendQueuedMessage(message);
      }
    },
    [dispatchingQueuedMessageId, selectedThreadQueuedMessages, sendQueuedMessage],
  );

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
    const result = await pickComposerImages({
      existingCount: composerDrafts[threadKey]?.attachments.length ?? 0,
    });
    if (result.images.length > 0) {
      appendComposerDraftAttachments(threadKey, result.images);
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
    sendQueuedMessage,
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
