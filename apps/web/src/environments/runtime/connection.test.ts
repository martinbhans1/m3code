import { EnvironmentId } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";

import { createEnvironmentConnection } from "./connection";
import type { WsRpcClient } from "@t3tools/client-runtime";

function createTestClient(config?: { readonly emitInitialSnapshot?: boolean }) {
  const lifecycleListeners = new Set<(event: any) => void>();
  const configListeners = new Set<(event: any) => void>();
  const shellListeners = new Set<(event: any) => void>();
  let shellCursor: (() => unknown) | undefined;
  let shellResubscribe: (() => void) | undefined;

  const client = {
    dispose: vi.fn(async () => undefined),
    reconnect: vi.fn(async () => {
      shellResubscribe?.();
    }),
    server: {
      getConfig: vi.fn(async () => ({
        environment: {
          environmentId: EnvironmentId.make("env-1"),
        },
      })),
      subscribeConfig: vi.fn((listener: (event: any) => void) => {
        configListeners.add(listener);
        return () => configListeners.delete(listener);
      }),
      subscribeLifecycle: vi.fn((listener: (event: any) => void) => {
        lifecycleListeners.add(listener);
        return () => lifecycleListeners.delete(listener);
      }),
      subscribeAuthAccess: () => () => undefined,
      refreshProviders: vi.fn(async () => undefined),
      upsertKeybinding: vi.fn(async () => undefined),
      getSettings: vi.fn(async () => undefined),
      updateSettings: vi.fn(async () => undefined),
    },
    orchestration: {
      dispatchCommand: vi.fn(async () => undefined),
      getTurnDiff: vi.fn(async () => undefined),
      getFullThreadDiff: vi.fn(async () => undefined),
      subscribeShell: vi.fn(
        (
          listener: (event: any) => void,
          options?: { onResubscribe?: () => void; shellCursor?: () => unknown },
        ) => {
          shellListeners.add(listener);
          shellCursor = options?.shellCursor;
          shellResubscribe = options?.onResubscribe;
          if (config?.emitInitialSnapshot !== false) {
            queueMicrotask(() => {
              listener({
                kind: "snapshot",
                resumeEpoch: "server-a",
                snapshot: {
                  snapshotSequence: 1,
                  projects: [],
                  threads: [],
                  updatedAt: "2026-04-12T00:00:00.000Z",
                },
              });
            });
          }
          return () => {
            shellListeners.delete(listener);
            if (shellResubscribe === options?.onResubscribe) {
              shellResubscribe = undefined;
            }
          };
        },
      ),
      subscribeThread: vi.fn(() => () => undefined),
    },
    terminal: {
      open: vi.fn(async () => undefined),
      attach: vi.fn(() => () => undefined),
      write: vi.fn(async () => undefined),
      resize: vi.fn(async () => undefined),
      clear: vi.fn(async () => undefined),
      restart: vi.fn(async () => undefined),
      close: vi.fn(async () => undefined),
      onEvent: vi.fn(() => () => undefined),
      onMetadata: vi.fn(() => () => undefined),
    },
    projects: {
      searchEntries: vi.fn(async () => []),
      writeFile: vi.fn(async () => undefined),
    },
    shell: {
      openInEditor: vi.fn(async () => undefined),
    },
    git: {
      runStackedAction: vi.fn(async () => ({}) as any),
      resolvePullRequest: vi.fn(async () => undefined),
      preparePullRequestThread: vi.fn(async () => undefined),
    },
    review: {
      getDiffPreview: vi.fn(async () => undefined),
    },
  } as unknown as WsRpcClient;

  return {
    client,
    emitWelcome: (environmentId: EnvironmentId) => {
      for (const listener of lifecycleListeners) {
        listener({
          type: "welcome",
          payload: {
            environment: {
              environmentId,
            },
          },
        });
      }
    },
    emitConfigSnapshot: (environmentId: EnvironmentId) => {
      for (const listener of configListeners) {
        listener({
          type: "snapshot",
          config: {
            environment: {
              environmentId,
            },
          },
        });
      }
    },
    emitConfigEvent: (event: unknown) => {
      for (const listener of configListeners) {
        listener(event);
      }
    },
    cursor: () => shellCursor?.(),
    emitItem: (item: unknown) => {
      for (const listener of shellListeners) listener(item);
    },
    emitShellSnapshot: (snapshotSequence: number) => {
      for (const listener of shellListeners) {
        listener({
          kind: "snapshot",
          snapshot: {
            snapshotSequence,
            projects: [],
            threads: [],
            updatedAt: "2026-04-12T00:00:00.000Z",
          },
        });
      }
    },
  };
}

describe("createEnvironmentConnection", () => {
  it("bootstraps from the shell subscription snapshot", async () => {
    const environmentId = EnvironmentId.make("env-1");
    const { client } = createTestClient();
    const syncShellSnapshot = vi.fn();

    const connection = createEnvironmentConnection({
      kind: "saved",
      knownEnvironment: {
        id: "env-1",
        label: "Remote env",
        source: "manual",
        target: {
          httpBaseUrl: "http://example.test",
          wsBaseUrl: "ws://example.test",
        },
        environmentId,
      },
      client,
      applyShellEvent: vi.fn(),
      syncShellSnapshot,
    });

    await connection.ensureBootstrapped();

    expect(syncShellSnapshot).toHaveBeenCalledWith(
      expect.objectContaining({ snapshotSequence: 1 }),
      environmentId,
    );

    await connection.dispose();
  });

  it("rejects welcome/config identity drift", async () => {
    const environmentId = EnvironmentId.make("env-1");
    const { client, emitWelcome } = createTestClient();

    const connection = createEnvironmentConnection({
      kind: "saved",
      knownEnvironment: {
        id: "env-1",
        label: "Remote env",
        source: "manual",
        target: {
          httpBaseUrl: "http://example.test",
          wsBaseUrl: "ws://example.test",
        },
        environmentId,
      },
      client,
      applyShellEvent: vi.fn(),
      syncShellSnapshot: vi.fn(),
    });

    expect(() => emitWelcome(EnvironmentId.make("env-2"))).toThrow(
      "Environment connection env-1 changed identity to env-2 via server lifecycle welcome.",
    );

    await connection.dispose();
  });

  // The phone's model picker stayed on the placeholder list from the first
  // snapshot because provider results and settings changes arrive afterwards.
  it("folds provider and settings updates into the latest config", async () => {
    const environmentId = EnvironmentId.make("env-1");
    const { client, emitConfigEvent } = createTestClient();
    const onConfigSnapshot = vi.fn();

    const connection = createEnvironmentConnection({
      kind: "saved",
      knownEnvironment: {
        id: "env-1",
        label: "Remote env",
        source: "manual",
        target: {
          httpBaseUrl: "http://example.test",
          wsBaseUrl: "ws://example.test",
        },
        environmentId,
      },
      client,
      applyShellEvent: vi.fn(),
      syncShellSnapshot: vi.fn(),
      onConfigSnapshot,
    });

    // Nothing to fold into yet.
    emitConfigEvent({ type: "providerStatuses", payload: { providers: [{ instanceId: "x" }] } });
    expect(onConfigSnapshot).not.toHaveBeenCalled();

    emitConfigEvent({
      type: "snapshot",
      config: { environment: { environmentId }, providers: [], settings: { a: 1 } },
    });
    emitConfigEvent({
      type: "providerStatuses",
      payload: { providers: [{ instanceId: "codex" }] },
    });
    emitConfigEvent({ type: "settingsUpdated", payload: { settings: { a: 2 } } });

    expect(onConfigSnapshot).toHaveBeenCalledTimes(3);
    expect(onConfigSnapshot).toHaveBeenLastCalledWith({
      environment: { environmentId },
      providers: [{ instanceId: "codex" }],
      settings: { a: 2 },
    });

    await connection.dispose();
  });

  it("refreshes the mobile disk cache on empty resume and requires matching cached state", async () => {
    const environmentId = EnvironmentId.make("env-1");
    const { client, cursor, emitItem } = createTestClient();
    const applyShellEvent = vi.fn();
    const syncShellSnapshot = vi.fn();

    let available = true;
    const connection = createEnvironmentConnection({
      kind: "saved",
      knownEnvironment: {
        id: "env-1",
        label: "Remote env",
        source: "manual",
        target: {
          httpBaseUrl: "http://example.test",
          wsBaseUrl: "ws://example.test",
        },
        environmentId,
      },
      client,
      onShellResubscribe: vi.fn(),
      readShellSnapshot: () => (available ? syncShellSnapshot.mock.calls[0]?.[0] : null),
      applyShellEvent,
      syncShellSnapshot,
    });

    await connection.ensureBootstrapped();

    const pending = connection.reconnect();
    await Promise.resolve();
    expect(cursor()).toEqual({ resumeEpoch: "server-a", afterSequence: 1 });
    emitItem({ kind: "resumed", snapshotSequence: 1, events: [] });
    await pending;
    expect(syncShellSnapshot).toHaveBeenCalledTimes(2);
    available = false;
    expect(cursor()).toEqual({});
    await connection.dispose();
  });

  it("resumes from the last applied event and finishes even an empty reconnect", async () => {
    const environmentId = EnvironmentId.make("env-1");
    const { client, cursor, emitItem } = createTestClient();
    const applyShellEvent = vi.fn();
    const syncShellSnapshot = vi.fn();

    const connection = createEnvironmentConnection({
      kind: "saved",
      knownEnvironment: {
        id: "env-1",
        label: "Remote env",
        source: "manual",
        target: {
          httpBaseUrl: "http://example.test",
          wsBaseUrl: "ws://example.test",
        },
        environmentId,
      },
      client,
      applyShellEvent,
      syncShellSnapshot,
    });

    await connection.ensureBootstrapped();

    expect(cursor()).toEqual({ resumeEpoch: "server-a", afterSequence: 1 });
    const first = connection.reconnect();
    await Promise.resolve();
    const event = { kind: "thread-removed", threadId: "t-1", sequence: 4 };
    emitItem({ kind: "resumed", snapshotSequence: 4, events: [event] });
    await first;
    expect(applyShellEvent).toHaveBeenCalledWith(event, environmentId);
    expect(cursor()).toEqual({ resumeEpoch: "server-a", afterSequence: 4 });
    emitItem({ ...event, sequence: 5 });
    const second = connection.reconnect();
    await Promise.resolve();
    expect(cursor()).toEqual({ resumeEpoch: "server-a", afterSequence: 5 });
    emitItem({ kind: "resumed", snapshotSequence: 5, events: [] });
    await second;
    expect(syncShellSnapshot).toHaveBeenCalledOnce();
    await connection.dispose();
  });

  it("waits for a fresh shell snapshot after reconnect", async () => {
    const environmentId = EnvironmentId.make("env-1");
    const { client, emitShellSnapshot } = createTestClient();
    const syncShellSnapshot = vi.fn();

    const connection = createEnvironmentConnection({
      kind: "saved",
      knownEnvironment: {
        id: "env-1",
        label: "Remote env",
        source: "manual",
        target: {
          httpBaseUrl: "http://example.test",
          wsBaseUrl: "ws://example.test",
        },
        environmentId,
      },
      client,
      applyShellEvent: vi.fn(),
      syncShellSnapshot,
    });

    await connection.ensureBootstrapped();

    const reconnectPromise = connection.reconnect();
    await Promise.resolve();
    expect(syncShellSnapshot).toHaveBeenCalledTimes(1);

    emitShellSnapshot(2);
    await reconnectPromise;

    expect(client.reconnect).toHaveBeenCalledTimes(1);
    expect(syncShellSnapshot).toHaveBeenCalledTimes(2);
    expect(syncShellSnapshot).toHaveBeenLastCalledWith(
      expect.objectContaining({ snapshotSequence: 2 }),
      environmentId,
    );

    await connection.dispose();
  });

  it("skips primary lifecycle/config subscriptions when no handlers are registered", async () => {
    const environmentId = EnvironmentId.make("env-1");
    const { client } = createTestClient();

    const connection = createEnvironmentConnection({
      kind: "primary",
      knownEnvironment: {
        id: "env-1",
        label: "Local env",
        source: "manual",
        target: {
          httpBaseUrl: "http://example.test",
          wsBaseUrl: "ws://example.test",
        },
        environmentId,
      },
      client,
      applyShellEvent: vi.fn(),
      syncShellSnapshot: vi.fn(),
      applyTerminalEvent: vi.fn(),
    });

    expect(client.server.subscribeLifecycle).not.toHaveBeenCalled();
    expect(client.server.subscribeConfig).not.toHaveBeenCalled();
    expect(client.orchestration.subscribeShell).toHaveBeenCalledOnce();

    await connection.dispose();
  });

  it("rejects bootstrap waits when a pending connection is disposed", async () => {
    const environmentId = EnvironmentId.make("env-1");
    const { client } = createTestClient({ emitInitialSnapshot: false });
    const connection = createEnvironmentConnection({
      kind: "saved",
      knownEnvironment: {
        id: "env-1",
        label: "Remote env",
        source: "manual",
        target: {
          httpBaseUrl: "http://example.test",
          wsBaseUrl: "ws://example.test",
        },
        environmentId,
      },
      client,
      applyShellEvent: vi.fn(),
      syncShellSnapshot: vi.fn(),
    });
    const pendingBootstrap = connection.ensureBootstrapped();

    await connection.dispose();

    await expect(pendingBootstrap).rejects.toThrow("was disposed before it finished bootstrapping");
  });
});
