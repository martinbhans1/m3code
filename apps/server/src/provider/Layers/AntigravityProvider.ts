import {
  type AntigravitySettings,
  type ModelCapabilities,
  ProviderDriverKind,
  type ServerProviderModel,
} from "@t3tools/contracts";
import type * as EffectAcpSchema from "effect-acp/schema";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import { ChildProcess, ChildProcessSpawner } from "effect/unstable/process";
import { createModelCapabilities } from "@t3tools/shared/model";
import { resolveSpawnCommand } from "@t3tools/shared/shell";

import {
  buildSelectOptionDescriptor,
  buildServerProvider,
  detailFromResult,
  isCommandMissingCause,
  parseGenericCliVersion,
  providerModelsFromSettings,
  spawnAndCollect,
  type ServerProviderDraft,
} from "../providerSnapshot.ts";
import { parseAntigravityUsage } from "../AntigravityUsage.ts";
import {
  ANTIGRAVITY_DEFAULT_MODEL,
  ANTIGRAVITY_SIGNED_OUT_MESSAGE,
  ANTIGRAVITY_DEFAULT_THINKING,
  ANTIGRAVITY_THINKING_OPTION_ID,
  ANTIGRAVITY_THINKING_VALUES,
  makeAntigravityAcpRuntime,
  resolveAntigravityBaseModelId,
  resolveAntigravityBinary,
  stripAntigravityThinkingFromName,
} from "../acp/AntigravityAcpSupport.ts";

const ANTIGRAVITY_PRESENTATION = {
  displayName: "Antigravity",
  badgeLabel: "Gemini",
  showInteractionModeToggle: false,
} as const;
const PROVIDER = ProviderDriverKind.make("antigravity");
const SIGN_IN_HINT = ANTIGRAVITY_SIGNED_OUT_MESSAGE;

const THINKING_LABELS: Readonly<Record<(typeof ANTIGRAVITY_THINKING_VALUES)[number], string>> = {
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Extra",
};

/** Gemini thinking depth, applied by switching to the matching `<model>-<level>` id. */
export function buildAntigravityModelCapabilities(): ModelCapabilities {
  return createModelCapabilities({
    optionDescriptors: [
      buildSelectOptionDescriptor({
        id: ANTIGRAVITY_THINKING_OPTION_ID,
        label: "Thinking",
        description: "How much Gemini thinks before answering.",
        options: ANTIGRAVITY_THINKING_VALUES.map((value) => ({
          value,
          label: THINKING_LABELS[value],
          ...(value === ANTIGRAVITY_DEFAULT_THINKING ? { isDefault: true } : {}),
        })),
      }),
    ],
  });
}

const ANTIGRAVITY_MODEL_CAPABILITIES: ModelCapabilities = buildAntigravityModelCapabilities();

const VERSION_PROBE_TIMEOUT_MS = 4_000;
const ANTIGRAVITY_ACP_MODEL_DISCOVERY_TIMEOUT_MS = 15_000;

const ANTIGRAVITY_BUILT_IN_MODELS: ReadonlyArray<ServerProviderModel> = [
  {
    slug: ANTIGRAVITY_DEFAULT_MODEL,
    name: "Gemini 4 Hydrogen",
    isCustom: false,
    capabilities: ANTIGRAVITY_MODEL_CAPABILITIES,
  },
];

export function buildInitialAntigravityProviderSnapshot(
  antigravitySettings: AntigravitySettings,
): Effect.Effect<ServerProviderDraft> {
  return Effect.gen(function* () {
    const checkedAt = yield* Effect.map(DateTime.now, DateTime.formatIso);
    const models = antigravityModelsFromSettings(antigravitySettings.customModels);

    if (!antigravitySettings.enabled) {
      return buildServerProvider({
        presentation: ANTIGRAVITY_PRESENTATION,
        enabled: false,
        checkedAt,
        models,
        probe: {
          installed: false,
          version: null,
          status: "warning",
          auth: { status: "unknown" },
          message: "Antigravity is disabled in M3 Code settings.",
        },
      });
    }

    return buildServerProvider({
      presentation: ANTIGRAVITY_PRESENTATION,
      enabled: true,
      checkedAt,
      models,
      probe: {
        installed: true,
        version: null,
        status: "warning",
        auth: { status: "unknown" },
        message: "Checking Antigravity CLI availability...",
      },
    });
  });
}

function antigravityModelsFromSettings(
  customModels: ReadonlyArray<string> | undefined,
  builtInModels: ReadonlyArray<ServerProviderModel> = ANTIGRAVITY_BUILT_IN_MODELS,
): ReadonlyArray<ServerProviderModel> {
  return providerModelsFromSettings(
    builtInModels,
    PROVIDER,
    customModels ?? [],
    ANTIGRAVITY_MODEL_CAPABILITIES,
  );
}

function buildAntigravityDiscoveredModelsFromSessionModelState(
  modelState: EffectAcpSchema.SessionModelState | null | undefined,
): ReadonlyArray<ServerProviderModel> {
  if (!modelState || modelState.availableModels.length === 0) {
    return [];
  }
  const seen = new Set<string>();
  return modelState.availableModels
    .map((model): ServerProviderModel | undefined => {
      const slug = resolveAntigravityBaseModelId(model.modelId);
      if (!slug || seen.has(slug)) {
        return undefined;
      }
      seen.add(slug);
      return {
        slug,
        name: stripAntigravityThinkingFromName(model.name) || slug,
        isCustom: false,
        capabilities: ANTIGRAVITY_MODEL_CAPABILITIES,
      };
    })
    .filter((model): model is ServerProviderModel => model !== undefined);
}

const discoverAntigravityModelsViaAcp = (
  antigravitySettings: AntigravitySettings,
  environment: NodeJS.ProcessEnv = process.env,
) =>
  Effect.gen(function* () {
    const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const acp = yield* makeAntigravityAcpRuntime({
      antigravitySettings: antigravitySettings,
      environment,
      childProcessSpawner,
      cwd: process.cwd(),
      clientInfo: { name: "t3-code-provider-probe", version: "0.0.0" },
    });
    const started = yield* acp.start();
    return buildAntigravityDiscoveredModelsFromSessionModelState(started.sessionSetupResult.models);
  }).pipe(Effect.scoped);

const runAntigravityVersionCommand = (
  antigravitySettings: AntigravitySettings,
  environment: NodeJS.ProcessEnv = process.env,
) =>
  Effect.gen(function* () {
    const command = resolveAntigravityBinary(antigravitySettings, environment);
    const spawnCommand = yield* resolveSpawnCommand(command, ["--version"], {
      env: environment,
    });
    return yield* spawnAndCollect(
      command,
      ChildProcess.make(spawnCommand.command, spawnCommand.args, {
        env: environment,
        shell: spawnCommand.shell,
      }),
    );
  });

const USAGE_PROBE_TIMEOUT_MS = 15_000;

/** Plan quota via `agy usage --json`; absent (never an error) if it fails. */
const readAntigravityUsage = (
  antigravitySettings: AntigravitySettings,
  environment: NodeJS.ProcessEnv,
  capturedAt: string,
) =>
  Effect.gen(function* () {
    const command = resolveAntigravityBinary(antigravitySettings, environment);
    const spawnCommand = yield* resolveSpawnCommand(command, ["usage", "--json"], {
      env: environment,
    });
    const result = yield* spawnAndCollect(
      command,
      ChildProcess.make(spawnCommand.command, spawnCommand.args, {
        env: environment,
        shell: spawnCommand.shell,
      }),
    );
    return result.code === 0
      ? parseAntigravityUsage({ stdout: result.stdout, capturedAt })
      : undefined;
  }).pipe(
    Effect.timeoutOption(USAGE_PROBE_TIMEOUT_MS),
    Effect.map(Option.getOrUndefined),
    Effect.orElseSucceed(() => undefined),
  );

export const checkAntigravityProviderStatus = Effect.fn("checkAntigravityProviderStatus")(
  function* (
    antigravitySettings: AntigravitySettings,
    environment: NodeJS.ProcessEnv = process.env,
  ): Effect.fn.Return<ServerProviderDraft, never, ChildProcessSpawner.ChildProcessSpawner> {
    const checkedAt = DateTime.formatIso(yield* DateTime.now);
    const fallbackModels = antigravityModelsFromSettings(antigravitySettings.customModels);

    if (!antigravitySettings.enabled) {
      return buildServerProvider({
        presentation: ANTIGRAVITY_PRESENTATION,
        enabled: false,
        checkedAt,
        models: fallbackModels,
        probe: {
          installed: false,
          version: null,
          status: "warning",
          auth: { status: "unknown" },
          message: "Antigravity is disabled in M3 Code settings.",
        },
      });
    }

    const versionResult = yield* runAntigravityVersionCommand(
      antigravitySettings,
      environment,
    ).pipe(Effect.timeoutOption(VERSION_PROBE_TIMEOUT_MS), Effect.result);

    if (Result.isFailure(versionResult)) {
      const error = versionResult.failure;
      return buildServerProvider({
        presentation: ANTIGRAVITY_PRESENTATION,
        enabled: antigravitySettings.enabled,
        checkedAt,
        models: fallbackModels,
        probe: {
          installed: !isCommandMissingCause(error),
          version: null,
          status: "error",
          auth: { status: "unknown" },
          message: isCommandMissingCause(error)
            ? "Antigravity CLI (`agy`) is not installed. Install it with `irm https://antigravity.google/cli/install.ps1 | iex` (Windows) or `curl -fsSL https://antigravity.google/cli/install.sh | bash`."
            : `Failed to execute Antigravity CLI health check: ${error instanceof Error ? error.message : String(error)}.`,
        },
      });
    }

    if (Option.isNone(versionResult.success)) {
      return buildServerProvider({
        presentation: ANTIGRAVITY_PRESENTATION,
        enabled: antigravitySettings.enabled,
        checkedAt,
        models: fallbackModels,
        probe: {
          installed: true,
          version: null,
          status: "error",
          auth: { status: "unknown" },
          message: "Antigravity CLI is installed but timed out while running `agy --version`.",
        },
      });
    }

    const versionOutput = versionResult.success.value;
    const version = parseGenericCliVersion(`${versionOutput.stdout}\n${versionOutput.stderr}`);
    if (versionOutput.code !== 0) {
      const detail = detailFromResult(versionOutput);
      return buildServerProvider({
        presentation: ANTIGRAVITY_PRESENTATION,
        enabled: antigravitySettings.enabled,
        checkedAt,
        models: fallbackModels,
        probe: {
          installed: true,
          version,
          status: "error",
          auth: { status: "unknown" },
          message: detail
            ? `Antigravity CLI is installed but failed to run. ${detail}`
            : "Antigravity CLI is installed but failed to run.",
        },
      });
    }

    const discoveryExit = yield* discoverAntigravityModelsViaAcp(
      antigravitySettings,
      environment,
    ).pipe(Effect.timeoutOption(ANTIGRAVITY_ACP_MODEL_DISCOVERY_TIMEOUT_MS), Effect.exit);
    if (Exit.isFailure(discoveryExit)) {
      const detail = Cause.pretty(discoveryExit.cause);
      yield* Effect.logWarning("Antigravity ACP model discovery failed", { cause: detail });
      const signedOut =
        /auth(entication)? required|not (signed|logged) in|unauthenticated|login required/i.test(
          detail,
        );
      return buildServerProvider({
        presentation: ANTIGRAVITY_PRESENTATION,
        enabled: antigravitySettings.enabled,
        checkedAt,
        models: fallbackModels,
        probe: {
          installed: true,
          version,
          status: "error",
          auth: { status: signedOut ? "unauthenticated" : "unknown" },
          message: signedOut
            ? SIGN_IN_HINT
            : `Antigravity CLI is installed but ACP startup failed. ${detail}`,
        },
      });
    }
    if (Option.isNone(discoveryExit.value)) {
      yield* Effect.logWarning(
        `Antigravity ACP model discovery timed out after ${ANTIGRAVITY_ACP_MODEL_DISCOVERY_TIMEOUT_MS}ms.`,
      );
      return buildServerProvider({
        presentation: ANTIGRAVITY_PRESENTATION,
        enabled: antigravitySettings.enabled,
        checkedAt,
        models: fallbackModels,
        probe: {
          installed: true,
          version,
          status: "error",
          auth: { status: "unknown" },
          message: `Antigravity CLI is installed but ACP startup timed out after ${ANTIGRAVITY_ACP_MODEL_DISCOVERY_TIMEOUT_MS}ms.`,
        },
      });
    }
    const discoveredModels = discoveryExit.value.value;
    const models =
      discoveredModels.length > 0
        ? antigravityModelsFromSettings(antigravitySettings.customModels, discoveredModels)
        : fallbackModels;
    const usage = yield* readAntigravityUsage(antigravitySettings, environment, checkedAt);

    return buildServerProvider({
      presentation: ANTIGRAVITY_PRESENTATION,
      enabled: antigravitySettings.enabled,
      checkedAt,
      models,
      ...(usage ? { usage } : {}),
      probe: {
        installed: true,
        version,
        status: "ready",
        auth: { status: "authenticated", label: "Google account" },
      },
    });
  },
);
