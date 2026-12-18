import type {
  EnvironmentId,
  OrchestrationShellSnapshot,
  OrchestrationShellStreamEvent,
  ServerConfig,
  ServerLifecycleWelcomePayload,
  TerminalEvent,
} from "@t3tools/contracts";

import type { KnownEnvironment } from "./knownEnvironment.ts";
import type { WsRpcClient } from "./wsRpcClient.ts";

export interface EnvironmentConnection {
  readonly kind: "primary" | "saved";
  readonly environmentId: EnvironmentId;
  readonly knownEnvironment: KnownEnvironment;
  readonly client: WsRpcClient;
  readonly ensureBootstrapped: () => Promise<void>;
  readonly reconnect: () => Promise<void>;
  readonly dispose: () => Promise<void>;
}

interface OrchestrationHandlers {
  readonly applyShellEvent: (
    event: OrchestrationShellStreamEvent,
    environmentId: EnvironmentId,
  ) => void;
  readonly syncShellSnapshot: (
    snapshot: OrchestrationShellSnapshot,
    environmentId: EnvironmentId,
  ) => void;
  readonly applyTerminalEvent?: (event: TerminalEvent, environmentId: EnvironmentId) => void;
}

export interface EnvironmentConnectionInput extends OrchestrationHandlers {
  readonly kind: "primary" | "saved";
  readonly knownEnvironment: KnownEnvironment;
  readonly client: WsRpcClient;
  readonly refreshMetadata?: () => Promise<void>;
  readonly onConfigSnapshot?: (config: ServerConfig) => void;
  readonly onWelcome?: (payload: ServerLifecycleWelcomePayload) => void;
  readonly readShellSnapshot?: (environmentId: EnvironmentId) => OrchestrationShellSnapshot | null;
  readonly onShellResubscribe?: (environmentId: EnvironmentId) => void;
}

export interface EnvironmentConnectionAttempt {
  readonly environmentId: EnvironmentId;
  readonly isCurrent: () => boolean;
}

export class EnvironmentConnectionAttemptCancelledError extends Error {
  constructor(environmentId: EnvironmentId) {
    super(`Environment connection attempt ${environmentId} was cancelled.`);
    this.name = "EnvironmentConnectionAttemptCancelledError";
  }
}

export function createEnvironmentConnectionAttemptRegistry() {
  const attempts = new Map<EnvironmentId, symbol>();

  return {
    begin: (environmentId: EnvironmentId): EnvironmentConnectionAttempt => {
      const id = Symbol(environmentId);
      attempts.set(environmentId, id);
      return {
        environmentId,
        isCurrent: () => attempts.get(environmentId) === id,
      };
    },
    cancel: (environmentId: EnvironmentId): void => {
      attempts.delete(environmentId);
    },
    clear: (): void => {
      attempts.clear();
    },
  };
}

export class EnvironmentConnectionDisposedError extends Error {
  constructor(environmentId: EnvironmentId) {
    super(`Environment connection ${environmentId} was disposed before it finished bootstrapping.`);
    this.name = "EnvironmentConnectionDisposedError";
  }
}

function createBootstrapGate() {
  let resolve: (() => void) | null = null;
  let reject: ((error: unknown) => void) | null = null;
  const makePromise = () => {
    const nextPromise = new Promise<void>((nextResolve, nextReject) => {
      resolve = nextResolve;
      reject = nextReject;
    });
    void nextPromise.catch(() => undefined);
    return nextPromise;
  };
  let promise = makePromise();

  return {
    wait: () => promise,
    resolve: () => {
      resolve?.();
      resolve = null;
      reject = null;
    },
    reject: (error: unknown) => {
      reject?.(error);
      resolve = null;
      reject = null;
    },
    reset: () => {
      promise = makePromise();
    },
  };
}

export function createEnvironmentConnection(
  input: EnvironmentConnectionInput,
): EnvironmentConnection {
  const environmentId = input.knownEnvironment.environmentId;

  if (!environmentId) {
    throw new Error(
      `Known environment ${input.knownEnvironment.label} is missing its environmentId.`,
    );
  }

  let disposed = false;
  const bootstrapGate = createBootstrapGate();
  const shouldObserveLifecycle = input.kind === "saved" || input.onWelcome !== undefined;
  const shouldObserveConfig = input.kind === "saved" || input.onConfigSnapshot !== undefined;

  const observeEnvironmentIdentity = (nextEnvironmentId: EnvironmentId, source: string) => {
    if (environmentId !== nextEnvironmentId) {
      throw new Error(
        `Environment connection ${environmentId} changed identity to ${nextEnvironmentId} via ${source}.`,
      );
    }
  };

  const unsubLifecycle = shouldObserveLifecycle
    ? input.client.server.subscribeLifecycle((event) => {
        if (disposed || event.type !== "welcome") {
          return;
        }

        observeEnvironmentIdentity(
          event.payload.environment.environmentId,
          "server lifecycle welcome",
        );
        input.onWelcome?.(event.payload);
      })
    : () => undefined;

  // The server sends its config once, while provider checks may still be
  // running, then streams the provider results and settings changes as
  // separate events. Folding those into the last snapshot is what keeps a
  // phone's model list and default model current; dropping them left the
  // picker on the placeholder list until something re-fetched the config.
  let latestConfig: ServerConfig | null = null;
  const unsubConfig = shouldObserveConfig
    ? input.client.server.subscribeConfig((event) => {
        if (disposed) {
          return;
        }

        switch (event.type) {
          case "snapshot":
            observeEnvironmentIdentity(
              event.config.environment.environmentId,
              "server config snapshot",
            );
            latestConfig = event.config;
            break;
          case "providerStatuses":
            if (!latestConfig) return;
            latestConfig = { ...latestConfig, providers: event.payload.providers };
            break;
          case "settingsUpdated":
            if (!latestConfig) return;
            latestConfig = { ...latestConfig, settings: event.payload.settings };
            break;
          case "keybindingsUpdated":
            if (!latestConfig) return;
            latestConfig = {
              ...latestConfig,
              keybindings: event.payload.keybindings,
              issues: event.payload.issues,
            };
            break;
        }
        input.onConfigSnapshot?.(latestConfig);
      })
    : () => undefined;

  // Keep the cursor scoped to this in-memory subscription. Consumers that
  // invalidate their persisted snapshot on reconnect need a fresh full copy.
  let cursor: { resumeEpoch: string; afterSequence: number } | undefined;
  const unsubShell = input.client.orchestration.subscribeShell(
    (item) => {
      if (disposed) {
        return;
      }

      if (item.kind === "snapshot") {
        cursor = undefined;
        input.syncShellSnapshot(item.snapshot, environmentId);
        if (item.resumeEpoch && (!input.onShellResubscribe || input.readShellSnapshot))
          cursor = { resumeEpoch: item.resumeEpoch, afterSequence: item.snapshot.snapshotSequence };
        bootstrapGate.resolve();
        return;
      }

      const previous = cursor;
      cursor = undefined;
      if (item.kind === "resumed") {
        for (const event of item.events) input.applyShellEvent(event, environmentId);
        const current = input.readShellSnapshot?.(environmentId);
        if (current) input.syncShellSnapshot(current, environmentId);
        if (previous) cursor = { ...previous, afterSequence: item.snapshotSequence };
        bootstrapGate.resolve();
        return;
      }
      input.applyShellEvent(item, environmentId);
      if (previous) cursor = { ...previous, afterSequence: item.sequence };
    },
    {
      shellCursor: () =>
        cursor &&
        (!input.readShellSnapshot ||
          input.readShellSnapshot(environmentId)?.snapshotSequence === cursor.afterSequence)
          ? cursor
          : {},
      onResubscribe: () => {
        if (disposed) {
          return;
        }

        bootstrapGate.reset();
        input.onShellResubscribe?.(environmentId);
      },
    },
  );

  const unsubTerminalEvent = input.applyTerminalEvent
    ? input.client.terminal.onEvent((event) => {
        if (!disposed) {
          input.applyTerminalEvent?.(event, environmentId);
        }
      })
    : () => undefined;

  const cleanup = () => {
    if (disposed) {
      return;
    }

    disposed = true;
    bootstrapGate.reject(new EnvironmentConnectionDisposedError(environmentId));
    unsubShell();
    unsubTerminalEvent();
    unsubLifecycle();
    unsubConfig();
  };

  return {
    kind: input.kind,
    environmentId,
    knownEnvironment: input.knownEnvironment,
    client: input.client,
    ensureBootstrapped: () =>
      disposed
        ? Promise.reject(new EnvironmentConnectionDisposedError(environmentId))
        : bootstrapGate.wait(),
    reconnect: async () => {
      if (disposed) {
        throw new EnvironmentConnectionDisposedError(environmentId);
      }

      bootstrapGate.reset();
      try {
        await input.client.reconnect();
        await input.refreshMetadata?.();
        await bootstrapGate.wait();
      } catch (error) {
        bootstrapGate.reject(error);
        throw error;
      }
    },
    dispose: async () => {
      cleanup();
      await input.client.dispose();
    },
  };
}
