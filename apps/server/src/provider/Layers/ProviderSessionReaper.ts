import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";

import { ProjectionSnapshotQuery } from "../../orchestration/Services/ProjectionSnapshotQuery.ts";
import { ProviderSessionDirectory } from "../Services/ProviderSessionDirectory.ts";
import { isSessionOffLimits } from "../sessionOwner.ts";
import {
  ProviderSessionReaper,
  type ProviderSessionReaperShape,
} from "../Services/ProviderSessionReaper.ts";
import { ProviderService } from "../Services/ProviderService.ts";

const DEFAULT_INACTIVITY_THRESHOLD_MS = 30 * 60 * 1000;
/**
 * How long a session with background work still open may go without a single
 * event before it is reaped anyway. Long, because a CI watch or a slow build
 * says nothing until it ends; finite, because a forgotten dev server never does.
 */
const DEFAULT_BACKGROUND_WORK_THRESHOLD_MS = 4 * 60 * 60 * 1000;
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

    const inactivityThresholdMs = Math.max(
      1,
      options?.inactivityThresholdMs ?? DEFAULT_INACTIVITY_THRESHOLD_MS,
    );
    const backgroundWorkThresholdMs = Math.max(
      inactivityThresholdMs,
      options?.backgroundWorkThresholdMs ?? DEFAULT_BACKGROUND_WORK_THRESHOLD_MS,
    );
    const sweepIntervalMs = Math.max(1, options?.sweepIntervalMs ?? DEFAULT_SWEEP_INTERVAL_MS);

    const sweep = Effect.gen(function* () {
      const bindings = yield* directory.listBindings();
      const now = yield* Clock.currentTimeMillis;
      let reapedCount = 0;

      // What the live provider processes say, not the projection: after a
      // crash the projection can list helpers that no longer exist.
      const readPendingTaskCounts = yield* Effect.cached(
        providerService
          .listSessions()
          .pipe(
            Effect.map(
              (sessions) =>
                new Map(
                  sessions.map((session) => [
                    session.threadId,
                    session.pendingBackgroundTaskCount ?? 0,
                  ]),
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

        const pendingTaskCount = (yield* readPendingTaskCounts).get(binding.threadId) ?? 0;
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
