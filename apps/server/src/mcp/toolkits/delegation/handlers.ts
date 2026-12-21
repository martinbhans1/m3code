import { createHash } from "node:crypto";
import {
  CommandId,
  DEFAULT_RUNTIME_MODE,
  MessageId,
  ThreadId,
  type ModelSelection,
  type OrchestrationThreadShell,
} from "@t3tools/contracts";
import { isTemporaryWorktreeBranch } from "@t3tools/shared/git";
import { delegationChoices, delegationModelKey as key } from "@t3tools/shared/modelResolution";
import * as Crypto from "effect/Crypto";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import { GitWorkflowService } from "../../../git/GitWorkflowService.ts";
import { registerDelegations, observeDelegations } from "../../../orchestration/delegationWake.ts";
import { makeSessionLifecycleLock } from "../../../provider/sessionLifecycleLock.ts";
import { OrchestrationEngineService } from "../../../orchestration/Services/OrchestrationEngine.ts";
import { ProjectionSnapshotQuery } from "../../../orchestration/Services/ProjectionSnapshotQuery.ts";
import { DELEGATION_PREFIX } from "../../../orchestration/sideChatContext.ts";
import { ProviderRegistry } from "../../../provider/Services/ProviderRegistry.ts";
import { ServerRuntimeStartup } from "../../../serverRuntimeStartup.ts";
import { ServerSettingsService } from "../../../serverSettings.ts";
import { McpInvocationContext } from "../../McpInvocationContext.ts";
import { describeThreadState } from "../followup/records.ts";
import { DelegationError, DelegationToolkit } from "./tools.ts";

const failure = (message: string) => new DelegationError({ message });
export { delegationChoices };

type Choices = ReturnType<typeof delegationChoices>;

export function defaultPanel(choices: Choices): ModelSelection[] {
  const panel: ModelSelection[] = [];
  const drivers = new Set<string>();
  const slugs = new Set<string>();
  for (const { driver, selection } of choices) {
    if (drivers.has(driver) || slugs.has(selection.model.toLowerCase())) continue;
    drivers.add(driver);
    slugs.add(selection.model.toLowerCase());
    panel.push(selection);
    if (panel.length === 3) break;
  }
  if (panel.length === 1) {
    const second = choices.find((c) => !slugs.has(c.selection.model.toLowerCase()));
    if (second) panel.push(second.selection);
  }
  return panel;
}

const catalog = Effect.fn("delegation.catalog")(function* () {
  const registry = yield* ProviderRegistry;
  const settings = yield* (yield* ServerSettingsService).getSettings.pipe(
    Effect.mapError(() => failure("Could not read the model settings.")),
  );
  const all = delegationChoices(yield* registry.getProviders, settings, { includeBlocked: true });
  return {
    settings,
    choices: all.filter((c) => !c.quotaBlock),
    blocked: all.flatMap(({ selection, quotaBlock }) =>
      quotaBlock
        ? [{ model: key(selection), window: quotaBlock.label, resetsAt: quotaBlock.resetsAt }]
        : [],
    ),
  };
});

const readShell = Effect.fn("delegation.readShell")(function* (id: ThreadId) {
  const query = yield* ProjectionSnapshotQuery;
  return yield* query.getThreadShellById(id).pipe(
    Effect.mapError(() => failure("Could not load the conversation.")),
    Effect.map(Option.getOrUndefined),
  );
});

const withRequestLock = makeSessionLifecycleLock();

const isolate = Effect.fn("delegation.isolate")(function* (
  parent: OrchestrationThreadShell,
  uuid: string,
) {
  const query = yield* ProjectionSnapshotQuery;
  const git = yield* GitWorkflowService;
  const project = yield* query
    .getProjectShellById(parent.projectId)
    .pipe(Effect.mapError(() => failure("Could not load the parent project.")));
  if (Option.isNone(project)) return yield* failure("Parent project unavailable.");
  const cwd = parent.worktreePath ?? project.value.workspaceRoot;
  const result = yield* git
    .createWorktree({
      cwd,
      refName: "HEAD",
      newRefName: "delegate/" + uuid.replaceAll("-", "").slice(0, 16),
      path: null,
    })
    .pipe(
      Effect.mapError((cause) =>
        failure("Could not create an isolated Git worktree. " + cause.message),
      ),
    );
  return { branch: result.worktree.refName, worktreePath: result.worktree.path };
});

const startDelegate = Effect.fn("delegation.start")(function* (
  parent: OrchestrationThreadShell,
  modelSelection: ModelSelection,
  brief: string,
  council: boolean,
  isolated: boolean,
  requestKey?: string,
) {
  const crypto = yield* Crypto.Crypto;
  const engine = yield* OrchestrationEngineService;
  const startup = yield* ServerRuntimeStartup;
  const uuid = requestKey ?? (yield* crypto.randomUUIDv4.pipe(Effect.orDie));
  const threadId = ThreadId.make(DELEGATION_PREFIX + uuid);
  const instructions = council
    ? "Independently assess the question below. Give your recommendation, evidence, risks and uncertainties. This is advice only. Do not change files or external state."
    : "Complete only this delegated task in " +
      (isolated
        ? "your isolated Git worktree. Do not merge or switch branches."
        : "the shared workspace. Preserve concurrent work.") +
      " Report your result, verification and remaining issues.";
  const text =
    instructions + " Do not delegate further. Answer concisely in this side chat.\n\n" + brief;
  if (requestKey) {
    const previous = yield* readShell(threadId);
    if (previous) {
      if (
        !previous.sideChat ||
        previous.sourceThreadId !== parent.id ||
        key(previous.modelSelection) !== key(modelSelection)
      ) {
        return yield* failure("Request ID already used for another task or model.");
      }
      const query = yield* ProjectionSnapshotQuery;
      const [first] = yield* query
        .listThreadMessageWindow(threadId, { offset: 0, limit: 1 })
        .pipe(Effect.mapError(() => failure("Could not verify the original delegation.")));
      if (first?.id !== uuid || first.text !== text)
        return yield* failure("Request ID already used for a different or incomplete delegation.");
      return {
        threadId,
        model: key(modelSelection),
        branch: previous.branch,
        worktreePath: previous.worktreePath,
        reused: true,
      };
    }
  }
  const workspace = isolated
    ? yield* isolate(parent, uuid)
    : {
        // Only the parent owns naming a new worktree on its first turn.
        branch: parent.branch && isTemporaryWorktreeBranch(parent.branch) ? null : parent.branch,
        worktreePath: parent.worktreePath,
      };
  const failed = (reason: string) =>
    failure(
      reason +
        (isolated
          ? " Worktree retained at " +
            workspace.worktreePath +
            " on branch " +
            workspace.branch +
            "."
          : ""),
    );
  const createdAt = yield* DateTime.now.pipe(Effect.map(DateTime.formatIso));
  const session = {
    threadId,
    modelSelection,
    createdAt,
    runtimeMode: DEFAULT_RUNTIME_MODE,
    interactionMode: parent.interactionMode,
  };
  yield* startup
    .enqueueCommand(
      engine.dispatch({
        ...session,
        type: "thread.create",
        commandId: CommandId.make(threadId + ":create"),
        projectId: parent.projectId,
        sideChatOf: parent.id,
        ...workspace,
        title:
          (council ? "Council" : "Delegate") +
          " · " +
          modelSelection.model +
          " · " +
          brief.replace(/\s+/g, " ").slice(0, 64),
      }),
    )
    .pipe(Effect.mapError(() => failed("Could not create the side chat.")));
  yield* startup
    .enqueueCommand(
      engine.dispatch({
        ...session,
        type: "thread.turn.start",
        commandId: CommandId.make(threadId + ":start"),
        message: {
          messageId: MessageId.make(uuid),
          role: "user",
          attachments: [],
          text,
        },
      }),
    )
    .pipe(
      // Only clean up a rejected start. An interrupted request may already be queued.
      Effect.tapError(() =>
        engine
          .dispatch({
            type: "thread.delete",
            commandId: CommandId.make(threadId + ":delete"),
            threadId,
          })
          .pipe(Effect.ignoreCause({ log: true })),
      ),
      Effect.mapError(() => failed("Could not start this model.")),
    );
  return { threadId, model: key(modelSelection), ...workspace };
});

const launch = Effect.fn("delegation.launch")(function* (
  brief: string,
  requested: readonly string[] | undefined,
  council: boolean,
  isolated = false,
  requestId?: string,
) {
  const caller = yield* McpInvocationContext;
  if (!brief.trim()) return yield* failure("Provide a self-contained brief.");
  const parent = yield* readShell(caller.threadId);
  if (
    !parent ||
    parent.sideChat ||
    parent.archivedAt !== null ||
    caller.capabilities.has("orchestrator")
  ) {
    return yield* failure("Delegate only from a regular project conversation.");
  }
  if (requestId !== undefined && !requestId.trim())
    return yield* failure("Provide a non-empty request ID.");
  const { settings, choices, blocked } = yield* catalog();
  if (parent.projectId === settings.orchestratorProjectId) {
    return yield* failure("Use create_thread from the orchestrator.");
  }
  const models: ModelSelection[] = [];
  if (requested) {
    for (const raw of requested) {
      const name = raw.trim().toLowerCase();
      const match =
        choices.find((c) => key(c.selection).toLowerCase() === name) ??
        choices.find((c) => c.selection.model.toLowerCase() === name) ??
        choices.find(
          (c) =>
            c.driver.toLowerCase() === name || (name === "gemini" && c.driver === "antigravity"),
        );
      if (
        !match &&
        blocked.some(
          (c) => c.model.toLowerCase() === name || c.model.toLowerCase().endsWith("/" + name),
        )
      )
        return yield* failure("Model quota exhausted. Check delegation_models for reset times.");
      if (!match)
        return yield* failure(
          "Unavailable model. Use delegation_models to choose an available model.",
        );
      if (models.some((m) => m.model.toLowerCase() === match.selection.model.toLowerCase())) {
        return yield* failure("Choose distinct models for independent opinions.");
      }
      models.push(match.selection);
    }
  } else {
    models.push(...defaultPanel(choices));
  }
  if (council && models.length < 2)
    return yield* failure(
      "A council needs at least two available models. Check delegation_models and your model settings.",
    );
  const requestKey = requestId
    ? createHash("sha256")
        .update(parent.id.length + ":" + parent.id + requestId.trim())
        .digest("hex")
    : undefined;
  const delegates = yield* Effect.forEach(
    models,
    (model) => {
      const start = startDelegate(parent, model, brief.trim(), council, isolated, requestKey);
      return (requestKey ? withRequestLock(requestKey, start) : start).pipe(
        Effect.catch((error) => Effect.succeed({ model: key(model), error: error.message })),
      );
    },
    { concurrency: 4 },
  );
  const registered = yield* registerDelegations(
    parent.id,
    delegates.flatMap((d) => ("threadId" in d ? [d.threadId] : [])),
    council,
  );
  return {
    delegates,
    next:
      (registered
        ? "Completion will be reported automatically. Use delegation_status as needed. "
        : "Automatic notification unavailable. Poll delegation_status for any returned threadIds until finished. ") +
      "Report failed or blocked models. " +
      (council
        ? "Compare each independent answer, identify disagreements and give a reasoned recommendation. Never claim consensus from fewer than two answers."
        : "Verify the result before reporting it to the user."),
  };
});

const resultFor = Effect.fn("delegation.resultFor")(function* (
  parentId: ThreadId,
  threadId: ThreadId,
) {
  const unavailable = { threadId, state: "unavailable" as const };
  if (!threadId.startsWith(DELEGATION_PREFIX)) return unavailable;
  const child = yield* readShell(threadId);
  if (!child?.sideChat || child.sourceThreadId !== parentId) return unavailable;
  const model = key(child.modelSelection);
  if (child.hasPendingApprovals) return { threadId, model, state: "waiting_for_approval" as const };
  if (child.hasPendingUserInput) return { threadId, model, state: "waiting_for_input" as const };
  const phase = describeThreadState(child);
  if (child.session?.status === "error" || phase === "failed")
    return { threadId, model, state: "failed" as const, note: "Open the side chat for details." };
  if (phase === "interrupted" || child.session?.status === "stopped")
    return { threadId, model, state: "interrupted" as const };
  if (phase !== "completed") return { threadId, model, state: "running" as const };
  const query = yield* ProjectionSnapshotQuery;
  // A user may continue a delegate privately in its panel. Only the original
  // task's final response is in scope for the parent, never follow-up turns.
  let reply: string | undefined;
  const limit = 32;
  for (let offset = 0; ; offset += limit) {
    const messages = yield* query
      .listThreadMessageWindow(threadId, { offset, limit })
      .pipe(Effect.mapError(() => failure("Could not read the delegate's response.")));
    if (offset === 0 && messages[0]?.id !== threadId.slice(DELEGATION_PREFIX.length))
      return unavailable;
    const next = messages.findIndex((m, i) => offset + i > 0 && m.role === "user");
    const answer = messages
      .slice(0, next < 0 ? messages.length : next)
      .findLast((m) => m.role === "assistant" && !m.streaming && m.text.trim());
    if (answer) reply = answer.text;
    if (next >= 0 || messages.length < limit) break;
  }
  if (!reply)
    return {
      threadId,
      model,
      state: "failed" as const,
      note: "No final reply was available. Inspect the side chat.",
    };
  return {
    threadId,
    model,
    state: "completed" as const,
    answer: reply.slice(0, 16_000),
    ...(reply.length > 16_000
      ? { note: "Response truncated. Open the side chat for the full answer." }
      : {}),
  };
});

const status = Effect.fn("delegation.status")(function* (ids: readonly ThreadId[]) {
  const { threadId } = yield* McpInvocationContext;
  const distinct = [...new Set(ids)];
  for (let tick = 0; ; tick++) {
    const delegates = yield* Effect.forEach(distinct, (id) => resultFor(threadId, id));
    if (tick >= 5 || delegates.some((entry) => entry.state !== "running")) {
      yield* observeDelegations(threadId, delegates);
      return { delegates };
    }
    yield* Effect.sleep("2 seconds");
  }
});

export const DelegationToolkitHandlersLive = DelegationToolkit.toLayer({
  delegation_models: ({ search }) =>
    catalog().pipe(
      Effect.map(({ choices, blocked }) => ({
        blocked: blocked.filter(({ model }) =>
          model.toLowerCase().includes(search?.trim().toLowerCase() ?? ""),
        ),
        models: choices
          .map((c) => key(c.selection))
          .filter((name) => name.toLowerCase().includes(search?.trim().toLowerCase() ?? "")),
      })),
    ),
  delegate_task: (input) =>
    launch(input.task, [input.model], false, input.envMode === "worktree", input.requestId),
  model_council: (input) => launch(input.question, input.models, true),
  delegation_status: (input) => status(input.threadIds),
});
