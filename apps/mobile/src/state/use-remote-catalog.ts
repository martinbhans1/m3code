import { usePendingThreadCreations } from "./use-pending-thread-creations";
import { optimisticShell } from "../lib/optimisticThreadCreation";
import { projectRemoteCatalog } from "./remote-catalog-projection";
import { useMemo } from "react";
import * as Order from "effect/Order";
import * as Arr from "effect/Array";

import { EnvironmentConnectionState, withoutSideChats } from "@t3tools/client-runtime";

import { ConnectedEnvironmentSummary } from "./remote-runtime-types";
import type { SavedRemoteConnection } from "../lib/connection";
import { useCachedShellSnapshotMetadata, useShellSnapshotStates } from "./use-shell-snapshot";
import {
  useRemoteConnectionStatus,
  useRemoteEnvironmentState,
} from "./use-remote-environment-registry";

function deriveOverallConnectionState(
  environments: ReadonlyArray<ConnectedEnvironmentSummary>,
): EnvironmentConnectionState {
  if (environments.length === 0) {
    return "idle";
  }
  if (environments.some((environment) => environment.connectionState === "ready")) {
    return "ready";
  }
  if (environments.some((environment) => environment.connectionState === "reconnecting")) {
    return "reconnecting";
  }
  if (environments.some((environment) => environment.connectionState === "connecting")) {
    return "connecting";
  }
  return "disconnected";
}

function listRemoteCatalogEnvironmentIds(
  savedConnectionsById: Readonly<Record<string, SavedRemoteConnection>>,
): ReadonlyArray<SavedRemoteConnection["environmentId"]> {
  const environmentIds: SavedRemoteConnection["environmentId"][] = [];
  for (const connection of Object.values(savedConnectionsById)) {
    environmentIds.push(connection.environmentId);
  }
  return environmentIds;
}

export interface RemoteCatalogState {
  readonly isLoadingSavedConnections: boolean;
  readonly hasSavedConnections: boolean;
  readonly hasLoadedShellSnapshot: boolean;
  readonly hasPendingShellSnapshot: boolean;
  readonly hasReadyEnvironment: boolean;
  readonly hasConnectingEnvironment: boolean;
  readonly connectionState: EnvironmentConnectionState;
  readonly connectionError: string | null;
  /** Environments that refused this phone's sign-in and need pairing again. */
  readonly signedOutEnvironmentLabels: ReadonlyArray<string>;
  readonly shellSnapshotError: string | null;
  readonly isUsingCachedData: boolean;
  readonly latestCachedSnapshotReceivedAt: string | null;
}

export function useRemoteCatalog() {
  const { connectedEnvironments, connectionError, connectionState } = useRemoteConnectionStatus();
  const { environmentStateById, isLoadingSavedConnection, savedConnectionsById } =
    useRemoteEnvironmentState();
  const catalogEnvironmentIds = useMemo(
    () => listRemoteCatalogEnvironmentIds(savedConnectionsById),
    [savedConnectionsById],
  );
  const shellSnapshotStates = useShellSnapshotStates(catalogEnvironmentIds);
  const cachedShellSnapshotMetadata = useCachedShellSnapshotMetadata();

  const pendingCreations = usePendingThreadCreations();
  const projection = projectRemoteCatalog(catalogEnvironmentIds, shellSnapshotStates);
  const { projects, projectsByKey, hasRemoteActivity } = projection;
  const { threads, threadsByKey } = useMemo(() => {
    const additions = pendingCreations
      .filter(
        (entry) =>
          savedConnectionsById[entry.environmentId] && !projection.threadsByKey.has(entry.key),
      )
      .flatMap((entry) =>
        entry.thread ? [optimisticShell(entry.environmentId, entry.thread)] : [],
      );
    if (!additions.length) return projection;
    const threads = [...additions, ...projection.threads];
    return {
      threads,
      threadsByKey: new Map(threads.map((t) => [`${t.environmentId}:${t.id}`, t])),
    };
  }, [pendingCreations, projection, savedConnectionsById]);

  // What a conversation list shows. A side chat lives beside its conversation,
  // so it is reachable from there and never listed on its own; `threads` keeps
  // it for everything that looks a thread up by id.
  const listedThreads = useMemo(() => withoutSideChats(threads), [threads]);

  const serverConfigByEnvironmentId = useMemo(
    () =>
      Object.fromEntries(
        Object.entries(environmentStateById).map(([environmentId, runtime]) => [
          environmentId,
          runtime.serverConfig ?? null,
        ]),
      ),
    [environmentStateById],
  );

  const overallConnectionState = useMemo(
    () => deriveOverallConnectionState(connectedEnvironments),
    [connectedEnvironments],
  );

  const state = useMemo<RemoteCatalogState>(() => {
    const shellSnapshots = Object.values(shellSnapshotStates);
    const cachedSnapshotReceivedAts: string[] = [];
    for (const environmentId of catalogEnvironmentIds) {
      const metadata = cachedShellSnapshotMetadata[environmentId];
      if (metadata) {
        cachedSnapshotReceivedAts.push(metadata.snapshotReceivedAt);
      }
    }
    let shellSnapshotError: string | null = null;
    for (const snapshot of shellSnapshots) {
      if (snapshot.error !== null) {
        shellSnapshotError = snapshot.error;
        break;
      }
    }
    return {
      isLoadingSavedConnections: isLoadingSavedConnection,
      hasSavedConnections: catalogEnvironmentIds.length > 0,
      hasLoadedShellSnapshot: shellSnapshots.some((snapshot) => snapshot.data !== null),
      hasPendingShellSnapshot: shellSnapshots.some((snapshot) => snapshot.isPending),
      hasReadyEnvironment: connectedEnvironments.some(
        (environment) => environment.connectionState === "ready",
      ),
      hasConnectingEnvironment: connectedEnvironments.some(
        (environment) =>
          environment.connectionState === "connecting" ||
          environment.connectionState === "reconnecting",
      ),
      connectionState: connectionState ?? overallConnectionState,
      connectionError,
      signedOutEnvironmentLabels: connectedEnvironments
        .filter((environment) => environment.credentialRejected)
        .map((environment) => environment.environmentLabel),
      shellSnapshotError,
      isUsingCachedData: cachedSnapshotReceivedAts.length > 0,
      latestCachedSnapshotReceivedAt:
        Arr.sort(cachedSnapshotReceivedAts, Order.flip(Order.String))[0] ?? null,
    };
  }, [
    cachedShellSnapshotMetadata,
    catalogEnvironmentIds,
    connectedEnvironments,
    connectionError,
    connectionState,
    isLoadingSavedConnection,
    overallConnectionState,
    shellSnapshotStates,
  ]);

  return {
    projects,
    threads,
    threadsByKey,
    projectsByKey,
    listedThreads,
    serverConfigByEnvironmentId,
    connectionState: state.connectionState,
    connectionError: state.connectionError,
    state,
    hasRemoteActivity,
  };
}
