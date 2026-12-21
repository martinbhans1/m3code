import { useMemo } from "react";
import * as Order from "effect/Order";
import * as Arr from "effect/Array";

import {
  EnvironmentConnectionState,
  EnvironmentScopedProjectShell,
  EnvironmentScopedThreadShell,
  scopeProjectShell,
  scopeThreadShell,
  withoutSideChats,
  type ShellSnapshotState,
} from "@t3tools/client-runtime";

import { threadActivityMs } from "../lib/threadSnooze";
import { ConnectedEnvironmentSummary } from "./remote-runtime-types";
import type { SavedRemoteConnection } from "../lib/connection";
import { useCachedShellSnapshotMetadata, useShellSnapshotStates } from "./use-shell-snapshot";
import {
  useRemoteConnectionStatus,
  useRemoteEnvironmentState,
} from "./use-remote-environment-registry";

const projectsSortOrder = Order.mapInput(
  Order.Struct({
    title: Order.String,
    environmentId: Order.String,
  }),
  (project: EnvironmentScopedProjectShell) => ({
    title: project.title,
    environmentId: project.environmentId,
  }),
);

// Newest activity first; a conversation woken from a snooze counts as active from its wake.
const threadsSortOrder = Order.mapInput(
  Order.Struct({
    activityAt: Order.flip(Order.Number),
    environmentId: Order.String,
  }),
  (thread: EnvironmentScopedThreadShell) => ({
    activityAt: threadActivityMs(thread),
    environmentId: thread.environmentId,
  }),
);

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

interface CatalogDerivedCache {
  readonly savedConnectionsById: Readonly<Record<string, SavedRemoteConnection>>;
  readonly snapshotDataByEnvironmentId: ReadonlyMap<string, unknown>;
  readonly projects: ReadonlyArray<EnvironmentScopedProjectShell>;
  readonly threads: ReadonlyArray<EnvironmentScopedThreadShell>;
  readonly listedThreads: ReadonlyArray<EnvironmentScopedThreadShell>;
}

let lastCatalogDerivedCache: CatalogDerivedCache | null = null;

function deriveCatalogCollections(
  savedConnectionsById: Readonly<Record<string, SavedRemoteConnection>>,
  shellSnapshotStates: Readonly<Record<string, ShellSnapshotState>>,
): Pick<CatalogDerivedCache, "projects" | "threads" | "listedThreads"> {
  if (
    lastCatalogDerivedCache &&
    lastCatalogDerivedCache.savedConnectionsById === savedConnectionsById
  ) {
    let matches = true;
    const connectionValues = Object.values(savedConnectionsById);
    if (lastCatalogDerivedCache.snapshotDataByEnvironmentId.size !== connectionValues.length) {
      matches = false;
    } else {
      for (const connection of connectionValues) {
        if (
          lastCatalogDerivedCache.snapshotDataByEnvironmentId.get(connection.environmentId) !==
          (shellSnapshotStates[connection.environmentId]?.data ?? null)
        ) {
          matches = false;
          break;
        }
      }
    }
    if (matches) {
      return lastCatalogDerivedCache;
    }
  }

  const snapshotDataByEnvironmentId = new Map<string, unknown>();
  const scopedProjects: EnvironmentScopedProjectShell[] = [];
  const scopedThreads: EnvironmentScopedThreadShell[] = [];

  for (const connection of Object.values(savedConnectionsById)) {
    const data = shellSnapshotStates[connection.environmentId]?.data ?? null;
    snapshotDataByEnvironmentId.set(connection.environmentId, data);
    if (!data) {
      continue;
    }
    for (const project of data.projects) {
      scopedProjects.push(scopeProjectShell(connection.environmentId, project));
    }
    for (const thread of data.threads) {
      scopedThreads.push(scopeThreadShell(connection.environmentId, thread));
    }
  }

  const projects = Arr.sort(scopedProjects, projectsSortOrder);
  const threads = Arr.sort(scopedThreads, threadsSortOrder);
  const listedThreads = withoutSideChats(threads);

  lastCatalogDerivedCache = {
    savedConnectionsById,
    snapshotDataByEnvironmentId,
    projects,
    threads,
    listedThreads,
  };
  return lastCatalogDerivedCache;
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

  const { projects, threads, listedThreads } = useMemo(
    () => deriveCatalogCollections(savedConnectionsById, shellSnapshotStates),
    [savedConnectionsById, shellSnapshotStates],
  );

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

  const hasRemoteActivity = useMemo(
    () =>
      threads.some(
        (thread) => thread.session?.status === "running" || thread.session?.status === "starting",
      ),
    [threads],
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
    listedThreads,
    serverConfigByEnvironmentId,
    connectionState: state.connectionState,
    connectionError: state.connectionError,
    state,
    hasRemoteActivity,
  };
}
