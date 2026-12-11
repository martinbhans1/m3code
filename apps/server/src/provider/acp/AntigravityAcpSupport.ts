// @effect-diagnostics nodeBuiltinImport:off
/**
 * Antigravity (Google `agy` CLI) over ACP.
 *
 * `agy acp` is a stock Agent Client Protocol stdio server. It reuses the
 * Google sign-in cached by the Antigravity app / an interactive `agy` run, so
 * no credentials pass through M3 Code. Models arrive from `session/new` with
 * the thinking level baked into the id (`gemini-4-hydrogen-high`); M3 Code
 * shows one model per base id and a separate Thinking picker, then recombines
 * them when it calls `session/set_model`.
 *
 * @module provider/acp/AntigravityAcpSupport
 */
import * as NodeFs from "node:fs";
import * as NodePath from "node:path";

import {
  type AntigravitySettings,
  type ProviderOptionSelection,
  ProviderDriverKind,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";
import { ChildProcessSpawner } from "effect/unstable/process";
import * as EffectAcpErrors from "effect-acp/errors";
import type * as EffectAcpSchema from "effect-acp/schema";
import { getProviderOptionStringSelectionValue, normalizeModelSlug } from "@t3tools/shared/model";

import {
  AcpSessionRuntime,
  type AcpSessionRuntimeOptions,
  type AcpSessionRuntimeShape,
  type AcpSpawnInput,
} from "./AcpSessionRuntime.ts";

const ANTIGRAVITY_DRIVER_KIND = ProviderDriverKind.make("antigravity");
const GEMINI_API_KEY_ENV = "GEMINI_API_KEY";
const AUTH_METHOD_GOOGLE = "oauth-personal";
const AUTH_METHOD_API_KEY = "gemini-api-key";
export const ANTIGRAVITY_DEFAULT_MODEL = "gemini-4-hydrogen";

/** Option id advertised in Antigravity model capabilities. */
export const ANTIGRAVITY_THINKING_OPTION_ID = "reasoningEffort";
export const ANTIGRAVITY_THINKING_VALUES = ["low", "medium", "high", "xhigh"] as const;
export type AntigravityThinkingLevel = (typeof ANTIGRAVITY_THINKING_VALUES)[number];
export const ANTIGRAVITY_DEFAULT_THINKING: AntigravityThinkingLevel = "high";

const THINKING_SUFFIX = /-(low|medium|high|xhigh)$/;
const THINKING_NAME_SUFFIX = /\s*\((low|medium|high|xhigh|extra)\)\s*$/i;

type AntigravityRuntimeSettings = Pick<AntigravitySettings, "binaryPath">;

export function isAntigravityThinkingLevel(
  value: string | null | undefined,
): value is AntigravityThinkingLevel {
  return value === "low" || value === "medium" || value === "high" || value === "xhigh";
}

export function resolveAntigravityThinkingLevel(
  selections: ReadonlyArray<ProviderOptionSelection> | null | undefined,
): AntigravityThinkingLevel {
  const raw = getProviderOptionStringSelectionValue(selections, ANTIGRAVITY_THINKING_OPTION_ID)
    ?.trim()
    .toLowerCase();
  return isAntigravityThinkingLevel(raw) ? raw : ANTIGRAVITY_DEFAULT_THINKING;
}

/**
 * The installer drops `agy` in a per-user folder and only adds it to PATH for
 * terminals opened afterwards, so an already-running M3 Code would not find a
 * bare `agy`. Fall back to the standard install location when it exists.
 */
export function resolveAntigravityBinary(
  settings: AntigravityRuntimeSettings | null | undefined,
  environment: NodeJS.ProcessEnv = process.env,
): string {
  const configured = settings?.binaryPath?.trim();
  if (configured && configured !== "agy") return configured;
  // Windows installs to %LOCALAPPDATA%\agy\bin, macOS/Linux to ~/.local/bin.
  const candidates: Array<string> = [];
  const localAppData = environment.LOCALAPPDATA ?? process.env.LOCALAPPDATA;
  if (localAppData) candidates.push(NodePath.join(localAppData, "agy", "bin", "agy.exe"));
  const home = environment.HOME ?? process.env.HOME;
  if (home) candidates.push(NodePath.join(home, ".local", "bin", "agy"));
  for (const candidate of candidates) {
    try {
      if (NodeFs.statSync(candidate).isFile()) return candidate;
    } catch {
      // not installed there
    }
  }
  return "agy";
}

export function buildAntigravityAcpSpawnInput(
  settings: AntigravityRuntimeSettings | null | undefined,
  cwd: string,
  environment?: NodeJS.ProcessEnv,
): AcpSpawnInput {
  return {
    command: resolveAntigravityBinary(settings, environment),
    args: ["acp"],
    cwd,
    ...(environment ? { env: environment } : {}),
  };
}

function resolveAntigravityAuthMethodId(environment: NodeJS.ProcessEnv | undefined): string {
  return environment?.[GEMINI_API_KEY_ENV]?.trim() ? AUTH_METHOD_API_KEY : AUTH_METHOD_GOOGLE;
}

interface AntigravityAcpRuntimeInput extends Omit<
  AcpSessionRuntimeOptions,
  "authMethodId" | "clientCapabilities" | "spawn"
> {
  readonly childProcessSpawner: ChildProcessSpawner.ChildProcessSpawner["Service"];
  readonly antigravitySettings: AntigravityRuntimeSettings | null | undefined;
  readonly environment?: NodeJS.ProcessEnv;
}

export const makeAntigravityAcpRuntime = (
  input: AntigravityAcpRuntimeInput,
): Effect.Effect<AcpSessionRuntimeShape, EffectAcpErrors.AcpError, Scope.Scope> =>
  Effect.gen(function* () {
    const acpContext = yield* Layer.build(
      AcpSessionRuntime.layer({
        ...input,
        spawn: buildAntigravityAcpSpawnInput(
          input.antigravitySettings,
          input.cwd,
          input.environment,
        ),
        authMethodId: resolveAntigravityAuthMethodId(input.environment),
      }).pipe(
        Layer.provide(
          Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, input.childProcessSpawner),
        ),
      ),
    );
    return yield* Effect.service(AcpSessionRuntime).pipe(Effect.provide(acpContext));
  });

/** `gemini-4-hydrogen-high` -> `gemini-4-hydrogen`. Ids without a level pass through. */
export function resolveAntigravityBaseModelId(model: string | null | undefined): string {
  const trimmed = model?.trim();
  const base = trimmed && trimmed.length > 0 ? trimmed : ANTIGRAVITY_DEFAULT_MODEL;
  const normalized = normalizeModelSlug(base, ANTIGRAVITY_DRIVER_KIND) ?? ANTIGRAVITY_DEFAULT_MODEL;
  return normalized.replace(THINKING_SUFFIX, "");
}

/** `Gemini 4 Hydrogen (High)` -> `Gemini 4 Hydrogen`. */
export function stripAntigravityThinkingFromName(name: string): string {
  return name.replace(THINKING_NAME_SUFFIX, "").trim();
}

/** Recombine base model + thinking level into the id the CLI advertised. */
export function resolveAntigravityAcpModelId(input: {
  readonly baseModelId: string;
  readonly thinking: AntigravityThinkingLevel;
  readonly availableModelIds: ReadonlyArray<string>;
}): string {
  const withLevel = `${input.baseModelId}-${input.thinking}`;
  if (input.availableModelIds.length === 0) return withLevel;
  if (input.availableModelIds.includes(withLevel)) return withLevel;
  if (input.availableModelIds.includes(input.baseModelId)) return input.baseModelId;
  const sameBase = input.availableModelIds.find(
    (id) => id.replace(THINKING_SUFFIX, "") === input.baseModelId,
  );
  return sameBase ?? withLevel;
}

export function availableAntigravityModelIds(
  sessionSetupResult:
    | EffectAcpSchema.LoadSessionResponse
    | EffectAcpSchema.NewSessionResponse
    | EffectAcpSchema.ResumeSessionResponse,
): ReadonlyArray<string> {
  return sessionSetupResult.models?.availableModels.map((model) => model.modelId) ?? [];
}

export function currentAntigravityModelIdFromSessionSetup(
  sessionSetupResult:
    | EffectAcpSchema.LoadSessionResponse
    | EffectAcpSchema.NewSessionResponse
    | EffectAcpSchema.ResumeSessionResponse,
): string | undefined {
  return sessionSetupResult.models?.currentModelId?.trim() || undefined;
}

export function applyAntigravityAcpModelSelection<E>(input: {
  readonly runtime: Pick<AcpSessionRuntimeShape, "setSessionModel">;
  readonly currentModelId: string | undefined;
  readonly requestedModelId: string | undefined;
  readonly mapError: (cause: EffectAcpErrors.AcpError) => E;
}): Effect.Effect<string | undefined, E> {
  if (input.requestedModelId === undefined || input.requestedModelId === input.currentModelId) {
    return Effect.succeed(input.currentModelId);
  }
  return input.runtime
    .setSessionModel(input.requestedModelId)
    .pipe(Effect.mapError(input.mapError), Effect.as(input.requestedModelId));
}
