import { pendingThreadCreations } from "./use-pending-thread-creations";
import { shouldRecoverRemoteConnection } from "../lib/connectionRecovery";
import { useAtomValue } from "@effect/atom-react";
import { useCallback, useEffect, useMemo } from "react";
import { Alert, AppState } from "react-native";

import {
  type EnvironmentRuntimeState,
  createEnvironmentConnection,
  createEnvironmentConnectionAttemptRegistry,
  createKnownEnvironment,
  createWsRpcClient,
  EnvironmentConnectionState,
  ManagedRelayDpopSigner,
  WsTransport,
  remoteEndpointUrl,
  resolveRemoteDpopWebSocketConnectionUrl,
  resolveRemoteWebSocketConnectionUrl,
  isRemoteCredentialRejected,
  waitForManagedRelayClerkToken,
} from "@t3tools/client-runtime";
import type { EnvironmentId } from "@t3tools/contracts";
import * as Arr from "effect/Array";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Order from "effect/Order";
import * as Option from "effect/Option";
import { pipe } from "effect/Function";
import { Atom } from "effect/unstable/reactivity";
import {
  type SavedRemoteConnection,
  bootstrapRemoteConnection,
  type RemoteConnectionInput,
  isRelayManagedConnection,
  toStableSavedRemoteConnection,
} from "../lib/connection";
import { renewDeviceConnection, logoutDeviceConnection } from "../lib/deviceAuthorization";
import { refreshCloudEnvironmentConnection } from "../features/cloud/linkEnvironment";
import { terminalDebugLog } from "../features/terminal/terminalDebugLog";
import {
  clearCachedServerConfig,
  clearCachedShellSnapshot,
  clearCachedThreadDetailsForEnvironment,
  clearSavedConnection,
  loadCachedServerConfig,
  loadCachedShellSnapshot,
  loadSavedConnections,
  saveCachedServerConfig,
  saveCachedShellSnapshot,
  saveConnection,
} from "../lib/storage";
import { appAtomRegistry } from "./atom-registry";
import { mobileRuntime } from "../lib/runtime";
import {
  drainEnvironmentSessions,
  getEnvironmentSession,
  notifyEnvironmentConnectionListeners,
  removeEnvironmentSession,
  setEnvironmentSession,
} from "./environment-session-registry";
import { type ConnectedEnvironmentSummary } from "./remote-runtime-types";
import {
  invalidateSourceControlDiscoveryForEnvironment,
  resetSourceControlDiscoveryState,
} from "./use-source-control-discovery";
import {
  registerAgentAwarenessConnection,
  unregisterAgentAwarenessConnection,
  unregisterAllAgentAwarenessConnections,
} from "../features/agent-awareness/remoteRegistration";
import { environmentRuntimeManager, useEnvironmentRuntimeStates } from "./use-environment-runtime";
import {
  clearCachedShellSnapshotMetadata,
  hydrateCachedShellSnapshot,
  markShellSnapshotLive,
  shellSnapshotManager,
} from "./use-shell-snapshot";
import { subscribeTerminalMetadata, terminalSessionManager } from "./use-terminal-session";

const deviceRenewalTimers = new Map<EnvironmentId, ReturnType<typeof setInterval>>();
const terminalMetadataUnsubscribers = new Map<EnvironmentId, () => void>();
const environmentConnectionAttempts = createEnvironmentConnectionAttemptRegistry();
const SOCKET_OPEN_TIMEOUT_MS = 8_000;
const WORKSPACE_BOOTSTRAP_TIMEOUT_MS = 60_000;
const APP_RESUME_RECONNECT_COOLDOWN_MS = 2_000;
const connectionAttemptStartedAt = new Map<EnvironmentId, number>();
let lastAppResumeReconnectAt = Number.NEGATIVE_INFINITY;

interface RemoteEnvironmentLocalState {
  readonly isLoadingSavedConnection: boolean;
  readonly connectionPairingUrl: string;
  readonly pendingConnectionError: string | null;
  readonly savedConnectionsById: Record<EnvironmentId, SavedRemoteConnection>;
}

const isLoadingSavedConnectionAtom = Atom.make(true).pipe(
  Atom.keepAlive,
  Atom.withLabel("mobile:is-loading-saved-connection"),
);

const connectionPairingUrlAtom = Atom.make("").pipe(
  Atom.keepAlive,
  Atom.withLabel("mobile:connection-pairing-url"),
);

const pendingConnectionErrorAtom = Atom.make<string | null>(null).pipe(
  Atom.keepAlive,
  Atom.withLabel("mobile:pending-connection-error"),
);

const savedConnectionsByIdAtom = Atom.make<Record<EnvironmentId, SavedRemoteConnection>>({}).pipe(
  Atom.keepAlive,
  Atom.withLabel("mobile:saved-connections"),
);

export function useSavedConnection(
  environmentId: EnvironmentId | null,
): SavedRemoteConnection | null {
  const savedConnectionsById = useAtomValue(savedConnectionsByIdAtom);
  return environmentId !== null ? (savedConnectionsById[environmentId] ?? null) : null;
}

function getSavedConnectionsById(): Record<EnvironmentId, SavedRemoteConnection> {
  return appAtomRegistry.get(savedConnectionsByIdAtom);
}

function setIsLoadingSavedConnection(value: boolean): void {
  appAtomRegistry.set(isLoadingSavedConnectionAtom, value);
}

function setConnectionPairingUrl(pairingUrl: string): void {
  appAtomRegistry.set(connectionPairingUrlAtom, pairingUrl);
}

function clearConnectionPairingUrl(): void {
  appAtomRegistry.set(connectionPairingUrlAtom, "");
}

export function setPendingConnectionError(message: string | null): void {
  appAtomRegistry.set(pendingConnectionErrorAtom, message);
}

function clearPendingConnectionError(): void {
  appAtomRegistry.set(pendingConnectionErrorAtom, null);
}

function replaceSavedConnections(connections: Record<EnvironmentId, SavedRemoteConnection>): void {
  appAtomRegistry.set(savedConnectionsByIdAtom, connections);
}

function upsertSavedConnection(connection: SavedRemoteConnection): void {
  const current = appAtomRegistry.get(savedConnectionsByIdAtom);
  appAtomRegistry.set(savedConnectionsByIdAtom, {
    ...current,
    [connection.environmentId]: connection,
  });
}

function removeSavedConnection(environmentId: EnvironmentId): void {
  const current = appAtomRegistry.get(savedConnectionsByIdAtom);
  const next = { ...current };
  delete next[environmentId];
  appAtomRegistry.set(savedConnectionsByIdAtom, next);
}

function useRemoteEnvironmentLocalState(): RemoteEnvironmentLocalState {
  const isLoadingSavedConnection = useAtomValue(isLoadingSavedConnectionAtom);
  const connectionPairingUrl = useAtomValue(connectionPairingUrlAtom);
  const pendingConnectionError = useAtomValue(pendingConnectionErrorAtom);
  const savedConnectionsById = useAtomValue(savedConnectionsByIdAtom);

  return useMemo(
    () => ({
      isLoadingSavedConnection,
      connectionPairingUrl,
      pendingConnectionError,
      savedConnectionsById,
    }),
    [connectionPairingUrl, isLoadingSavedConnection, pendingConnectionError, savedConnectionsById],
  );
}

function setEnvironmentConnectionStatus(
  environmentId: EnvironmentId,
  state: ConnectedEnvironmentSummary["connectionState"],
  error?: string | null,
) {
  if (state === "connecting" || state === "reconnecting")
    connectionAttemptStartedAt.set(environmentId, Date.now());
  environmentRuntimeManager.patch({ environmentId }, (current) => ({
    ...current,
    connectionState: state,
    connectionError: error === undefined ? current.connectionError : error,
    // A rejected credential stays flagged until a fresh attempt starts.
    credentialRejected: state === "disconnected" ? current.credentialRejected : false,
  }));
}

export const CREDENTIAL_REJECTED_MESSAGE =
  "This phone's sign-in has expired or been revoked. Pair it again from the desktop app.";

function markCredentialRejected(environmentId: EnvironmentId) {
  environmentRuntimeManager.patch({ environmentId }, (current) => ({
    ...current,
    connectionState: "disconnected",
    connectionError: CREDENTIAL_REJECTED_MESSAGE,
    credentialRejected: true,
  }));
}

/**
 * The server refused the stored credential, so every reconnect would be
 * refused the same way. Stop the reconnect loop (keeping the cached chat list
 * on screen) and leave the environment flagged so the phone asks to pair again
 * instead of failing silently.
 */
function settleRejectedCredential(environmentId: EnvironmentId, isCurrentAttempt: () => boolean) {
  markCredentialRejected(environmentId);
  // Deferred: this runs inside the transport's own URL lookup, which the
  // disconnect is about to tear down.
  setTimeout(() => {
    if (!isCurrentAttempt()) return;
    void mobileRuntime
      .runPromise(disconnectEnvironment(environmentId, { preserveShellSnapshot: true }))
      .catch(() => undefined)
      .finally(() => markCredentialRejected(environmentId));
  }, 0);
}

function fromPromise<T>(tryPromise: () => Promise<T>): Effect.Effect<T, unknown> {
  return Effect.tryPromise({
    try: tryPromise,
    catch: (cause) => cause,
  });
}

export function disconnectEnvironment(
  environmentId: EnvironmentId,
  options?: {
    readonly preserveShellSnapshot?: boolean;
    readonly removeSaved?: boolean;
    readonly preserveConnectionAttempt?: boolean;
  },
): Effect.Effect<void, unknown> {
  return Effect.gen(function* () {
    if (!options?.preserveConnectionAttempt) {
      environmentConnectionAttempts.cancel(environmentId);
    }

    clearInterval(deviceRenewalTimers.get(environmentId));
    deviceRenewalTimers.delete(environmentId);
    const session = removeEnvironmentSession(environmentId);
    notifyEnvironmentConnectionListeners();
    if (session) {
      yield* fromPromise(() => session.connection.dispose());
    }
    terminalMetadataUnsubscribers.get(environmentId)?.();
    terminalMetadataUnsubscribers.delete(environmentId);
    unregisterAgentAwarenessConnection(environmentId);
    if (!options?.preserveShellSnapshot) {
      shellSnapshotManager.invalidate({ environmentId });
    }
    invalidateSourceControlDiscoveryForEnvironment(environmentId);
    terminalSessionManager.invalidateEnvironment(environmentId);
    // Keep the last model list and settings through a dropped connection: a
    // stale list is far better than an empty picker while the phone
    // reconnects, and live updates replace it as soon as they arrive.
    const lastServerConfig = options?.removeSaved
      ? null
      : environmentRuntimeManager.getSnapshot({ environmentId }).serverConfig;
    environmentRuntimeManager.invalidate({ environmentId });
    if (lastServerConfig) {
      environmentRuntimeManager.patch({ environmentId }, (runtime) => ({
        ...runtime,
        serverConfig: lastServerConfig,
      }));
    }

    if (options?.removeSaved) {
      const saved = (yield* fromPromise(loadSavedConnections)).find(
        (entry) => entry.environmentId === environmentId,
      );
      if (saved?.deviceRefreshToken) yield* fromPromise(() => logoutDeviceConnection(saved));
      yield* Effect.all(
        [
          fromPromise(() => clearSavedConnection(environmentId)),
          fromPromise(() => clearCachedShellSnapshot(environmentId)),
          fromPromise(() => clearCachedServerConfig(environmentId)),
          fromPromise(() => clearCachedThreadDetailsForEnvironment(environmentId)),
        ],
        { concurrency: 4 },
      );
      clearCachedShellSnapshotMetadata(environmentId);
      removeSavedConnection(environmentId);
    }
  });
}

export function connectSavedEnvironment(
  connection: SavedRemoteConnection,
  options?: { readonly persist?: boolean; readonly suppressBootstrapError?: boolean },
): Effect.Effect<void, unknown> {
  return Effect.gen(function* () {
    const connectionAttempt = environmentConnectionAttempts.begin(connection.environmentId);
    const isCurrentAttempt = connectionAttempt.isCurrent;
    let activeConnection = connection;
    let initialDpopAccessToken =
      options?.persist === false ? undefined : connection.dpopAccessToken;

    yield* disconnectEnvironment(connection.environmentId, {
      preserveShellSnapshot: true,
      preserveConnectionAttempt: true,
    });
    if (!isCurrentAttempt()) {
      return;
    }

    if (options?.persist !== false) {
      yield* fromPromise(() => saveConnection(toStableSavedRemoteConnection(connection)));
      if (!isCurrentAttempt()) {
        return;
      }
    }

    upsertSavedConnection(toStableSavedRemoteConnection(connection));
    setEnvironmentConnectionStatus(connection.environmentId, "connecting", null);
    shellSnapshotManager.markPending({ environmentId: connection.environmentId });

    let socketOpen = false;
    const transport = new WsTransport(
      () =>
        mobileRuntime.runPromise(
          isRelayManagedConnection(connection)
            ? Effect.gen(function* () {
                let dpopAccessToken = initialDpopAccessToken;
                initialDpopAccessToken = undefined;
                if (!dpopAccessToken) {
                  const clerkToken = yield* waitForManagedRelayClerkToken(appAtomRegistry);
                  const refreshedConnection = yield* refreshCloudEnvironmentConnection({
                    clerkToken,
                    connection: activeConnection,
                  });
                  const stableConnection = toStableSavedRemoteConnection(refreshedConnection);
                  activeConnection = refreshedConnection;
                  if (isCurrentAttempt()) {
                    yield* fromPromise(() => saveConnection(stableConnection));
                    upsertSavedConnection(stableConnection);
                  }
                  dpopAccessToken = refreshedConnection.dpopAccessToken;
                }
                if (!dpopAccessToken) {
                  return yield* Effect.fail(
                    new Error("Managed environment connection did not return a DPoP access token."),
                  );
                }
                const signer = yield* ManagedRelayDpopSigner;
                const dpop = yield* signer.createProof({
                  method: "POST",
                  url: remoteEndpointUrl(
                    activeConnection.httpBaseUrl,
                    "/api/auth/websocket-ticket",
                  ),
                  accessToken: dpopAccessToken,
                });
                return yield* resolveRemoteDpopWebSocketConnectionUrl({
                  wsBaseUrl: activeConnection.wsBaseUrl,
                  httpBaseUrl: activeConnection.httpBaseUrl,
                  accessToken: dpopAccessToken,
                  dpopProof: dpop,
                });
              })
            : Effect.gen(function* () {
                activeConnection = yield* fromPromise(() =>
                  renewDeviceConnection(activeConnection),
                );
                if (isCurrentAttempt()) upsertSavedConnection(activeConnection);
                return yield* resolveRemoteWebSocketConnectionUrl({
                  wsBaseUrl: activeConnection.wsBaseUrl,
                  httpBaseUrl: activeConnection.httpBaseUrl,
                  bearerToken: activeConnection.bearerToken ?? "",
                }).pipe(
                  Effect.mapError((error) => {
                    if (!isRemoteCredentialRejected(error)) return error;
                    if (isCurrentAttempt()) {
                      settleRejectedCredential(connection.environmentId, isCurrentAttempt);
                    }
                    return new Error(CREDENTIAL_REJECTED_MESSAGE);
                  }),
                );
              }),
        ),
      {
        onOpen: () => {
          socketOpen = true;
        },
        onAttempt: () => {
          socketOpen = false;
          if (!isCurrentAttempt()) {
            return;
          }

          environmentRuntimeManager.patch(
            { environmentId: connection.environmentId },
            (previous) => {
              if (
                previous.connectionState !== "connecting" &&
                previous.connectionState !== "reconnecting"
              ) {
                connectionAttemptStartedAt.set(connection.environmentId, Date.now());
              }
              const nextState =
                previous.connectionState === "ready" || previous.connectionState === "reconnecting"
                  ? "reconnecting"
                  : "connecting";
              const keepSettledFailure =
                previous.connectionState === "disconnected" && previous.connectionError !== null;
              return {
                ...previous,
                connectionState: keepSettledFailure ? "disconnected" : nextState,
                connectionError: keepSettledFailure ? previous.connectionError : null,
                credentialRejected: keepSettledFailure ? previous.credentialRejected : false,
              };
            },
          );
        },
        onError: (message) => {
          if (isCurrentAttempt()) {
            setEnvironmentConnectionStatus(connection.environmentId, "disconnected", message);
          }
        },
        onClose: (details) => {
          socketOpen = false;
          if (!isCurrentAttempt()) {
            return;
          }

          const reason =
            details.reason.trim().length > 0
              ? details.reason
              : details.code === 1000
                ? null
                : `Remote connection closed (${details.code}).`;
          setEnvironmentConnectionStatus(connection.environmentId, "disconnected", reason);
        },
      },
    );

    const client = createWsRpcClient(transport);
    const environmentConnection = createEnvironmentConnection({
      kind: "saved",
      knownEnvironment: {
        ...createKnownEnvironment({
          id: connection.environmentId,
          label: connection.environmentLabel,
          source: "manual",
          target: {
            httpBaseUrl: connection.httpBaseUrl,
            wsBaseUrl: connection.wsBaseUrl,
          },
        }),
        environmentId: connection.environmentId,
      },
      client,
      applyShellEvent: (event, environmentId) => {
        if (isCurrentAttempt()) {
          shellSnapshotManager.applyEvent({ environmentId }, event);
        }
      },
      syncShellSnapshot: (snapshot, environmentId) => {
        if (!isCurrentAttempt()) {
          return;
        }

        shellSnapshotManager.syncSnapshot({ environmentId }, snapshot);
        markShellSnapshotLive(environmentId);
        void saveCachedShellSnapshot(environmentId, snapshot).catch(() => undefined);
        environmentRuntimeManager.patch({ environmentId }, (runtime) => ({
          ...runtime,
          connectionState: "ready",
          connectionError: null,
          credentialRejected: false,
        }));
      },
      readShellSnapshot: (environmentId) =>
        shellSnapshotManager.getSnapshot({ environmentId }).data,
      onShellResubscribe: (environmentId) => {
        if (isCurrentAttempt()) {
          shellSnapshotManager.markPending({ environmentId });
        }
      },
      onConfigSnapshot: (serverConfig) => {
        if (isCurrentAttempt()) {
          void saveCachedServerConfig(connection.environmentId, serverConfig);
          environmentRuntimeManager.patch(
            { environmentId: connection.environmentId },
            (runtime) => ({
              ...runtime,
              serverConfig,
            }),
          );
        }
      },
    });

    if (!isCurrentAttempt()) {
      yield* fromPromise(() => environmentConnection.dispose());
      return;
    }

    setEnvironmentSession(connection.environmentId, {
      client,
      connection: environmentConnection,
    });

    // The first shell snapshot waits for repository discovery on the desktop.
    // Keep a short deadline for unreachable hosts, but don't discard an open
    // connection while the workspace is loading. Both waits use the same gate.
    const firstSnapshot = environmentConnection.ensureBootstrapped();
    const waitForSnapshot = fromPromise(() => firstSnapshot);
    const bootstrap = waitForSnapshot.pipe(
      Effect.timeoutOrElse({
        duration: Duration.millis(SOCKET_OPEN_TIMEOUT_MS),
        orElse: () =>
          socketOpen && isCurrentAttempt()
            ? waitForSnapshot.pipe(
                Effect.timeoutOrElse({
                  duration: Duration.millis(
                    WORKSPACE_BOOTSTRAP_TIMEOUT_MS - SOCKET_OPEN_TIMEOUT_MS,
                  ),
                  orElse: () =>
                    Effect.fail(
                      new Error(
                        "Connected, but the workspace took too long to load. Reconnect from Settings to try again.",
                      ),
                    ),
                }),
              )
            : Effect.fail(new Error("Environment did not respond before the connection timeout.")),
      }),
      Effect.tapError((error: unknown) =>
        isCurrentAttempt()
          ? Effect.gen(function* () {
              setEnvironmentConnectionStatus(
                connection.environmentId,
                "disconnected",
                error instanceof Error ? error.message : "Failed to bootstrap remote connection.",
              );
              const pendingSession = removeEnvironmentSession(connection.environmentId);
              notifyEnvironmentConnectionListeners();
              if (pendingSession) {
                yield* fromPromise(() => pendingSession.connection.dispose());
              }
            })
          : Effect.void,
      ),
    );
    const bootstrapped = yield* options?.suppressBootstrapError
      ? bootstrap.pipe(
          Effect.as(true),
          Effect.catch(() => Effect.succeed(false)),
        )
      : bootstrap.pipe(Effect.as(true));

    if (!bootstrapped || !isCurrentAttempt()) {
      return;
    }

    terminalMetadataUnsubscribers.set(
      connection.environmentId,
      subscribeTerminalMetadata({
        environmentId: connection.environmentId,
        client,
      }),
    );
    terminalDebugLog("registry:terminal-metadata-subscribed", {
      environmentId: connection.environmentId,
    });
    if (activeConnection.deviceRefreshToken) {
      deviceRenewalTimers.set(
        connection.environmentId,
        setInterval(() => {
          if (!isCurrentAttempt()) return;
          void renewDeviceConnection(activeConnection)
            .then((renewed) => {
              if (isCurrentAttempt()) {
                activeConnection = renewed;
                upsertSavedConnection(renewed);
                if (client.isHeartbeatFresh()) {
                  setEnvironmentConnectionStatus(connection.environmentId, "ready", null);
                }
              }
            })
            .catch(() => {
              // One failed renewal on a live socket is a network blip, and the
              // next tick retries. Flagging it marked a working connection as
              // broken, and the error stuck until a full resync.
              if (isCurrentAttempt() && !client.isHeartbeatFresh())
                setEnvironmentConnectionStatus(
                  connection.environmentId,
                  "disconnected",
                  "Device authorization renewal failed. Reconnect to retry.",
                );
            });
        }, 30_000),
      );
    }
    registerAgentAwarenessConnection(toStableSavedRemoteConnection(activeConnection));
    notifyEnvironmentConnectionListeners();
  });
}

export function reconnectEnvironmentConnectionsAfterAppResume(reason: string): void {
  const now = Date.now();
  if (now - lastAppResumeReconnectAt < APP_RESUME_RECONNECT_COOLDOWN_MS) return;

  for (const connection of Object.values(getSavedConnectionsById())) {
    const session = getEnvironmentSession(connection.environmentId);
    const state = environmentRuntimeManager.getSnapshot({
      environmentId: connection.environmentId,
    });
    const needsDeviceRefresh =
      Boolean(connection.deviceRefreshToken) && (connection.accessExpiresAt ?? 0) <= now + 60_000;
    if (
      !needsDeviceRefresh &&
      !shouldRecoverRemoteConnection({
        state: state.connectionState,
        hasSession: session !== null,
        heartbeatFresh: session?.client.isHeartbeatFresh() ?? false,
        resumed: reason === "appstate",
        bootstrapExpired:
          now - (connectionAttemptStartedAt.get(connection.environmentId) ?? now) >
          WORKSPACE_BOOTSTRAP_TIMEOUT_MS + 5_000,
      })
    )
      continue;

    lastAppResumeReconnectAt = now;
    // Use the bounded bootstrap path. In-place reconnect can otherwise wait
    // forever for a snapshot, and a failed cold start has no session to recover.
    void mobileRuntime
      .runPromise(
        connectSavedEnvironment(connection, {
          persist: false,
          suppressBootstrapError: true,
        }),
      )
      .catch((error: unknown) => {
        terminalDebugLog("registry:app-resume-reconnect-failed", {
          environmentId: connection.environmentId,
          reason,
          error: error instanceof Error ? error.message : String(error),
        });
      });
  }
}

function subscribeAppResumeReconnects(): () => void {
  let previousAppState = AppState.currentState;
  const subscription = AppState.addEventListener("change", (nextAppState) => {
    const wasInactive = previousAppState !== "active";
    previousAppState = nextAppState;
    if (nextAppState === "active" && wasInactive) {
      reconnectEnvironmentConnectionsAfterAppResume("appstate");
    }
  });

  // iOS can lose its socket while foregrounded too (Wi-Fi/Tailscale changes).
  // Retry failed connections only; never interrupt an in-flight bootstrap.
  const retryTimer = setInterval(() => {
    if (AppState.currentState === "active") {
      reconnectEnvironmentConnectionsAfterAppResume("foreground-retry");
    }
  }, 15_000);
  return () => {
    clearInterval(retryTimer);
    subscription.remove();
  };
}

const environmentsSortOrder = Order.mapInput(
  Order.Struct({
    environmentLabel: Order.String,
  }),
  (environment: ConnectedEnvironmentSummary) => ({
    environmentLabel: environment.environmentLabel,
  }),
);

function deriveConnectedEnvironments(
  savedConnectionsById: Record<string, SavedRemoteConnection>,
  environmentStateById: Record<EnvironmentId, EnvironmentRuntimeState>,
): ReadonlyArray<ConnectedEnvironmentSummary> {
  return Arr.sort(
    Object.values(savedConnectionsById).map((connection) => {
      const runtime = environmentStateById[connection.environmentId];
      return {
        environmentId: connection.environmentId,
        environmentLabel: connection.environmentLabel,
        displayUrl: connection.displayUrl,
        isRelayManaged: isRelayManagedConnection(connection),
        connectionState: runtime?.connectionState ?? "idle",
        connectionError: runtime?.connectionError ?? null,
        credentialRejected: runtime?.credentialRejected ?? false,
      };
    }),
    environmentsSortOrder,
  );
}

export function useRemoteEnvironmentBootstrap() {
  useEffect(() => {
    let cancelled = false;
    const unsubscribeAppResumeReconnects = subscribeAppResumeReconnects();

    void (async () => {
      try {
        const connections = await loadSavedConnections();
        if (cancelled) {
          return;
        }

        replaceSavedConnections(
          Object.fromEntries(
            connections.map((connection) => [connection.environmentId, connection]),
          ),
        );

        setIsLoadingSavedConnection(false);

        await Promise.all(
          connections.map(async (connection) => {
            const [cached, cachedConfig] = await Promise.all([
              loadCachedShellSnapshot(connection.environmentId),
              loadCachedServerConfig(connection.environmentId),
            ]);
            if (!cancelled && cached) {
              hydrateCachedShellSnapshot(cached);
            }
            if (!cancelled && cachedConfig) {
              // Only fill the gap: a live config that already arrived wins.
              environmentRuntimeManager.patch(
                { environmentId: connection.environmentId },
                (runtime) =>
                  runtime.serverConfig ? runtime : { ...runtime, serverConfig: cachedConfig },
              );
            }
          }),
        );

        if (cancelled) {
          return;
        }

        await mobileRuntime.runPromise(
          Effect.all(
            connections.map((connection) =>
              connectSavedEnvironment(connection, {
                persist: false,
                suppressBootstrapError: true,
              }),
            ),
            { concurrency: "unbounded" },
          ),
        );
      } catch {
        if (!cancelled) {
          setIsLoadingSavedConnection(false);
        }
      }
    })();

    return () => {
      cancelled = true;
      unsubscribeAppResumeReconnects();
      for (const timer of deviceRenewalTimers.values()) clearInterval(timer);
      deviceRenewalTimers.clear();
      for (const session of drainEnvironmentSessions()) {
        void session.connection.dispose();
      }
      for (const unsubscribe of terminalMetadataUnsubscribers.values()) {
        unsubscribe();
      }
      terminalMetadataUnsubscribers.clear();
      environmentConnectionAttempts.clear();
      unregisterAllAgentAwarenessConnections();
      environmentRuntimeManager.invalidate();
      shellSnapshotManager.invalidate();
      resetSourceControlDiscoveryState();
      terminalSessionManager.invalidate();
      notifyEnvironmentConnectionListeners();
    };
  }, []);
}

export function useRemoteEnvironmentState() {
  const state = useRemoteEnvironmentLocalState();
  const environmentStateById = useEnvironmentRuntimeStates(
    Object.values(state.savedConnectionsById).map((connection) => connection.environmentId),
  );

  return useMemo(
    () => ({
      ...state,
      environmentStateById,
    }),
    [environmentStateById, state],
  );
}

export function useRemoteConnectionStatus() {
  const { environmentStateById, pendingConnectionError, savedConnectionsById } =
    useRemoteEnvironmentState();

  const connectedEnvironments = useMemo(
    () => deriveConnectedEnvironments(savedConnectionsById, environmentStateById),
    [environmentStateById, savedConnectionsById],
  );

  const connectionState = useMemo<EnvironmentConnectionState>(() => {
    if (connectedEnvironments.length === 0) {
      return "idle";
    }
    if (connectedEnvironments.some((environment) => environment.connectionState === "ready")) {
      return "ready";
    }
    if (
      connectedEnvironments.some((environment) => environment.connectionState === "reconnecting")
    ) {
      return "reconnecting";
    }
    if (connectedEnvironments.some((environment) => environment.connectionState === "connecting")) {
      return "connecting";
    }
    return "disconnected";
  }, [connectedEnvironments]);

  const connectionError = useMemo(
    () =>
      pipe(
        Arr.appendAll(
          [pendingConnectionError],
          Arr.map(connectedEnvironments, (environment) => environment.connectionError),
        ),
        Arr.findFirst((value) => value !== null),
        Option.getOrNull,
      ),
    [connectedEnvironments, pendingConnectionError],
  );

  return {
    connectedEnvironments,
    connectionState,
    connectionError,
  };
}

export function useRemoteConnections() {
  const { connectionPairingUrl, pendingConnectionError } = useRemoteEnvironmentState();
  const { connectedEnvironments, connectionError, connectionState } = useRemoteConnectionStatus();

  const connectWithInput = useCallback(async (input: RemoteConnectionInput) => {
    clearPendingConnectionError();
    try {
      const connection = await bootstrapRemoteConnection(input);
      await mobileRuntime.runPromise(connectSavedEnvironment(connection));
      clearConnectionPairingUrl();
    } catch (error) {
      setPendingConnectionError(
        error instanceof Error ? error.message : "Failed to connect to the environment.",
      );
      throw error;
    }
  }, []);

  const onConnectPress = useCallback(
    (pairingUrl?: string) => connectWithInput({ pairingUrl: pairingUrl ?? connectionPairingUrl }),
    [connectWithInput, connectionPairingUrl],
  );
  const onPasswordConnectPress = useCallback(
    (host: string, password: string) => connectWithInput({ host, password }),
    [connectWithInput],
  );

  const onUpdateEnvironment = useCallback(
    async (
      environmentId: EnvironmentId,
      updates: { readonly label: string; readonly displayUrl: string },
    ) => {
      const connection = getSavedConnectionsById()[environmentId];
      if (!connection || isRelayManagedConnection(connection)) {
        return;
      }

      const updated: SavedRemoteConnection = {
        ...connection,
        environmentLabel: updates.label.trim() || connection.environmentLabel,
        displayUrl: updates.displayUrl.trim() || connection.displayUrl,
      };

      await saveConnection(updated);
      upsertSavedConnection(updated);
    },
    [],
  );

  const onReconnectEnvironment = useCallback((environmentId: EnvironmentId) => {
    const connection = getSavedConnectionsById()[environmentId];
    if (!connection) {
      return;
    }
    void mobileRuntime
      .runPromise(
        connectSavedEnvironment(connection, {
          persist: false,
          suppressBootstrapError: true,
        }),
      )
      .catch(() => undefined);
  }, []);

  const onRemoveEnvironmentPress = useCallback((environmentId: EnvironmentId) => {
    const connection = getSavedConnectionsById()[environmentId];
    if (!connection) {
      return;
    }

    Alert.alert(
      "Remove environment?",
      `Disconnect and forget ${connection.environmentLabel} on this device.`,
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Remove",
          style: "destructive",
          onPress: () => {
            pendingThreadCreations.removeEnvironment(environmentId);
            void mobileRuntime
              .runPromise(disconnectEnvironment(environmentId, { removeSaved: true }))
              .catch(() =>
                Alert.alert(
                  "Could not remove environment",
                  "Reconnect to revoke this device, then try again.",
                ),
              );
          },
        },
      ],
    );
  }, []);

  return {
    connectionPairingUrl,
    connectionState,
    connectionError,
    pairingConnectionError: pendingConnectionError,
    connectedEnvironments,
    connectedEnvironmentCount: connectedEnvironments.length,
    onChangeConnectionPairingUrl: setConnectionPairingUrl,
    onConnectPress,
    onPasswordConnectPress,
    onReconnectEnvironment,
    onUpdateEnvironment,
    onRemoveEnvironmentPress,
  };
}
