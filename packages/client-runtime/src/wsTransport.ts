import * as Cause from "effect/Cause";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as ManagedRuntime from "effect/ManagedRuntime";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import { RpcClient } from "effect/unstable/rpc";

import {
  isDeadSocketLoopError,
  isInterruptError,
  isTransportConnectionErrorMessage,
  TransportInterruptedError,
} from "./transportError.ts";
import {
  createWsRpcProtocolLayer,
  makeWsRpcProtocolClient,
  type WsProtocolLifecycleHandlers,
  type WsRpcProtocolClient,
  type WsRpcProtocolSocketUrlProvider,
} from "./wsRpcProtocol.ts";

export interface WsTransportOptions {
  /**
   * Merged into the transport `ManagedRuntime` alongside the RPC protocol layer
   * (for example a `Tracer` layer for OTLP).
   */
  readonly tracingLayer?: Layer.Layer<never, never, never>;
  /**
   * Override protocol construction (defaults to {@link createWsRpcProtocolLayer}).
   * The web app supplies its instrumented layer factory.
   */
  readonly createProtocolLayer?: (
    url: WsRpcProtocolSocketUrlProvider,
    lifecycleHandlers?: WsProtocolLifecycleHandlers,
  ) => Layer.Layer<RpcClient.Protocol, never, never>;
  readonly logWarning?: (message: string, metadata: { readonly error: string }) => void;
  /**
   * Invoked at the start of {@link WsTransport.reconnect} before the session is replaced.
   */
  readonly onBeforeReconnect?: () => void;
}

interface SubscribeOptions {
  readonly onError?: (message: string) => void;
  readonly retryDelay?: Duration.Input;
  readonly onResubscribe?: () => void;
  readonly tag?: string;
}

const DEFAULT_SUBSCRIPTION_RETRY_DELAY = Duration.millis(250);
const NOOP: () => void = () => undefined;

interface TransportSession {
  readonly clientPromise: Promise<WsRpcProtocolClient>;
  readonly clientScope: Scope.Closeable;
  readonly runtime: ManagedRuntime.ManagedRuntime<RpcClient.Protocol, never>;
}

function formatErrorMessage(error: unknown): string {
  if (error instanceof Error && error.message.trim().length > 0) {
    return error.message;
  }

  return String(error);
}

function isSessionInterruptCause(cause: Cause.Cause<unknown>): boolean {
  return Cause.hasInterruptsOnly(cause) || isInterruptError(Cause.squash(cause));
}

function rejectSessionCause(cause: Cause.Cause<unknown>): unknown {
  return isSessionInterruptCause(cause) ? new TransportInterruptedError() : Cause.squash(cause);
}

export class WsTransport {
  private readonly url: WsRpcProtocolSocketUrlProvider;
  private readonly lifecycleHandlers: WsProtocolLifecycleHandlers | undefined;
  private readonly options: WsTransportOptions | undefined;
  private disposed = false;
  private hasReportedTransportDisconnect = false;
  private intentionalCloseDepth = 0;
  private nextSessionId = 0;
  private activeSessionId = 0;
  private lastHeartbeatPongAt: number | null = null;
  private readonly streamRequestStartListeners = new Set<
    (info: { readonly tag: string }) => void
  >();
  private reconnectChain: Promise<void> = Promise.resolve();
  private readonly deadSessionRebuilds = new WeakMap<TransportSession, Promise<void>>();
  private session: TransportSession;

  constructor(
    url: WsRpcProtocolSocketUrlProvider,
    lifecycleHandlers?: WsProtocolLifecycleHandlers,
    options?: WsTransportOptions,
  ) {
    this.url = url;
    this.lifecycleHandlers = lifecycleHandlers;
    this.options = options;
    this.session = this.createSession();
  }

  async request<TSuccess>(
    execute: (client: WsRpcProtocolClient) => Effect.Effect<TSuccess, Error, never>,
  ): Promise<TSuccess> {
    return await this.runWithReconnectRetry((session) =>
      this.runEffectOnSession(
        session,
        this.sessionClientEffect(session).pipe(
          Effect.flatMap((client) => Effect.suspend(() => execute(client))),
        ),
      ),
    );
  }

  async requestStream<TValue>(
    connect: (client: WsRpcProtocolClient) => Stream.Stream<TValue, Error, never>,
    listener: (value: TValue) => void,
  ): Promise<void> {
    return await this.runWithReconnectRetry((session) =>
      this.runEffectOnSession(
        session,
        this.sessionClientEffect(session).pipe(
          Effect.flatMap((client) =>
            Stream.runForEach(connect(client), (value) =>
              Effect.sync(() => {
                try {
                  listener(value);
                } catch {
                  // Ignore listener errors so the stream can finish cleanly.
                }
              }),
            ),
          ),
        ),
      ),
    );
  }

  subscribe<TValue>(
    connect: (client: WsRpcProtocolClient) => Stream.Stream<TValue, Error, never>,
    listener: (value: TValue) => void,
    options?: SubscribeOptions,
  ): () => void {
    if (this.disposed) {
      return NOOP;
    }

    let active = true;
    let hasReceivedValue = false;
    const retryDelayMs = Duration.toMillis(
      Duration.fromInputUnsafe(options?.retryDelay ?? DEFAULT_SUBSCRIPTION_RETRY_DELAY),
    );
    let cancelCurrentStream: () => void = NOOP;
    const onStreamRequestStart = (info: { readonly tag: string }) => {
      if (
        !hasReceivedValue ||
        !active ||
        (options?.tag !== undefined && info.tag !== options.tag)
      ) {
        return;
      }

      try {
        options?.onResubscribe?.();
      } catch {
        // Ignore reconnect hook failures so the stream can recover.
      }
    };
    this.streamRequestStartListeners.add(onStreamRequestStart);

    void (async () => {
      for (;;) {
        if (!active || this.disposed) {
          return;
        }

        const session = this.session;
        try {
          if (hasReceivedValue) {
            try {
              options?.onResubscribe?.();
            } catch {
              // Ignore reconnect hook failures so the stream can recover.
            }
          }
          const runningStream = this.runStreamOnSession(
            session,
            connect,
            listener,
            () => active,
            () => {
              this.hasReportedTransportDisconnect = false;
              hasReceivedValue = true;
            },
          );
          cancelCurrentStream = runningStream.cancel;
          await runningStream.completed;
          cancelCurrentStream = NOOP;
        } catch (error) {
          cancelCurrentStream = NOOP;
          if (!active || this.disposed) {
            return;
          }

          // Skip retry if the session has already been replaced by a reconnect.
          if (session !== this.session) {
            continue;
          }

          if (isDeadSocketLoopError(error)) {
            await this.replaceDeadSession(session);
            continue;
          }

          const formattedError = formatErrorMessage(error);
          if (!isInterruptError(error) && !isTransportConnectionErrorMessage(formattedError)) {
            this.logWarning("WebSocket RPC subscription failed", { error: formattedError });
            try {
              options?.onError?.(formattedError);
            } catch {
              // A consumer error handler must not cause an unhandled rejection.
            }
            return;
          }

          if (!this.hasReportedTransportDisconnect) {
            this.logWarning("WebSocket RPC subscription disconnected", {
              error: formattedError,
            });
          }
          this.hasReportedTransportDisconnect = true;
          await sleep(retryDelayMs);
        }
      }
    })();

    return () => {
      active = false;
      this.streamRequestStartListeners.delete(onStreamRequestStart);
      cancelCurrentStream();
    };
  }

  async reconnect() {
    if (this.disposed) {
      throw new Error("Transport disposed");
    }

    const reconnectOperation = this.reconnectChain.then(async () => {
      if (this.disposed) {
        throw new Error("Transport disposed");
      }

      try {
        this.options?.onBeforeReconnect?.();
      } catch {
        // Ignore hook failures so reconnect can proceed.
      }

      this.lastHeartbeatPongAt = null;
      const previousSession = this.session;
      this.session = this.createSession();
      await this.closeSession(previousSession);
    });

    this.reconnectChain = reconnectOperation.catch(() => undefined);
    await reconnectOperation;
  }

  /**
   * Replace a session whose socket loop has died. Every subscription and
   * request on it fails at once, so they share one rebuild per dead session.
   */
  private replaceDeadSession(session: TransportSession): Promise<void> {
    if (this.disposed || this.session !== session) {
      return Promise.resolve();
    }
    let rebuild = this.deadSessionRebuilds.get(session);
    if (!rebuild) {
      this.logWarning("WebSocket RPC socket loop died; rebuilding the session", {
        error: "Unknown socket error",
      });
      rebuild = this.reconnect().catch(() => undefined);
      this.deadSessionRebuilds.set(session, rebuild);
    }
    return rebuild;
  }

  isHeartbeatFresh(maxAgeMs = 15_000): boolean {
    return (
      this.lastHeartbeatPongAt !== null && performance.now() - this.lastHeartbeatPongAt <= maxAgeMs
    );
  }

  async dispose() {
    if (this.disposed) {
      return;
    }

    this.disposed = true;
    await this.closeSession(this.session);
  }

  private closeSession(session: TransportSession) {
    this.intentionalCloseDepth += 1;
    return session.runtime.runPromise(Scope.close(session.clientScope, Exit.void)).finally(() => {
      this.intentionalCloseDepth = Math.max(0, this.intentionalCloseDepth - 1);
      session.runtime.dispose();
    });
  }

  private createSession(): TransportSession {
    const protocolFactory = this.options?.createProtocolLayer ?? createWsRpcProtocolLayer;
    const sessionId = this.nextSessionId + 1;
    this.nextSessionId = sessionId;
    this.activeSessionId = sessionId;
    const lifecycleHandlers = this.lifecycleHandlers;
    // Number of times the underlying socket has opened for *this* session, and a
    // latch so we only rebuild once per session. See `onOpen` below.
    let sessionOpenCount = 0;
    let sessionRebuildScheduled = false;
    const protocolLayer = protocolFactory(this.url, {
      ...lifecycleHandlers,
      isActive: () =>
        !this.disposed &&
        this.activeSessionId === sessionId &&
        (lifecycleHandlers?.isActive?.() ?? true),
      isCloseIntentional: () =>
        this.disposed ||
        this.intentionalCloseDepth > 0 ||
        lifecycleHandlers?.isCloseIntentional?.() === true,
      onOpen: () => {
        sessionOpenCount += 1;
        lifecycleHandlers?.onOpen?.();
        // The first open is the initial connection and needs no action. A
        // *subsequent* open on the same session means the underlying socket was
        // silently reconnected by Effect's transport-level retry (most often
        // after a ping timeout on mobile networks). When that happens the server
        // has already discarded this connection's live subscriptions and the RPC
        // client does not replay them, so the socket looks healthy while no
        // pushes ever arrive again — the "connected but frozen UI" symptom that
        // only a reload clears. Rebuild the whole session so the subscribe loop
        // re-establishes every stream against the fresh connection.
        if (
          sessionOpenCount > 1 &&
          !sessionRebuildScheduled &&
          !this.disposed &&
          this.activeSessionId === sessionId &&
          this.intentionalCloseDepth === 0
        ) {
          sessionRebuildScheduled = true;
          void this.reconnect().catch(() => undefined);
        }
      },
      onHeartbeatPong: () => {
        this.lastHeartbeatPongAt = performance.now();
        lifecycleHandlers?.onHeartbeatPong?.();
      },
      onRequestStart: (info) => {
        lifecycleHandlers?.onRequestStart?.(info);
        if (!info.stream) {
          return;
        }
        for (const listener of this.streamRequestStartListeners) {
          listener({ tag: info.tag });
        }
      },
    });
    const rootLayer = this.options?.tracingLayer
      ? Layer.mergeAll(protocolLayer, this.options.tracingLayer)
      : protocolLayer;
    const runtime = ManagedRuntime.make(rootLayer);
    const clientScope = runtime.runSync(Scope.make());
    return {
      runtime,
      clientScope,
      clientPromise: runtime.runPromise(Scope.provide(clientScope)(makeWsRpcProtocolClient)),
    };
  }

  private logWarning(message: string, metadata: { readonly error: string }) {
    const logWarning = this.options?.logWarning;
    if (logWarning) {
      logWarning(message, metadata);
    } else {
      Effect.runSync(Effect.logWarning(message, metadata));
    }
  }

  private runStreamOnSession<TValue>(
    session: TransportSession,
    connect: (client: WsRpcProtocolClient) => Stream.Stream<TValue, Error, never>,
    listener: (value: TValue) => void,
    isActive: () => boolean,
    markValueReceived: () => void,
  ): {
    readonly cancel: () => void;
    readonly completed: Promise<void>;
  } {
    let resolveCompleted!: () => void;
    let rejectCompleted!: (error: unknown) => void;
    const completed = new Promise<void>((resolve, reject) => {
      resolveCompleted = resolve;
      rejectCompleted = reject;
    });
    const cancel = session.runtime.runCallback(
      this.sessionClientEffect(session).pipe(
        Effect.flatMap((client) =>
          Stream.runForEach(connect(client), (value) =>
            Effect.sync(() => {
              if (!isActive()) {
                return;
              }

              markValueReceived();
              try {
                listener(value);
              } catch {
                // Ignore listener errors so the stream stays live.
              }
            }),
          ),
        ),
      ),
      {
        onExit: (exit) => {
          if (Exit.isSuccess(exit)) {
            resolveCompleted();
            return;
          }

          rejectCompleted(rejectSessionCause(exit.cause));
        },
      },
    );

    return {
      cancel,
      completed,
    };
  }

  private sessionClientEffect(session: TransportSession): Effect.Effect<WsRpcProtocolClient> {
    return Effect.promise(() => session.clientPromise);
  }

  private runEffectOnSession<TSuccess>(
    session: TransportSession,
    effect: Effect.Effect<TSuccess, Error>,
  ): Promise<TSuccess> {
    return new Promise((resolve, reject) => {
      session.runtime.runCallback(effect, {
        onExit: (exit) => {
          if (Exit.isSuccess(exit)) {
            resolve(exit.value);
            return;
          }

          reject(rejectSessionCause(exit.cause));
        },
      });
    });
  }

  private async runWithReconnectRetry<T>(
    run: (session: TransportSession) => Promise<T>,
  ): Promise<T> {
    if (this.disposed) {
      throw new Error("Transport disposed");
    }

    let session = this.session;
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await run(session);
      } catch (error) {
        if (this.disposed) {
          throw new Error("Transport disposed", { cause: error });
        }
        if (error instanceof TransportInterruptedError && this.session !== session && attempt < 2) {
          session = this.session;
          continue;
        }
        if (isDeadSocketLoopError(error) && attempt < 2) {
          await this.replaceDeadSession(session);
          session = this.session;
          continue;
        }
        throw error;
      }
    }
  }
}

function sleep(ms: number): Promise<void> {
  return Effect.runPromise(Effect.sleep(Duration.millis(ms)));
}
