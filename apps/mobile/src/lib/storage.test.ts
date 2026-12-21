import {
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  MessageId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  type OrchestrationThread,
  type ServerConfig,
} from "@t3tools/contracts";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const mocks = vi.hoisted(() => {
  const values = new Map<string, string>();
  const files = new Map<string, string>();
  return {
    files,
    writeFile: vi.fn(async (uri: string, contents: string) => {
      files.set(uri, contents);
    }),
    clear: () => values.clear(),
    getItemAsync: vi.fn((key: string) => Promise.resolve(values.get(key) ?? null)),
    setItemAsync: vi.fn((key: string, value: string) => {
      values.set(key, value);
      return Promise.resolve();
    }),
  };
});

vi.mock("expo-secure-store", () => ({
  getItemAsync: mocks.getItemAsync,
  setItemAsync: mocks.setItemAsync,
}));

vi.mock("react-native", () => ({
  Platform: {
    OS: "ios",
  },
}));

vi.mock("./runtime", () => ({
  mobileRuntime: {
    runPromise: vi.fn(),
  },
}));

vi.mock("expo-file-system", () => {
  const pathOf = (...parts: ReadonlyArray<unknown>) =>
    parts
      .map((part) =>
        typeof part === "string" ? part : ((part as { uri?: string }).uri ?? String(part)),
      )
      .join("/");
  class Directory {
    readonly uri: string;
    constructor(...parts: ReadonlyArray<unknown>) {
      this.uri = pathOf(...parts);
    }
    create() {}
    toString() {
      return this.uri;
    }
  }
  class File {
    readonly uri: string;
    constructor(...parts: ReadonlyArray<unknown>) {
      this.uri = pathOf(...parts);
    }
    get exists() {
      return mocks.files.has(this.uri);
    }
    create() {}
    delete() {
      mocks.files.delete(this.uri);
    }
    write(content: string) {
      // Shell snapshots are large; writing them synchronously blocks navigation.
      if (this.uri.includes("shell-snapshots")) {
        throw new Error("Synchronous cache writes block navigation");
      }
      mocks.files.set(this.uri, content);
    }
    text() {
      return Promise.resolve(mocks.files.get(this.uri) ?? "");
    }
  }
  return { Directory, File, Paths: { document: "file:///documents" } };
});
vi.mock("expo-file-system/legacy", () => ({ writeAsStringAsync: mocks.writeFile }));

import {
  clearCachedShellSnapshot,
  loadCachedShellSnapshot,
  saveCachedShellSnapshot,
} from "./storage";
import {
  clearCachedThreadDetail,
  clearCachedThreadDetailsForEnvironment,
  loadCachedServerConfig,
  loadCachedThreadDetail,
  loadSavedConnections,
  saveCachedServerConfig,
  saveCachedThreadDetail,
  saveConnection,
  clearSavedConnection,
  updateDeviceCredential,
} from "./storage";
import { toStableSavedRemoteConnection } from "./connection";

const managedConnection = {
  environmentId: EnvironmentId.make("environment-1"),
  environmentLabel: "Desktop",
  pairingUrl: "https://desktop.example/",
  displayUrl: "https://desktop.example/",
  httpBaseUrl: "https://desktop.example/",
  wsBaseUrl: "wss://desktop.example/",
  bearerToken: null,
  authenticationMethod: "dpop",
  dpopAccessToken: "short-lived-token",
  relayManaged: true,
} as const;

describe("mobile connection storage", () => {
  beforeEach(() => {
    mocks.clear();
    vi.clearAllMocks();
  });

  it("does not lose concurrent credential updates for different environments", async () => {
    const first = {
      ...managedConnection,
      environmentId: EnvironmentId.make("device-one"),
      authenticationMethod: "bearer" as const,
      bearerToken: "short-access-one",
      deviceRefreshToken: "refresh-one",
    };
    const second = {
      ...first,
      environmentId: EnvironmentId.make("device-two"),
      deviceRefreshToken: "refresh-two",
    };
    await Promise.all([saveConnection(first), saveConnection(second)]);
    const saved = await loadSavedConnections();
    expect(saved.map((entry) => entry.deviceRefreshToken)).toEqual(["refresh-one", "refresh-two"]);
  });

  it("cannot overwrite removal or a new pairing with a late refresh response", async () => {
    const first = {
      ...managedConnection,
      authenticationMethod: "bearer" as const,
      bearerToken: "short-access",
      deviceRefreshToken: "old-refresh",
    };
    await saveConnection(first);
    await saveConnection({ ...first, deviceRefreshToken: "new-pairing" });
    await expect(
      updateDeviceCredential(first.environmentId, "old-refresh", {
        bearerToken: "late-access",
        deviceRefreshToken: "late-refresh",
      }),
    ).rejects.toThrow("replaced");
    expect((await loadSavedConnections())[0]?.deviceRefreshToken).toBe("new-pairing");
    await clearSavedConnection(first.environmentId);
    await expect(
      updateDeviceCredential(first.environmentId, "new-pairing", {
        bearerToken: "late-access",
        deviceRefreshToken: "late-refresh",
      }),
    ).rejects.toThrow("removed");
    expect(await loadSavedConnections()).toEqual([]);
  });

  it("persists relay-managed connections without their ephemeral access token", async () => {
    await saveConnection(managedConnection);

    const savedValue = mocks.setItemAsync.mock.calls[0]?.[1];
    expect(savedValue).toBeDefined();
    expect(JSON.parse(savedValue ?? "")).toEqual({
      connections: [toStableSavedRemoteConnection(managedConnection)],
    });
  });

  it("loads relay-managed connection metadata without a cached access token", async () => {
    await saveConnection(managedConnection);

    await expect(loadSavedConnections()).resolves.toEqual([
      toStableSavedRemoteConnection(managedConnection),
    ]);
  });
});

describe("cached server config", () => {
  it("reads back what it saved, including the orchestrator project", async () => {
    mocks.files.clear();
    const environmentId = EnvironmentId.make("environment-1");
    const orchestratorProjectId = ProjectId.make("orchestrator-project");
    const config: ServerConfig = {
      environment: {
        environmentId,
        label: "Desktop",
        platform: { os: "windows", arch: "x64" },
        serverVersion: "0.0.0-test",
        capabilities: { repositoryIdentity: true },
      },
      auth: {
        policy: "loopback-browser",
        bootstrapMethods: ["one-time-token"],
        sessionMethods: ["browser-session-cookie", "bearer-access-token"],
        sessionCookieName: "t3_session",
      },
      cwd: "/workspace",
      orchestratorWorkspaceRoot: "/state/orchestrator",
      keybindingsConfigPath: "/workspace/keybindings.json",
      keybindings: [],
      issues: [],
      providers: [],
      availableEditors: [],
      observability: {
        logsDirectoryPath: "/workspace/logs",
        localTracingEnabled: false,
        otlpTracesEnabled: false,
        otlpMetricsEnabled: false,
      },
      // The defaults hold a Duration, which plain JSON cannot carry.
      settings: { ...DEFAULT_SERVER_SETTINGS, orchestratorProjectId },
    };

    await saveCachedServerConfig(environmentId, config);
    const loaded = await loadCachedServerConfig(environmentId);

    expect(loaded?.settings.orchestratorProjectId).toBe(orchestratorProjectId);
  });
});

describe("nonblocking shell cache persistence", () => {
  it("serializes snapshots and cleanup so an in-flight save cannot resurrect a removed cache", async () => {
    const env = EnvironmentId.make("cache-test");
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    mocks.writeFile.mockImplementationOnce(async (uri, contents) => {
      await gate;
      mocks.files.set(uri, contents);
    });
    const initial = {
      snapshotSequence: 1,
      updatedAt: "2026-10-03T00:00:00Z",
      projects: [],
      threads: [],
    };
    const first = saveCachedShellSnapshot(env, initial);
    const second = saveCachedShellSnapshot(env, { ...initial, snapshotSequence: 2 });
    await vi.waitFor(() => expect(mocks.writeFile).toHaveBeenCalledTimes(1));
    release();
    await Promise.all([first, second]);
    expect((await loadCachedShellSnapshot(env))?.snapshot.snapshotSequence).toBe(2);
    const third = saveCachedShellSnapshot(env, { ...initial, snapshotSequence: 3 });
    const clear = clearCachedShellSnapshot(env);
    await Promise.all([third, clear]);
    expect(await loadCachedShellSnapshot(env)).toBeNull();
  });
});

describe("cached thread detail", () => {
  const environmentId = EnvironmentId.make("environment-1");
  const makeThread = (id: string, streaming = false): OrchestrationThread => ({
    id: ThreadId.make(id),
    projectId: ProjectId.make("project-1"),
    title: `Thread ${id}`,
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    latestTurn: null,
    createdAt: "2026-04-01T00:00:00.000Z",
    updatedAt: "2026-04-01T00:00:00.000Z",
    archivedAt: null,
    pinnedAt: null,
    doneAt: null,
    attention: null,
    goal: null,
    tags: [],
    deletedAt: null,
    messages: [
      {
        id: MessageId.make(`msg-${id}`),
        role: "assistant",
        text: "Hello cached world",
        turnId: null,
        replyToMessageId: null,
        streaming,
        createdAt: "2026-04-01T00:00:01.000Z",
        updatedAt: "2026-04-01T00:00:01.000Z",
      },
    ],
    proposedPlans: [],
    activities: [],
    checkpoints: [],
    session: null,
    handoffThreadId: null,
    sourceThreadId: null,
    sideChat: false,
  });

  it("reads back a saved thread and clears stale streaming flags", async () => {
    mocks.files.clear();
    const thread = makeThread("thread-1", true);

    await saveCachedThreadDetail(environmentId, thread);
    const loaded = await loadCachedThreadDetail(environmentId, thread.id);

    expect(loaded?.id).toBe(thread.id);
    expect(loaded?.messages[0]?.text).toBe("Hello cached world");
    expect(loaded?.messages[0]?.streaming).toBe(false);
  });

  it("clears individual threads and environment caches", async () => {
    mocks.files.clear();
    const otherEnvironmentId = EnvironmentId.make("environment-2");
    const t1 = makeThread("thread-1");
    const t2 = makeThread("thread-2");
    const t3 = makeThread("thread-3");

    await saveCachedThreadDetail(environmentId, t1);
    await saveCachedThreadDetail(environmentId, t2);
    await saveCachedThreadDetail(otherEnvironmentId, t3);

    await clearCachedThreadDetail(environmentId, t1.id);
    expect(await loadCachedThreadDetail(environmentId, t1.id)).toBeNull();
    expect(await loadCachedThreadDetail(environmentId, t2.id)).not.toBeNull();

    await clearCachedThreadDetailsForEnvironment(environmentId);
    expect(await loadCachedThreadDetail(environmentId, t2.id)).toBeNull();
    expect(await loadCachedThreadDetail(otherEnvironmentId, t3.id)).not.toBeNull();
  });
});
