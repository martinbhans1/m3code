/**
 * SecretRequests - secrets an agent asks the user for through a private card.
 *
 * The agent's `request_secret` call records a `secret-request.requested`
 * activity (label and reason only) and waits here, in memory, for the user.
 * The card answers over its own RPC; a saved value goes straight to an
 * owner-only file and the waiting call receives just that file's path. The
 * thread then records a `secret-request.resolved` activity carrying only how
 * the request ended. So the value never reaches the event log, projections,
 * clients, server logs or the provider's transcript, and the agent only ever
 * sees it inside its own shell command, e.g. `TOKEN="$(cat <file>)" cli login`.
 *
 * A waiting call is owned by this process: if the server restarts, the card it
 * left behind is closed as cancelled the first time someone tries to answer it.
 *
 * @module SecretRequests
 */
import {
  CommandId,
  EventId,
  type OrchestrationLatestTurn,
  type OrchestrationThreadActivity,
  type OrchestrationThreadShell,
  SECRET_REQUEST_REQUESTED_ACTIVITY_KIND,
  SECRET_REQUEST_RESOLVED_ACTIVITY_KIND,
  type SecretRequestAnswerInput,
  SecretRequestError,
  type SecretRequestRequestedPayload,
  type SecretRequestResolvedPayload,
  type SecretRequestStatus,
  type ThreadId,
  type TurnId,
} from "@t3tools/contracts";
import * as NodeCrypto from "node:crypto";

import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Data from "effect/Data";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schedule from "effect/Schedule";

import { ServerConfig } from "../config.ts";
import { OrchestrationEngineService } from "../orchestration/Services/OrchestrationEngine.ts";
import { ProjectionSnapshotQuery } from "../orchestration/Services/ProjectionSnapshotQuery.ts";

export const DEFAULT_SECRET_REQUEST_TIMEOUT_MS = 10 * 60 * 1000;
export const MAX_SECRET_REQUEST_TIMEOUT_MS = 60 * 60 * 1000;
/** A saved file nobody needed for this long is deleted; the agent can ask again. */
export const SECRET_FILE_TTL_MS = 24 * 60 * 60 * 1000;
const TURN_WATCH_INTERVAL = Duration.seconds(2);
const SECRET_FILE_NAME_PATTERN = /^[0-9a-f]{32}$/;

export const SECRET_REQUEST_ACTIVITY_KINDS = [
  SECRET_REQUEST_REQUESTED_ACTIVITY_KIND,
  SECRET_REQUEST_RESOLVED_ACTIVITY_KIND,
] as const;

export class SecretRequestsError extends Data.TaggedError("SecretRequestsError")<{
  readonly message: string;
  readonly cause?: unknown;
}> {}

export interface SecretRequestInput {
  readonly threadId: ThreadId;
  readonly label: string;
  readonly reason: string;
  readonly placeholder?: string | undefined;
  readonly timeoutMs?: number | undefined;
}

export type SecretRequestOutcome =
  | { readonly status: "saved"; readonly file: string }
  | { readonly status: Exclude<SecretRequestStatus, "saved"> };

type CardAnswer = { readonly type: "saved"; readonly file: string } | { readonly type: "declined" };

interface PendingRequest {
  readonly threadId: ThreadId;
  readonly deferred: Deferred.Deferred<CardAnswer>;
  /** Set once an answer has been taken, so a second answer cannot race it. */
  claimed: boolean;
  /** How the waiting call finished, once it has. */
  closedWith: SecretRequestStatus | null;
}

export interface SecretRequestsShape {
  /** Opens a card on the thread and waits for the user's answer. */
  readonly request: (
    input: SecretRequestInput,
  ) => Effect.Effect<SecretRequestOutcome, SecretRequestsError>;
  /** Answers an open card. A saved value is written to a private file for the agent. */
  readonly answer: (input: SecretRequestAnswerInput) => Effect.Effect<void, SecretRequestError>;
}

export class SecretRequests extends Context.Service<SecretRequests, SecretRequestsShape>()(
  "t3/secrets/SecretRequests",
) {}

const RESOLVED_SUMMARY: Record<SecretRequestStatus, string> = {
  saved: "Secret saved privately",
  declined: "Secret request declined",
  cancelled: "Secret request ended",
  timed_out: "Secret request timed out",
};

/**
 * Whether the agent that asked can still be waiting. The request belongs to
 * the turn that was latest when it was asked: a newer turn (the user sent a
 * message or steered) supersedes it, and a running turn that stopped took the
 * call with it. A request asked outside a running turn (a background subagent
 * after its parent turn ended) only ends when another turn starts.
 */
export function isSecretRequestTurnCurrent(
  asked: Pick<OrchestrationLatestTurn, "turnId" | "state"> | null,
  shell: Pick<OrchestrationThreadShell, "latestTurn" | "archivedAt"> | null,
): boolean {
  if (shell === null || shell.archivedAt !== null) return false;
  const latest = shell.latestTurn;
  if ((latest?.turnId ?? null) !== (asked?.turnId ?? null)) return false;
  if (asked?.state === "running" && latest?.state !== "running") return false;
  return true;
}

const payloadOf = (activity: OrchestrationThreadActivity): Record<string, unknown> | null =>
  typeof activity.payload === "object" && activity.payload !== null
    ? (activity.payload as Record<string, unknown>)
    : null;

const make = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const config = yield* ServerConfig;
  const orchestrationEngine = yield* OrchestrationEngineService;
  const projectionSnapshotQuery = yield* ProjectionSnapshotQuery;

  const filesDir = path.join(config.secretsDir, "requested");
  const pending = new Map<string, PendingRequest>();

  const appendActivity = (input: {
    readonly threadId: ThreadId;
    readonly turnId: TurnId | null;
    readonly kind: string;
    readonly tone: OrchestrationThreadActivity["tone"];
    readonly summary: string;
    readonly payload: SecretRequestRequestedPayload | SecretRequestResolvedPayload;
  }) =>
    Effect.gen(function* () {
      const now = DateTime.formatIso(yield* DateTime.now);
      yield* orchestrationEngine.dispatch({
        type: "thread.activity.append",
        commandId: CommandId.make(`secret-request:${NodeCrypto.randomUUID()}`),
        threadId: input.threadId,
        activity: {
          id: EventId.make(NodeCrypto.randomUUID()),
          tone: input.tone,
          kind: input.kind,
          summary: input.summary,
          payload: input.payload,
          turnId: input.turnId,
          createdAt: now,
        },
        createdAt: now,
      });
    });

  const recordResolved = (input: {
    readonly threadId: ThreadId;
    readonly turnId: TurnId | null;
    readonly secretRequestId: string;
    readonly label: string;
    readonly status: SecretRequestStatus;
  }) =>
    appendActivity({
      threadId: input.threadId,
      turnId: input.turnId,
      kind: SECRET_REQUEST_RESOLVED_ACTIVITY_KIND,
      tone: "info",
      summary: `${RESOLVED_SUMMARY[input.status]}: ${input.label}`,
      payload: { secretRequestId: input.secretRequestId, status: input.status },
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("Could not close a secret request card", {
          secretRequestId: input.secretRequestId,
          cause,
        }),
      ),
    );

  const removeFile = (file: string) =>
    fileSystem
      .remove(file, { force: true })
      .pipe(
        Effect.catchCause(() =>
          Effect.logWarning("Could not delete an unused secret request file"),
        ),
      );

  const writeSecretFile = (value: string) =>
    Effect.gen(function* () {
      yield* fileSystem.makeDirectory(filesDir, { recursive: true, mode: 0o700 });
      yield* fileSystem.chmod(filesDir, 0o700);
      const file = path.join(filesDir, NodeCrypto.randomBytes(16).toString("hex"));
      // `wx` never follows or replaces an existing path.
      yield* fileSystem.writeFile(file, new TextEncoder().encode(value), {
        flag: "wx",
        mode: 0o600,
      });
      return file;
    });

  const readThreadShell = (threadId: ThreadId) =>
    projectionSnapshotQuery.getThreadShellById(threadId).pipe(
      Effect.map(Option.getOrNull),
      Effect.orElseSucceed(() => null),
    );

  /** Resolves when the turn that asked has ended or been superseded. */
  const watchTurn = (threadId: ThreadId, asked: OrchestrationLatestTurn | null) =>
    Effect.gen(function* () {
      while (true) {
        yield* Effect.sleep(TURN_WATCH_INTERVAL);
        if (!isSecretRequestTurnCurrent(asked, yield* readThreadShell(threadId))) return;
      }
    });

  const request: SecretRequestsShape["request"] = Effect.fn("SecretRequests.request")(
    function* (input) {
      const shell = yield* readThreadShell(input.threadId);
      if (shell === null) {
        return yield* new SecretRequestsError({ message: "This conversation could not be found." });
      }
      const asked = shell.latestTurn;
      const turnId = asked?.turnId ?? null;
      const secretRequestId = `secret-${NodeCrypto.randomUUID()}`;
      const entry: PendingRequest = {
        threadId: input.threadId,
        deferred: yield* Deferred.make<CardAnswer>(),
        claimed: false,
        closedWith: null,
      };
      pending.set(secretRequestId, entry);
      yield* Effect.annotateCurrentSpan({ "secret_request.id": secretRequestId });

      const close = (status: SecretRequestStatus) =>
        Effect.gen(function* () {
          entry.closedWith = status;
          pending.delete(secretRequestId);
          // An answer can land after the wait gave up; its file has no reader.
          if (status !== "saved") {
            const late = yield* Deferred.poll(entry.deferred);
            if (Option.isSome(late)) {
              const answer = yield* late.value;
              if (answer.type === "saved") yield* removeFile(answer.file);
            }
          }
          yield* recordResolved({
            threadId: input.threadId,
            turnId,
            secretRequestId,
            label: input.label,
            status,
          });
        });

      yield* appendActivity({
        threadId: input.threadId,
        turnId,
        kind: SECRET_REQUEST_REQUESTED_ACTIVITY_KIND,
        tone: "approval",
        summary: `Secret requested: ${input.label}`,
        payload: {
          secretRequestId,
          label: input.label,
          reason: input.reason,
          ...(input.placeholder === undefined ? {} : { placeholder: input.placeholder }),
        },
      }).pipe(
        Effect.tapError(() => Effect.sync(() => pending.delete(secretRequestId))),
        Effect.mapError(
          (cause) => new SecretRequestsError({ message: "Could not open the secret card.", cause }),
        ),
      );

      const timeoutMs = Math.min(
        input.timeoutMs ?? DEFAULT_SECRET_REQUEST_TIMEOUT_MS,
        MAX_SECRET_REQUEST_TIMEOUT_MS,
      );
      const outcome: SecretRequestOutcome = yield* Effect.raceFirst(
        Deferred.await(entry.deferred).pipe(
          Effect.map(
            (answer): SecretRequestOutcome =>
              answer.type === "saved"
                ? { status: "saved", file: answer.file }
                : { status: "declined" },
          ),
        ),
        watchTurn(input.threadId, asked).pipe(
          Effect.as<SecretRequestOutcome>({ status: "cancelled" }),
        ),
      ).pipe(
        Effect.timeoutOption(Duration.millis(timeoutMs)),
        Effect.map(Option.getOrElse((): SecretRequestOutcome => ({ status: "timed_out" }))),
        // Whatever ends the wait - an answer, the turn, the clock, or the
        // agent's call being aborted - closes the card exactly once.
        Effect.onExit((exit) => close(Exit.isSuccess(exit) ? exit.value.status : "cancelled")),
      );
      yield* Effect.annotateCurrentSpan({ "secret_request.status": outcome.status });
      return outcome;
    },
  );

  /**
   * A card with no waiting call behind it (the server restarted since it was
   * opened) is closed as cancelled, so it stops asking for an answer nobody
   * can receive.
   */
  const closeOrphanedCard = (input: SecretRequestAnswerInput) =>
    Effect.gen(function* () {
      const activities = yield* projectionSnapshotQuery.listThreadActivitiesByKinds(
        input.threadId,
        SECRET_REQUEST_ACTIVITY_KINDS,
      );
      let opened: OrchestrationThreadActivity | null = null;
      for (const activity of activities) {
        if (payloadOf(activity)?.secretRequestId !== input.secretRequestId) continue;
        if (activity.kind === SECRET_REQUEST_RESOLVED_ACTIVITY_KIND) return;
        opened = activity;
      }
      if (opened === null) return;
      const label = payloadOf(opened)?.label;
      yield* recordResolved({
        threadId: input.threadId,
        turnId: opened.turnId,
        secretRequestId: input.secretRequestId,
        label: typeof label === "string" ? label : "secret",
        status: "cancelled",
      });
    }).pipe(Effect.catchCause(() => Effect.void));

  const answer: SecretRequestsShape["answer"] = Effect.fn("SecretRequests.answer")(
    function* (input) {
      yield* Effect.annotateCurrentSpan({
        "secret_request.id": input.secretRequestId,
        "secret_request.answer": input.answer.type,
      });
      const entry = pending.get(input.secretRequestId);
      if (entry === undefined || entry.threadId !== input.threadId) {
        if (entry === undefined) yield* closeOrphanedCard(input);
        return yield* new SecretRequestError({ reason: "not_waiting" });
      }
      if (entry.claimed || entry.closedWith !== null) {
        return yield* new SecretRequestError({ reason: "not_waiting" });
      }
      entry.claimed = true;
      if (input.answer.type === "decline") {
        yield* Deferred.succeed(entry.deferred, { type: "declined" });
        return;
      }
      const file = yield* writeSecretFile(input.answer.secret).pipe(
        Effect.tapError(() => Effect.sync(() => (entry.claimed = false))),
        // The cause is dropped on purpose: nothing about the value is logged.
        Effect.mapError(() => new SecretRequestError({ reason: "store_failed" })),
      );
      yield* Deferred.succeed(entry.deferred, { type: "saved", file });
      // The wait ended some other way while the file was being written; nobody
      // will read it.
      if (entry.closedWith !== null && entry.closedWith !== "saved") {
        yield* removeFile(file);
        return yield* new SecretRequestError({ reason: "not_waiting" });
      }
    },
  );

  /** Deletes saved files older than their TTL, so an unused secret does not stay on disk. */
  const sweepExpiredFiles = Effect.gen(function* () {
    if (!(yield* fileSystem.exists(filesDir))) return;
    const now = yield* Clock.currentTimeMillis;
    for (const name of yield* fileSystem.readDirectory(filesDir)) {
      if (!SECRET_FILE_NAME_PATTERN.test(name)) continue;
      const file = path.join(filesDir, name);
      const { mtime } = yield* fileSystem.stat(file);
      if (Option.exists(mtime, (time) => now - time.getTime() <= SECRET_FILE_TTL_MS)) continue;
      yield* fileSystem.remove(file, { force: true });
    }
  }).pipe(
    Effect.catchCause(() => Effect.logWarning("Could not sweep expired secret request files")),
    Effect.withSpan("SecretRequests.sweepExpiredFiles"),
  );
  yield* sweepExpiredFiles;
  yield* sweepExpiredFiles.pipe(
    Effect.delay("1 hour"),
    Effect.repeat(Schedule.spaced("1 hour")),
    Effect.forkScoped,
  );

  return SecretRequests.of({ request, answer });
});

export const layer = Layer.effect(SecretRequests, make);
