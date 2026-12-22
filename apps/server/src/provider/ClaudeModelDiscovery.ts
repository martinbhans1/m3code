/**
 * Turn the model list Claude Code reports about itself into picker entries, so
 * a model released after this build shows up without an M3 Code update.
 *
 * Claude Code says which models exist, which effort levels each takes and
 * whether it has fast mode. It does not say which effort is the default or
 * which M3-only modes (ultracode, ultrathink) make sense, so those are taken
 * from the newest model of the same family that this build knows about.
 */
import {
  type ModelCapabilities,
  ProviderDriverKind,
  type ServerProviderModel,
} from "@t3tools/contracts";
import { createModelCapabilities, normalizeModelSlug } from "@t3tools/shared/model";

import { buildBooleanOptionDescriptor, buildSelectOptionDescriptor } from "./providerSnapshot.ts";

const PROVIDER = ProviderDriverKind.make("claudeAgent");

export interface DiscoveredClaudeModel {
  readonly slug: string;
  readonly name: string;
  readonly effortLevels: ReadonlyArray<string>;
  readonly fastMode: boolean;
}

const EFFORT_LEVELS = [
  { value: "low", label: "Low" },
  { value: "medium", label: "Medium" },
  { value: "high", label: "High" },
  { value: "xhigh", label: "Extra High" },
  { value: "max", label: "Max" },
] as const;

/** Family and version of slugs like "claude-opus-5-6" or "claude-opus-5". */
export function parseClaudeModelSlug(
  slug: string | null | undefined,
): { readonly family: string; readonly major: number; readonly minor: number } | undefined {
  const match = /^claude-([a-z]+)-(\d{1,2})(?:-(\d{1,2}))?(?:-\d{8})?$/.exec(slug ?? "");
  if (!match) return undefined;
  return { family: match[1]!, major: Number(match[2]), minor: Number(match[3] ?? 0) };
}

/**
 * Every Claude model from 4.8 on takes Extra High; older ones get Max. Only the
 * original families have versions older than that, so a new family has it too.
 */
export function supportsClaudeXhighEffort(slug: string | null | undefined): boolean {
  const parsed = parseClaudeModelSlug(slug);
  if (parsed === undefined) return false;
  if (!["opus", "sonnet", "haiku"].includes(parsed.family)) return true;
  return parsed.major > 4 || (parsed.major === 4 && parsed.minor >= 8);
}

function modelName(slug: string, displayName: string): string {
  const parsed = parseClaudeModelSlug(slug);
  if (!parsed) return displayName;
  const family = parsed.family[0]!.toUpperCase() + parsed.family.slice(1);
  return `Claude ${family} ${parsed.major}${parsed.minor > 0 ? `.${parsed.minor}` : ""}`;
}

/**
 * Read `models` off the initialization result. Typed as unknown because the
 * CLI is updated independently of the SDK this build was compiled against.
 */
export function parseDiscoveredClaudeModels(raw: unknown): ReadonlyArray<DiscoveredClaudeModel> {
  if (!Array.isArray(raw)) return [];
  const bySlug = new Map<string, DiscoveredClaudeModel>();
  for (const entry of raw as ReadonlyArray<Record<string, unknown> | null>) {
    // "default" only repeats another row.
    if (typeof entry !== "object" || entry === null || entry.value === "default") continue;
    // Rows are keyed by alias ("opus"); `resolvedModel` is the real model.
    const id = typeof entry.resolvedModel === "string" ? entry.resolvedModel : entry.value;
    if (typeof id !== "string") continue;
    const slug = normalizeModelSlug(id.trim().replace(/\[1m\]$/i, ""), PROVIDER);
    if (!slug?.startsWith("claude-") || bySlug.has(slug)) continue;
    bySlug.set(slug, {
      slug,
      name: modelName(slug, typeof entry.displayName === "string" ? entry.displayName : slug),
      effortLevels:
        entry.supportsEffort === true && Array.isArray(entry.supportedEffortLevels)
          ? entry.supportedEffortLevels.filter((level) => typeof level === "string")
          : [],
      fastMode: entry.supportsFastMode === true,
    });
  }
  return [...bySlug.values()];
}

const FAST_MODE = buildBooleanOptionDescriptor({ id: "fastMode", label: "Fast Mode" });

function withFastMode(capabilities: ModelCapabilities, fastMode: boolean): ModelCapabilities {
  const descriptors = capabilities.optionDescriptors ?? [];
  if (descriptors.some((descriptor) => descriptor.id === "fastMode") === fastMode) {
    return capabilities;
  }
  return createModelCapabilities({
    optionDescriptors: fastMode
      ? [...descriptors, FAST_MODE]
      : descriptors.filter((descriptor) => descriptor.id !== "fastMode"),
  });
}

function capabilitiesFor(
  model: DiscoveredClaudeModel,
  relative: ServerProviderModel | undefined,
): ModelCapabilities {
  const levels = EFFORT_LEVELS.filter((level) => model.effortLevels.includes(level.value));
  if (levels.length === 0) {
    return withFastMode(createModelCapabilities({ optionDescriptors: [] }), model.fastMode);
  }
  const relativeEffort = relative?.capabilities?.optionDescriptors?.find(
    (descriptor) => descriptor.type === "select" && descriptor.id === "effort",
  );
  const relativeOptions = relativeEffort?.type === "select" ? relativeEffort.options : [];
  const preferredDefault = relativeOptions.find((option) => option.isDefault)?.id ?? "medium";
  const extras = relativeOptions
    .filter((option) => !EFFORT_LEVELS.some((level) => level.value === option.id))
    // Ultracode runs at Extra High, so it needs that level.
    .filter((option) => option.id !== "ultracode" || model.effortLevels.includes("xhigh"))
    .map((option) => ({ value: option.id, label: option.label }));
  return withFastMode(
    createModelCapabilities({
      optionDescriptors: [
        buildSelectOptionDescriptor({
          id: "effort",
          label: "Reasoning",
          options: [
            ...levels.map((level) => ({
              ...level,
              ...(level.value === preferredDefault ? { isDefault: true } : {}),
            })),
            ...extras,
          ],
          ...(extras.some((option) => option.value === "ultrathink")
            ? { promptInjectedValues: ["ultrathink"] }
            : {}),
        }),
      ],
    }),
    model.fastMode,
  );
}

/**
 * Combine this build's models with the ones Claude Code reports. Known models
 * keep their entry apart from fast mode, which Claude Code decides. Unknown
 * ones slot in above the older models of their family. Nothing is removed:
 * the report omits some models that existing conversations still run on.
 */
export function mergeDiscoveredClaudeModels(
  known: ReadonlyArray<ServerProviderModel>,
  discovered: ReadonlyArray<DiscoveredClaudeModel>,
): ReadonlyArray<ServerProviderModel> {
  const reported = new Map(discovered.map((model) => [model.slug, model] as const));
  const merged = known.map((model) => {
    const report = reported.get(model.slug);
    return report && model.capabilities
      ? { ...model, capabilities: withFastMode(model.capabilities, report.fastMode) }
      : model;
  });

  for (const model of discovered) {
    if (merged.some((candidate) => candidate.slug === model.slug)) continue;
    const version = parseClaudeModelSlug(model.slug);
    const isRelative = (candidate: ServerProviderModel) =>
      version !== undefined && parseClaudeModelSlug(candidate.slug)?.family === version.family;
    const entry: ServerProviderModel = {
      slug: model.slug,
      name: model.name,
      isCustom: false,
      capabilities: capabilitiesFor(model, known.find(isRelative)),
    };
    const olderIndex = merged.findIndex((candidate) => {
      const other = parseClaudeModelSlug(candidate.slug);
      return (
        version !== undefined &&
        other?.family === version.family &&
        (other.major < version.major ||
          (other.major === version.major && other.minor < version.minor))
      );
    });
    merged.splice(olderIndex === -1 ? merged.length : olderIndex, 0, entry);
  }
  return merged;
}

/**
 * What to assume about a Claude model nothing has described yet, which happens
 * when a conversation resumes before the first report after a restart. It
 * accepts an effort the user already chose and picks none itself.
 */
export const UNDESCRIBED_CLAUDE_CAPABILITIES: ModelCapabilities = createModelCapabilities({
  optionDescriptors: [
    buildSelectOptionDescriptor({
      id: "effort",
      label: "Reasoning",
      options: [...EFFORT_LEVELS, { value: "ultracode", label: "Ultracode" }],
    }),
  ],
});
