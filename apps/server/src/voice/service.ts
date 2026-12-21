import { randomUUID } from "node:crypto";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/unstable/http";
import { Effect, Option, Stream, DateTime, Schema } from "effect";
import WebSocket from "ws";
import {
  CommandId,
  MessageId,
  ThreadId,
  DEFAULT_PROVIDER_INTERACTION_MODE,
  type ServerSettings,
  type OrchestrationThreadShell,
} from "@t3tools/contracts";
import { resolveOrchestratorThreadAccess } from "@t3tools/shared/orchestratorAccess";
import type { ProjectionSnapshotQueryShape } from "../orchestration/Services/ProjectionSnapshotQuery.ts";
import type { OrchestrationEngineShape } from "../orchestration/Services/OrchestrationEngine.ts";
import { VoiceGate, gates, voiceBrief, voicePrefix, summary } from "./policy.ts";
import { conversation, session } from "./realtime.ts";

const encode = Schema.encodeSync(Schema.UnknownFromJsonString);
function post(url: string, key: string, body?: FormData) {
  const request = HttpClientRequest.post(url).pipe(HttpClientRequest.bearerToken(key));
  return Effect.gen(function* () {
    const response = yield* HttpClient.execute(
      body ? HttpClientRequest.bodyFormData(request, body) : request,
    );
    return {
      status: response.status,
      location: response.headers.location,
      text: yield* response.text,
    };
  }).pipe(Effect.provide(FetchHttpClient.layer), Effect.timeout(body ? 15000 : 4000));
}
let active: { owner: string; id: string; close: () => void } | undefined;
const failure = (error: string) => ({ error, answer: null });
function state(t: OrchestrationThreadShell) {
  return t.hasPendingApprovals
    ? "awaiting approval"
    : t.hasPendingUserInput
      ? "asking a question"
      : (t.latestTurn?.state ?? "idle");
}

export function voiceCall<E>(
  owner: string,
  input: { id: string; offer: string | null },
  db: ProjectionSnapshotQueryShape,
  engine: OrchestrationEngineShape,
  settings: Effect.Effect<ServerSettings, E>,
  readKey: Effect.Effect<string>,
) {
  return Effect.gen(function* () {
    const { offer, id } = input;
    if (offer === null) {
      if (active?.owner === owner && active.id === id) active.close();
      return { answer: null, error: null };
    }
    if (!offer.startsWith("v=0") || offer.length > 64000 || !/^[-\w]{8,80}$/.test(id))
      return failure("Invalid audio offer.");
    const key = (yield* readKey).trim() || process.env.OPENAI_API_KEY?.trim();
    if (!key)
      return failure(
        "Save your OpenAI API key as openai-voice.key in the M3 desktop secrets folder.",
      );
    const config = yield* settings;
    const projectId = config.orchestratorProjectId;
    if (!projectId) return failure("Choose an orchestrator project in M3 settings first.");
    const shell = yield* db.getShellSnapshot();
    const project = shell.projects.find((p) => p.id === projectId);
    if (!project) return failure("Orchestrator project is unavailable.");
    const candidates = shell.threads
      .filter((t) => t.projectId === projectId && !t.archivedAt)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    const existing = candidates.find((t) => t.id.startsWith(voicePrefix));
    const modelSelection =
      existing?.modelSelection ??
      project.defaultModelSelection ??
      candidates[0]?.modelSelection ??
      config.defaultModelSelection;
    if (!modelSelection) return failure("Choose a default orchestrator model first.");
    if (active) return failure("Another voice call is active.");
    const threadId = existing?.id ?? ThreadId.make(voicePrefix + randomUUID());
    const gate = new VoiceGate();
    const abort = new AbortController();
    let socket: WebSocket | undefined;
    const run = Effect.runPromiseWith(yield* Effect.context<never>());
    let callId = "";
    const headers = { Authorization: "Bearer " + key };
    function close() {
      if (abort.signal.aborted) return;
      abort.abort();
      socket?.close();
      gates.delete(threadId);
      if (active?.close === close) active = undefined;
      if (callId)
        void run(
          post("https://api.openai.com/v1/realtime/calls/" + callId + "/hangup", key!),
        ).catch(() => undefined);
    }
    active = { owner, id, close };
    return yield* Effect.tryPromise(async () => {
      const body = new FormData();
      body.set("sdp", offer);
      body.set("session", encode(session));
      const res = await run(post("https://api.openai.com/v1/realtime/calls", key, body), {
        signal: abort.signal,
      });
      const location = res.location?.split("/").at(-1);
      if (res.status >= 300 || !location || !/^rtc_[\w-]+$/.test(location)) {
        close();
        return failure(
          "OpenAI could not start voice (" +
            res.status +
            "). Check API key, billing and Realtime access.",
        );
      }
      callId = location;
      const answer = res.text;
      abort.signal.throwIfAborted();
      const ws = new WebSocket("wss://api.openai.com/v1/realtime?call_id=" + callId, {
        headers,
        handshakeTimeout: 10000,
      });
      socket = ws;
      ws.on("close", close);
      ws.on("error", close);
      const visible = new Map<ThreadId, string>();
      const changed = new Set<ThreadId>();
      const notices = new Map<ThreadId, string>();
      const queue: { words: string; spokenFor: string | undefined }[] = [];
      let created = Boolean(existing),
        prior =
          existing?.latestTurn?.state === "running" ? undefined : existing?.latestTurn?.turnId,
        waiting = existing?.latestTurn?.state === "running",
        technical = false;
      function observe(t: OrchestrationThreadShell, c: ServerSettings, initial = false) {
        if (t.projectId === projectId) return;
        if (
          t.archivedAt ||
          resolveOrchestratorThreadAccess({
            perConversation: c.orchestratorThreadAccess[t.id],
            defaultAccess: c.defaultOrchestratorThreadAccess,
            override: c.orchestratorAccessOverride,
          }) === "none"
        ) {
          visible.delete(t.id);
          notices.delete(t.id);
          return;
        }
        const next = state(t);
        if (!initial && next !== visible.get(t.id) && next !== "idle" && next !== "running")
          notices.set(t.id, next);
        if (next === "running") notices.delete(t.id);
        visible.set(t.id, next);
      }
      for (const t of shell.threads) observe(t, config, true);
      const chat = conversation(
        gate,
        (event) => {
          if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(event));
        },
        (words, spokenFor) => queue.push({ words, spokenFor }),
        () => {
          const all = [...visible.values()];
          return (
            "Of the conversations I can see, " +
            all.filter((x) => x === "running").length +
            " are running, " +
            all.filter((x) => x.startsWith("awaiting") || x.startsWith("asking")).length +
            " need you and " +
            all.filter((x) => x === "error").length +
            " failed."
          );
        },
        close,
      );
      ws.on("message", (data) => {
        try {
          chat.event(JSON.parse(data.toString()));
        } catch {
          close();
        }
      });
      await new Promise<void>((resolve, reject) => {
        ws.once("open", resolve);
        ws.once("error", reject);
        ws.once("close", () => reject(new Error("Closed")));
      });
      abort.signal.throwIfAborted();
      gates.set(threadId, gate);
      const watch = Effect.scoped(
        Effect.gen(function* () {
          const stream = yield* engine.subscribeDomainEvents;
          yield* Stream.runForEach(stream, (e) =>
            Effect.sync(() => {
              if (e.aggregateKind === "thread") changed.add(ThreadId.make(e.aggregateId));
            }),
          );
        }),
      );
      void run(watch, { signal: abort.signal }).catch(close);
      let refresh = 0;
      const pump = Effect.gen(function* () {
        const current = yield* settings;
        if (current.orchestratorProjectId !== projectId) {
          close();
          return;
        }
        if (performance.now() > refresh) {
          refresh = performance.now() + 15000;
          const snapshot = yield* db.getShellSnapshot();
          for (const t of snapshot.threads) observe(t, current);
          changed.add(threadId);
        }
        const batch = Array.from(changed);
        changed.clear();
        for (const target of batch) {
          const result = yield* db.getThreadShellById(target);
          if (Option.isNone(result)) {
            visible.delete(target);
            notices.delete(target);
            continue;
          }
          const t = result.value;
          if (target !== threadId) {
            observe(t, current);
            continue;
          }
          const turn = t.latestTurn;
          if (!turn || turn.state === "running" || turn.turnId === prior) continue;
          prior = turn.turnId;
          waiting = false;
          const tail = yield* db.getThreadMessagesTail(target, 8);
          const reply = tail.find((m) => m.id === turn.assistantMessageId);
          const update =
            reply && turn.state === "completed" ? summary(reply.text, technical) : undefined;
          chat.update(
            update ?? {
              speech:
                turn.state === "completed"
                  ? "I didn't get a clear spoken answer. Please ask me again."
                  : "The orchestrator couldn't finish that request.",
              proposal: null,
            },
          );
        }
        if (gate.pending && gate.pending.heard && performance.now() - gate.pending.heard > 60000)
          delete gate.pending;
        if (waiting || (!queue.length && (!notices.size || gate.pending))) return;
        const speech = queue.shift();
        const words = speech?.words;
        technical = Boolean(
          words && /\b(file ?names?|paths?|variables?|code|stack trace)\b/i.test(words),
        );
        const decision = words ? gate.answer(words, speech?.spokenFor) : undefined;
        const content = words
          ? { transcript: words, confirmation: decision ?? null }
          : { notifications: Object.fromEntries(notices) };
        if (!words) notices.clear();
        const createdAt = DateTime.formatIso(yield* DateTime.now);
        if (!created) {
          yield* engine.dispatch({
            type: "thread.create",
            threadId,
            projectId,
            title: "Voice calls",
            modelSelection,
            runtimeMode: "approval-required",
            interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
            branch: null,
            worktreePath: null,
            createdAt,
            commandId: CommandId.make(randomUUID()),
          });
          created = true;
        }
        waiting = true;
        yield* engine.dispatch({
          type: "thread.turn.start",
          threadId,
          modelSelection,
          runtimeMode: "approval-required",
          interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
          createdAt,
          commandId: CommandId.make(randomUUID()),
          message: {
            messageId: MessageId.make(randomUUID()),
            role: "user",
            text: voiceBrief + "\n" + encode(content),
            attachments: [],
          },
        });
      });
      void run(
        Effect.forever(
          Effect.gen(function* () {
            yield* Effect.sleep(250);
            chat.tick();
            if (changed.size || queue.length || notices.size || performance.now() >= refresh)
              yield* pump;
          }),
        ),
        { signal: abort.signal },
      ).catch(close);
      return { answer, error: null };
    }).pipe(
      Effect.onExit((exit) =>
        Effect.sync(() => {
          if (exit._tag === "Failure") close();
        }),
      ),
    );
  }).pipe(
    Effect.orElseSucceed(() =>
      failure(
        "Could not connect to the voice service. Check the desktop connection and try again.",
      ),
    ),
  );
}
