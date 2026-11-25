import { CommandId, type OrchestrationThreadShell } from "@t3tools/contracts";
import { BACKGROUND_WORK_SILENCE_LIMIT_MS } from "@t3tools/shared/agentAwareness";
import * as Clock from "effect/Clock";
import * as Crypto from "effect/Crypto";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";

import { OrchestrationEngineService } from "../../orchestration/Services/OrchestrationEngine.ts";
import { ProjectionSnapshotQuery } from "../../orchestration/Services/ProjectionSnapshotQuery.ts";
import { ProviderSessionDirectory } from "../Services/ProviderSessionDirectory.ts";
import { isSessionOffLimits } from "../sessionOwner.ts";
import {
  ProviderSessionReaper,
  type ProviderSessionReaperShape,
} from "../Services/ProviderSessionReaper.ts";
import { ProviderService } from "../Services/ProviderService.ts";

const DEFAULT_INACTIVITY_THRESHOLD_MS = 30 * 60 * 1000;
const DEFAULT_SWEEP_INTERVAL_MS = 5 * 60 * 1000;

export interface ProviderSessionReaperLiveOptions {
  readonly inactivityThresholdMs?: number;
  readonly backgroundWorkThresholdMs?: number;
  readonly sweepIntervalMs?: number;
}

const makeProviderSessionReaper = (options?: ProviderSessionReaperLiveOptions) =>
  Effect.gen(function* () {
    const providerService = yield* ProviderService;
    const directory = yield* ProviderSessionDirectory;
    const projectionSnapshotQuery = yield* ProjectionSnapshotQuery;
    const orchestrationEngine = yield* OrchestrationEngineService;
    const crypto = yield* Crypto.Crypto;

    /**
     * Record that a conversation's process is gone. A clean stop says so
     * itself; a quit or a crash never gets to, and the conversation would go
     * on claiming that its helpers are at work.
     */
    const markSessionStopped = Effect.fn("markSessionStopped")(function* (
      thread: OrchestrationThreadShell,
    ) {
      if (thread.session === null) return;
      const uuid = yield* crypto.randomUUIDv4;
      const createdAt = DateTime.formatIso(yield* DateTime.now);
      yield* orchestrationEngine.dispatch({
        type: "thread.session.set",
        commandId: CommandId.make(`reaper:${uuid}`),
        threadId: thread.id,
        session: {
          ...thread.session,
          status: "stopped",
          activeTurnId: null,
          updatedAt: createdAt,
        },
        createdAt,
      });
    });

    /**
     * Once, at boot: helpers a previous run left behind. Only conversations
     * recent enough to still be believed, so old ones are not touched. A turn
     * that was mid-flight is restart recovery's to settle, not ours.
     */
    const settleAbandonedSessions = Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis;
      const live = new Set(
        (yield* providerService.listSessions()).map((session) => session.threadId),
      );
      for (const binding of yield* directory.listBindings()) {
        if (live.has(binding.threadId) || isSessionOffLimits(binding.runtimePayload)) continue;
        const lastSeenMs = Date.parse(binding.lastSeenAt);
        // Cheap first cut: the projection row is only read for recent bindings.
        if (!(now - lastSeenMs < 24 * 60 * 60 * 1000)) continue;
        const thread = Option.getOrUndefined(
          yield* projectionSnapshotQuery.getThreadShellById(binding.threadId),
        );
        if (!thread || thread.runningSubagentCount === 0) continue;
        const status = thread.session?.status;
        if (status !== "ready" && status !== "interrupted" && status !== "error") continue;
        if (now - Date.parse(thread.updatedAt) >= BACKGROUND_WORK_SILENCE_LIMIT_MS) continue;
        yield* markSessionStopped(thread);
        yield* Effect.logInfo("provider.session.reaper.settled-abandoned-session", {
          threadId: thread.id,
          runningSubagentCount: thread.runningSubagentCount,
        });
      }
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("provider.session.reaper.settle-abandoned-failed", { cause }),
      ),
    );

    const inactivityThresholdMs = Math.max(
      1,
      options?.inactivityThresholdMs ?? DEFAULT_INACTIVITY_THRESHOLD_MS,
    );
    const backgroundWorkThresholdMs = Math.max(
      inactivityThresholdMs,
      options?.backgroundWorkThresholdMs ?? BACKGROUND_WORK_SILENCE_LIMIT_MS,
    );
    const sweepIntervalMs = Math.max(1, options?.sweepIntervalMs ?? DEFAULT_SWEEP_INTERVAL_MS);

    const sweep = Effect.gen(function* () {
      const bindings = yield* directory.listBindings();
      const now = yield* Clock.currentTimeMillis;
      let reapedCount = 0;

      // What the live provider processes say, not the projection: after a
      // crash the projection can list helpers that no longer exist.
      const readPendingTaskCounts = yield* Effect.cached(
        providerService.listSessions().pipe(
          Effect.map(
            (sessions) =>
              new Map(
                sessions.map((session) => [
                  session.threadId,
                  session.pendingBackgroundTaskCount ?? 0,
                ]),
              ),
          ),
          // One inconsistent binding must not end the sweep, and must not
          // read as "nothing is running" either: fall back to the projection.
          Effect.catchCause((cause) =>
            Effect.logWarning("provider.session.reaper.list-sessions-failed", { cause }).pipe(
              Effect.as(null),
            ),
          ),
        ),
      );

      for (const binding of bindings) {
        if (binding.status === "stopped") {
          continue;
        }

        // Another backend on this same data directory may own the session. Its
        // idleness is not ours to judge, and stopping it would record a live
        // conversation as dead.
        if (isSessionOffLimits(binding.runtimePayload)) {
          continue;
        }

        const lastSeenMs = Date.parse(binding.lastSeenAt);
        if (Number.isNaN(lastSeenMs)) {
          yield* Effect.logWarning("provider.session.reaper.invalid-last-seen", {
            threadId: binding.threadId,
            provider: binding.provider,
            lastSeenAt: binding.lastSeenAt,
          });
          continue;
        }

        const idleDurationMs = now - lastSeenMs;
        if (idleDurationMs < inactivityThresholdMs) {
          continue;
        }

        const thread = yield* projectionSnapshotQuery
          .getThreadShellById(binding.threadId)
          .pipe(Effect.map(Option.getOrUndefined));
        if (thread?.session?.activeTurnId != null) {
          yield* Effect.logDebug("provider.session.reaper.skipped-active-turn", {
            threadId: binding.threadId,
            activeTurnId: thread.session.activeTurnId,
            idleDurationMs,
          });
          continue;
        }

        // `lastSeenAt` only moves when the user sends something. A turn the
        // agent started itself, when a helper reported back, counts as well.
        const sessionUpdatedMs = Date.parse(thread?.session?.updatedAt ?? "");
        if (now - sessionUpdatedMs < inactivityThresholdMs) {
          continue;
        }

        const pendingTaskCounts = yield* readPendingTaskCounts;
        const pendingTaskCount =
          pendingTaskCounts === null
            ? (thread?.runningSubagentCount ?? 0)
            : (pendingTaskCounts.get(binding.threadId) ?? 0);
        if (pendingTaskCount > 0) {
          const lastEventMs = Math.max(lastSeenMs, Date.parse(thread?.updatedAt ?? "") || 0);
          if (now - lastEventMs < backgroundWorkThresholdMs) {
            yield* Effect.logDebug("provider.session.reaper.skipped-background-work", {
              threadId: binding.threadId,
              pendingTaskCount,
              idleDurationMs,
            });
            continue;
          }
        }

        const reaped = yield* providerService.stopSession({ threadId: binding.threadId }).pipe(
          Effect.tap(() =>
            Effect.logInfo("provider.session.reaped", {
              threadId: binding.threadId,
              provider: binding.provider,
              idleDurationMs,
              reason: "inactivity_threshold",
            }),
          ),
          Effect.as(true),
          Effect.catchCause((cause) =>
            Effect.logWarning("provider.session.reaper.stop-failed", {
              threadId: binding.threadId,
              provider: binding.provider,
              idleDurationMs,
              cause,
            }).pipe(Effect.as(false)),
          ),
        );

        if (reaped) {
          reapedCount += 1;
          if (
            thread &&
            pendingTaskCounts !== null &&
            !pendingTaskCounts.has(binding.threadId) &&
            thread.runningSubagentCount > 0 &&
            thread.session?.status !== "stopped"
          ) {
            yield* markSessionStopped(thread).pipe(Effect.ignore);
          }
        }
      }

      if (reapedCount > 0) {
        yield* Effect.logInfo("provider.session.reaper.sweep-complete", {
          reapedCount,
          totalBindings: bindings.length,
        });
      }
    });

    const start: ProviderSessionReaperShape["start"] = () =>
      Effect.gen(function* () {
        // Before the sweeps and before any conversation can start a session.
        yield* settleAbandonedSessions;
        yield* Effect.forkScoped(
          sweep.pipe(
            Effect.catch((error: unknown) =>
              Effect.logWarning("provider.session.reaper.sweep-failed", {
                error,
              }),
            ),
            Effect.catchDefect((defect: unknown) =>
              Effect.logWarning("provider.session.reaper.sweep-defect", {
                defect,
              }),
            ),
            Effect.repeat(Schedule.spaced(Duration.millis(sweepIntervalMs))),
          ),
        );

        yield* Effect.logInfo("provider.session.reaper.started", {
          inactivityThresholdMs,
          sweepIntervalMs,
        });
      });

    return {
      start,
    } satisfies ProviderSessionReaperShape;
  });

export const makeProviderSessionReaperLive = (options?: ProviderSessionReaperLiveOptions) =>
  Layer.effect(ProviderSessionReaper, makeProviderSessionReaper(options));

export const ProviderSessionReaperLive = makeProviderSessionReaperLive();
