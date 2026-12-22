import type { ServerProviderModel } from "@t3tools/contracts";
import { createModelCapabilities } from "@t3tools/shared/model";
import { describe, expect, it } from "vite-plus/test";

import {
  mergeDiscoveredClaudeModels,
  parseDiscoveredClaudeModels,
  supportsClaudeXhighEffort,
} from "./ClaudeModelDiscovery.ts";
import { buildBooleanOptionDescriptor, buildSelectOptionDescriptor } from "./providerSnapshot.ts";

const ALL_LEVELS = ["low", "medium", "high", "xhigh", "max"];
const row = (value: string, resolvedModel: string, extra: Record<string, unknown> = {}) => ({
  value,
  resolvedModel,
  displayName: value,
  description: "",
  supportsEffort: true,
  supportedEffortLevels: ALL_LEVELS,
  ...extra,
});
const known = (slug: string, defaultEffort: string, fast: boolean): ServerProviderModel => ({
  slug,
  name: slug,
  isCustom: false,
  capabilities: createModelCapabilities({
    optionDescriptors: [
      buildSelectOptionDescriptor({
        id: "effort",
        label: "Reasoning",
        options: [
          ...ALL_LEVELS.map((value) => ({
            value,
            label: value,
            isDefault: value === defaultEffort,
          })),
          { value: "ultracode", label: "Ultracode" },
          { value: "ultrathink", label: "Ultrathink" },
        ],
        promptInjectedValues: ["ultrathink"],
      }),
      ...(fast ? [buildBooleanOptionDescriptor({ id: "fastMode", label: "Fast Mode" })] : []),
    ],
  }),
});
const KNOWN = [
  known("claude-opus-5-6", "medium", true),
  known("claude-opus-5-5", "medium", false),
  known("claude-sonnet-5-6", "high", false),
];
const optionIds = (model: ServerProviderModel | undefined) =>
  model?.capabilities?.optionDescriptors?.map((descriptor) => descriptor.id);
const effort = (model: ServerProviderModel | undefined) => {
  const found = model?.capabilities?.optionDescriptors?.find(({ id }) => id === "effort");
  return found?.type === "select" ? found : undefined;
};

describe("Claude model discovery", () => {
  it("adds a model this build has never heard of, above the older ones of its family", () => {
    const models = mergeDiscoveredClaudeModels(
      KNOWN,
      parseDiscoveredClaudeModels([
        row("default", "claude-opus-5-7"),
        row("opus", "claude-opus-5-7", { supportsFastMode: true }),
        row("sonnet", "claude-sonnet-6"),
      ]),
    );
    expect(models.map((model) => model.slug)).toEqual([
      "claude-opus-5-7",
      "claude-opus-5-6",
      "claude-opus-5-5",
      "claude-sonnet-6",
      "claude-sonnet-5-6",
    ]);
    expect(models[0]).toMatchObject({ name: "Claude Opus 5.7", isCustom: false });
    expect(optionIds(models[0])).toEqual(["effort", "fastMode"]);
    // Defaults and M3-only modes come from the family.
    expect(effort(models[0])).toMatchObject({
      currentValue: "medium",
      promptInjectedValues: ["ultrathink"],
    });
    expect(effort(models[0])?.options.map((option) => option.id)).toEqual([
      ...ALL_LEVELS,
      "ultracode",
      "ultrathink",
    ]);
    expect(models[3]?.name).toBe("Claude Sonnet 6");
    expect(effort(models[3])?.currentValue).toBe("high");
  });

  it("lets Claude Code decide fast mode for known models and removes nothing", () => {
    const models = mergeDiscoveredClaudeModels(
      KNOWN,
      parseDiscoveredClaudeModels([
        row("opus", "claude-opus-5-6"),
        row("claude-opus-5-5", "claude-opus-5-5", { supportsFastMode: true }),
      ]),
    );
    expect(models.map((model) => model.slug)).toEqual(KNOWN.map((model) => model.slug));
    expect(optionIds(models[0])).toEqual(["effort"]);
    expect(optionIds(models[1])).toEqual(["effort", "fastMode"]);
  });

  it("only offers the effort levels a model reports", () => {
    const [limited, none] = mergeDiscoveredClaudeModels(
      [],
      parseDiscoveredClaudeModels([
        row("saga", "claude-saga-1", { supportedEffortLevels: ["low", "medium"] }),
        { value: "claude-tiny-1", resolvedModel: "claude-tiny-1", displayName: "Tiny 1" },
      ]),
    );
    expect(effort(limited)?.options.map((option) => option.id)).toEqual(["low", "medium"]);
    expect(optionIds(none)).toEqual([]);
  });

  it("folds dated and 1M spellings into one entry and survives junk", () => {
    expect(
      parseDiscoveredClaudeModels([
        row("claude-haiku-4-5-20251001", "claude-haiku-4-5-20251001"),
        row("opus[1m]", "claude-opus-5-7[1m]"),
        row("opus", "claude-opus-5-7"),
        null,
        { value: 3 },
        { value: "third-party" },
      ]).map((model) => model.slug),
    ).toEqual(["claude-haiku-4-5", "claude-opus-5-7"]);
    expect(parseDiscoveredClaudeModels(undefined)).toEqual([]);
  });

  it("knows Extra High from the version, so future models are not downgraded", () => {
    for (const slug of ["claude-opus-4-8", "claude-fable-5-1", "claude-opus-5-7", "claude-saga-1"])
      expect([slug, supportsClaudeXhighEffort(slug)]).toEqual([slug, true]);
    for (const slug of ["claude-opus-4-7", "claude-sonnet-4-6", "gpt-6", undefined])
      expect(supportsClaudeXhighEffort(slug)).toBe(false);
  });
});
