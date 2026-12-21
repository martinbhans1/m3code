import { useAtomValue } from "@effect/atom-react";
import {
  isInterruptError,
  isTransportConnectionError,
  managedRelaySessionAtom,
} from "@t3tools/client-runtime";
import type { EnvironmentId, MessageId, ThreadId } from "@t3tools/contracts";
import { Atom } from "effect/unstable/reactivity";
import { createElement, useCallback, useEffect, useMemo, useState } from "react";
import { Alert } from "react-native";
import {
  deleteTurn,
  persistTurn,
  readTurn,
  restoreTurns,
  saveTurnOrder,
  type MobileTurn,
  type OutboxItem,
} from "../lib/mobileOutbox";
import { nextOutboxTurn, visibleTurns } from "../lib/outboxDelivery";
import type { QueuedThreadMessage } from "../lib/threadActivity";
import { appAtomRegistry } from "./atom-registry";
import { getEnvironmentClient } from "./environment-session-registry";
import { useRemoteCatalog } from "./use-remote-catalog";
import {
  setPendingConnectionError,
  useRemoteConnectionStatus,
} from "./use-remote-environment-registry";
import { useCachedShellSnapshotMetadata } from "./use-shell-snapshot";

const queue = Atom.make<readonly OutboxItem[]>([]).pipe(Atom.keepAlive);
const sending = Atom.make<MessageId | null>(null).pipe(Atom.keepAlive);
const retryAt = new Map<MessageId, number>();
let initialized = false;

function initialize() {
  if (initialized) return;
  const items = restoreTurns(() =>
    setPendingConnectionError(
      "Could not restore a queued message. Its files were kept on this device.",
    ),
  );
  appAtomRegistry.set(queue, items);
  initialized = true;
}

function remove(item: OutboxItem) {
  if (!appAtomRegistry.get(queue).includes(item)) return;
  try {
    deleteTurn(item);
  } catch {
    setPendingConnectionError("Could not remove a queued message from this device.");
  }
  // The RPC result can arrive just before the shell reports the new
  // running turn. Do not accidentally steer the next queued message.
  const following = appAtomRegistry
    .get(queue)
    .find(
      (entry) =>
        item !== entry &&
        entry.environmentId === item.environmentId &&
        entry.command.threadId === item.command.threadId &&
        entry.accountId === item.accountId,
    );
  if (following && !retryAt.has(following.command.message.messageId)) {
    retryAt.set(following.command.message.messageId, Date.now() + 1000);
  }
  retryAt.delete(item.command.message.messageId);
  appAtomRegistry.set(
    queue,
    appAtomRegistry.get(queue).filter((entry) => entry !== item),
  );
}

function useVisibleTurns() {
  const items = useAtomValue(queue);
  const session = useAtomValue(managedRelaySessionAtom);
  const { connectedEnvironments } = useRemoteConnectionStatus();
  const visible = useMemo(
    () => visibleTurns(items, connectedEnvironments, session?.accountId),
    [items, connectedEnvironments, session],
  );
  return { visible, connectedEnvironments };
}

async function send(
  item: OutboxItem,
  alreadyCreated = false,
): Promise<"sent" | "pending" | "blocked"> {
  const client = getEnvironmentClient(item.environmentId);
  if (!client || appAtomRegistry.get(sending) || !appAtomRegistry.get(queue).includes(item))
    return "pending";
  const id = item.command.message.messageId;
  appAtomRegistry.set(sending, id);
  try {
    const { bootstrap, ...turn } = await readTurn(item);
    if (
      !appAtomRegistry.get(queue).includes(item) ||
      getEnvironmentClient(item.environmentId) !== client ||
      (item.accountId !== null &&
        item.accountId !== appAtomRegistry.get(managedRelaySessionAtom)?.accountId)
    ) {
      retryAt.set(id, Date.now() + 3000);
      return "pending";
    }
    // If the create reached the server before a disconnect, never repeat
    // worktree creation or setup scripts. Turn retries keep the command ID.
    await client.orchestration.dispatchCommand(
      bootstrap && !alreadyCreated ? { ...turn, bootstrap } : turn,
    );
    if (item.followupUpdate) await client.orchestration.dispatchCommand(item.followupUpdate);
    remove(item);
    return "sent";
  } catch (error) {
    if (!appAtomRegistry.get(queue).includes(item)) return "sent";
    if (isTransportConnectionError(error) || isInterruptError(error)) {
      retryAt.set(id, Date.now() + 3000);
    } else {
      retryAt.set(id, Infinity);
      Alert.alert(
        "Queued message couldn't be sent",
        error instanceof Error ? error.message : "The server rejected this message.",
        [
          { text: "Discard", style: "destructive", onPress: () => remove(item) },
          {
            text: "Retry",
            onPress: () => {
              retryAt.delete(id);
              appAtomRegistry.set(queue, [...appAtomRegistry.get(queue)]);
            },
          },
        ],
        { cancelable: false },
      );
      return "blocked";
    }
    return "pending";
  } finally {
    appAtomRegistry.set(sending, null);
    // A synchronously rejected RPC can batch both sending flags together.
    if (retryAt.has(id)) appAtomRegistry.set(queue, [...appAtomRegistry.get(queue)]);
  }
}

export function useQueueTurn() {
  const { connectedEnvironments } = useRemoteConnectionStatus();
  return useCallback(
    (
      environmentId: EnvironmentId,
      command: MobileTurn,
      immediate = false,
      followupUpdate?: OutboxItem["followupUpdate"],
    ) => {
      const env = connectedEnvironments.find((e) => e.environmentId === environmentId);
      const owner = env?.isRelayManaged
        ? appAtomRegistry.get(managedRelaySessionAtom)?.accountId
        : null;
      if (!env || owner === undefined) {
        Alert.alert("Message not queued", "Sign in to this connection first.");
        return null;
      }
      try {
        initialize();
        const item = persistTurn(environmentId, owner, command, followupUpdate);
        appAtomRegistry.set(queue, [...appAtomRegistry.get(queue), item]);
        return immediate && env.connectionState === "ready"
          ? send(item)
          : Promise.resolve("pending" as const);
      } catch {
        Alert.alert(
          "Message not queued",
          "Check available storage and try again. Your draft was kept.",
        );
        return null;
      }
    },
    [connectedEnvironments],
  );
}

export function useThreadOutbox(
  environmentId: EnvironmentId | undefined,
  threadId: ThreadId | undefined,
) {
  const { visible, connectedEnvironments } = useVisibleTurns();
  const dispatchingQueuedMessageId = useAtomValue(sending);
  const selected = useMemo(
    () =>
      visible.filter(
        (item) => item.environmentId === environmentId && item.command.threadId === threadId,
      ),
    [visible, environmentId, threadId],
  );
  const selectedThreadQueuedMessages = useMemo(
    () =>
      selected.map(
        ({ environmentId, command, attachments, followupUpdate }): QueuedThreadMessage => ({
          environmentId,
          threadId: command.threadId,
          commandId: command.commandId,
          messageId: command.message.messageId,
          createdAt: command.createdAt,
          text: command.message.text,
          ...(command.message.replyToMessageId
            ? { replyToMessageId: command.message.replyToMessageId }
            : {}),
          ...(followupUpdate ? { followupUpdate } : {}),
          ...(command.sourceProposedPlan ? { sourceProposedPlan: command.sourceProposedPlan } : {}),
          interactionMode: command.interactionMode,
          error: retryAt.get(command.message.messageId) === Infinity ? "Send failed" : null,
          attachments,
        }),
      ),
    [selected],
  );
  const acknowledge = useCallback(
    (delivered: Set<string>) => {
      for (const item of selected)
        if (!item.followupUpdate && delivered.has(item.command.message.messageId)) remove(item);
    },
    [selected],
  );
  const onSteerQueuedMessage = useCallback(
    (id: MessageId) => {
      const item = selected.find((item) => item.command.message.messageId === id);
      if (
        item &&
        connectedEnvironments.some(
          (env) => env.environmentId === environmentId && env.connectionState === "ready",
        )
      )
        void send(item, true);
    },
    [selected, connectedEnvironments, environmentId],
  );
  return {
    removeQueuedMessage(env: EnvironmentId, thread: ThreadId, id: MessageId) {
      if (env !== environmentId || thread !== threadId || appAtomRegistry.get(sending) === id)
        return;
      const item = selected.find((i) => i.command.message.messageId === id);
      if (item) remove(item);
    },
    moveQueuedMessage(message: QueuedThreadMessage, direction: 1 | -1) {
      const index = selected.findIndex((i) => i.command.message.messageId === message.messageId);
      const first = selected[index],
        second = selected[index + direction];
      if (
        !first ||
        !second ||
        [first, second].some((i) => i.command.message.messageId === appAtomRegistry.get(sending))
      )
        return;
      const items = [...appAtomRegistry.get(queue)];
      const a = items.indexOf(first),
        b = items.indexOf(second);
      if (a < 0 || b < 0) return;
      items[a] = second;
      items[b] = first;
      try {
        saveTurnOrder(items);
      } catch {
        Alert.alert("Cannot reorder messages", "Could not save the new order on this device.");
        return;
      }
      appAtomRegistry.set(queue, items);
    },
    acknowledge,
    dispatchingQueuedMessageId,
    selectedThreadQueuedMessages,
    onSteerQueuedMessage,
  };
}

// Mount once above navigation so relaunching into Home drains the queue too.
export function MobileOutbox() {
  const items = useAtomValue(queue);
  useEffect(() => {
    try {
      initialize();
    } catch {
      setPendingConnectionError("Could not open the mobile message queue.");
    }
  }, []);
  return items.length ? createElement(OutboxDrain) : null;
}

function OutboxDrain() {
  const { visible, connectedEnvironments } = useVisibleTurns();
  const dispatching = useAtomValue(sending);
  const { threads, projects } = useRemoteCatalog();
  const cached = useCachedShellSnapshotMetadata();
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (dispatching) return;
    const decision = nextOutboxTurn({
      visible,
      connectedEnvironments,
      threads,
      projects,
      cached,
      retryAt,
      now: Date.now(),
    });
    if (decision.kind === "send") {
      void send(decision.item, decision.alreadyCreated);
      return;
    }
    if (decision.kind === "wait") {
      const timer = setTimeout(
        () => setTick((v) => v + 1),
        Math.max(0, decision.until - Date.now()),
      );
      return () => clearTimeout(timer);
    }
  }, [cached, connectedEnvironments, dispatching, projects, threads, tick, visible]);
  return null;
}
