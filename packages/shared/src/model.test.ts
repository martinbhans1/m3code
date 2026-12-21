import { describe, expect, it } from "vite-plus/test";
import {
  DEFAULT_MODEL,
  ProviderDriverKind,
  ProviderInstanceId,
  type ModelCapabilities,
} from "@t3tools/contracts";

import {
  applyClaudePromptEffortPrefix,
  buildProviderOptionSelectionsFromDescriptors,
  createModelCapabilities,
  createModelSelection,
  formatModelIdLabel,
  getModelSelectionBooleanOptionValue,
  getModelSelectionStringOptionValue,
  getProviderOptionDescriptors,
  getProviderOptionBooleanSelectionValue,
  getProviderOptionStringSelectionValue,
  isClaudeUltrathinkPrompt,
  normalizeModelSlug,
  resolveModelSlugForProvider,
  resolveSelectableModel,
  trimOrNull,
} from "./model.ts";

const codexCaps: ModelCapabilities = createModelCapabilities({
  optionDescriptors: [
    {
      id: "reasoningEffort",
      label: "Reasoning",
      type: "select",
      options: [
        { id: "xhigh", label: "Extra High" },
        { id: "high", label: "High", isDefault: true },
      ],
      currentValue: "high",
    },
    {
      id: "fastMode",
      label: "Fast Mode",
      type: "boolean",
    },
  ],
});

const claudeCaps: ModelCapabilities = createModelCapabilities({
  optionDescriptors: [
    {
      id: "effort",
      label: "Reasoning",
      type: "select",
      options: [
        { id: "medium", label: "Medium" },
        { id: "high", label: "High", isDefault: true },
        { id: "ultrathink", label: "Ultrathink" },
      ],
      currentValue: "high",
      promptInjectedValues: ["ultrathink"],
    },
    {
      id: "contextWindow",
      label: "Context Window",
      type: "select",
      options: [
        { id: "200k", label: "200k" },
        { id: "1m", label: "1M", isDefault: true },
      ],
      currentValue: "1m",
    },
  ],
});

describe("normalizeModelSlug", () => {
  it("resolves Haiku 5.5 aliases without rewriting pinned older models", () => {
    const claude = ProviderDriverKind.make("claudeAgent");
    for (const alias of ["haiku", "haiku-5.5", "haiku-5-5", "claude-haiku-5.5"]) {
      expect(normalizeModelSlug(alias, claude)).toBe("claude-haiku-5-5");
    }
    expect(normalizeModelSlug("haiku-4.5", claude)).toBe("claude-haiku-4-5");
    expect(normalizeModelSlug("claude-haiku-4-5-20251001", claude)).toBe("claude-haiku-4-5");
  });
  it("resolves Opus 5.6 and Sonnet 5.6 aliases", () => {
    const claude = ProviderDriverKind.make("claudeAgent");
    for (const alias of ["opus", "opus-5.6", "opus-5-6", "claude-opus-5.6"]) {
      expect(normalizeModelSlug(alias, claude)).toBe("claude-opus-5-6");
    }
    for (const alias of ["sonnet", "sonnet-5.6", "sonnet-5-6", "claude-sonnet-5.6"]) {
      expect(normalizeModelSlug(alias, claude)).toBe("claude-sonnet-5-6");
    }
  });
  it("resolves Opus 5.5 aliases without rewriting pinned older models", () => {
    const claude = ProviderDriverKind.make("claudeAgent");
    for (const alias of ["opus-5.5", "opus-5-5", "claude-opus-5.5"]) {
      expect(normalizeModelSlug(alias, claude)).toBe("claude-opus-5-5");
    }
    expect(normalizeModelSlug("claude-opus-5", claude)).toBe("claude-opus-5");
    expect(normalizeModelSlug("opus-4.8", claude)).toBe("claude-opus-4-8");
  });

  it("resolves Fable 5.2 aliases without rewriting pinned older Fables", () => {
    const claude = ProviderDriverKind.make("claudeAgent");
    for (const alias of ["fable", "fable-5.2", "fable-5-2", "claude-fable-5.2"]) {
      expect(normalizeModelSlug(alias, claude)).toBe("claude-fable-5-2");
    }
    expect(normalizeModelSlug("claude-fable-5", claude)).toBe("claude-fable-5");
  });

  it("maps known aliases to canonical slugs", () => {
    const claude = ProviderDriverKind.make("claudeAgent");
    expect(normalizeModelSlug("gpt-5-codex")).toBe(DEFAULT_MODEL);
    expect(normalizeModelSlug("5.3")).toBe("gpt-5.3-codex");
    expect(normalizeModelSlug("sonnet", claude)).toBe("claude-sonnet-5-6");
  });

  it("resolves Sonnet 5.5 aliases without rewriting pinned older models", () => {
    const claude = ProviderDriverKind.make("claudeAgent");
    for (const alias of ["sonnet-5.5", "sonnet-5-5", "claude-sonnet-5.5"]) {
      expect(normalizeModelSlug(alias, claude)).toBe("claude-sonnet-5-5");
    }
    expect(normalizeModelSlug("claude-sonnet-5", claude)).toBe("claude-sonnet-5");
    expect(normalizeModelSlug("sonnet-4.6", claude)).toBe("claude-sonnet-4-6");
  });

  it("returns null for empty or missing values", () => {
    expect(normalizeModelSlug("")).toBeNull();
    expect(normalizeModelSlug("   ")).toBeNull();
    expect(normalizeModelSlug(null)).toBeNull();
    expect(normalizeModelSlug(undefined)).toBeNull();
  });
});

describe("resolveModelSlugForProvider", () => {
  it("returns defaults when the model is missing", () => {
    expect(resolveModelSlugForProvider(ProviderDriverKind.make("codex"), undefined)).toBe(
      DEFAULT_MODEL,
    );
    expect(resolveModelSlugForProvider(ProviderDriverKind.make("ollama"), undefined)).toBe(
      DEFAULT_MODEL,
    );
    expect(resolveModelSlugForProvider(ProviderDriverKind.make("grok"), undefined)).toBe(
      "grok-build",
    );
  });

  it("preserves normalized unknown models", () => {
    expect(
      resolveModelSlugForProvider(ProviderDriverKind.make("codex"), "custom/internal-model"),
    ).toBe("custom/internal-model");
  });
});

describe("resolveSelectableModel", () => {
  it("resolves exact slugs, labels, and aliases", () => {
    const options = [
      { slug: "gpt-5.3-codex", name: "GPT-5.3 Codex" },
      { slug: "claude-sonnet-5-6", name: "Claude Sonnet 5.6" },
    ];
    expect(resolveSelectableModel(ProviderDriverKind.make("codex"), "gpt-5.3-codex", options)).toBe(
      "gpt-5.3-codex",
    );
    expect(resolveSelectableModel(ProviderDriverKind.make("codex"), "gpt-5.3 codex", options)).toBe(
      "gpt-5.3-codex",
    );
    expect(resolveSelectableModel(ProviderDriverKind.make("claudeAgent"), "sonnet", options)).toBe(
      "claude-sonnet-5-6",
    );
  });
});

describe("misc helpers", () => {
  it("detects ultrathink prompts", () => {
    expect(isClaudeUltrathinkPrompt("Please ultrathink about this")).toBe(true);
    expect(isClaudeUltrathinkPrompt("Ultrathink:\nInvestigate")).toBe(true);
    expect(isClaudeUltrathinkPrompt("Investigate")).toBe(false);
  });

  it("prefixes ultrathink prompts once", () => {
    expect(applyClaudePromptEffortPrefix("Investigate", "ultrathink")).toBe(
      "Ultrathink:\nInvestigate",
    );
    expect(applyClaudePromptEffortPrefix("Ultrathink:\nInvestigate", "ultrathink")).toBe(
      "Ultrathink:\nInvestigate",
    );
    expect(applyClaudePromptEffortPrefix("/compact", "ultrathink")).toBe("/compact");
    expect(applyClaudePromptEffortPrefix(" /compact keep the plan", "ultrathink")).toBe(
      "/compact keep the plan",
    );
    expect(applyClaudePromptEffortPrefix("/plugin:run now", "ultrathink")).toBe("/plugin:run now");
    // A path is not a slash command.
    expect(applyClaudePromptEffortPrefix("/Users/me/app.ts is broken", "ultrathink")).toBe(
      "Ultrathink:\n/Users/me/app.ts is broken",
    );
    expect(applyClaudePromptEffortPrefix("/ why", "ultrathink")).toBe("Ultrathink:\n/ why");
  });

  it("trims strings to null", () => {
    expect(trimOrNull("  hi  ")).toBe("hi");
    expect(trimOrNull("   ")).toBeNull();
  });
});

describe("descriptor helpers", () => {
  it("applies selection values to capability descriptors", () => {
    expect(
      getProviderOptionDescriptors({
        caps: claudeCaps,
        selections: [
          { id: "effort", value: "medium" },
          { id: "contextWindow", value: "200k" },
        ],
      }),
    ).toEqual([
      {
        id: "effort",
        label: "Reasoning",
        type: "select",
        options: [
          { id: "medium", label: "Medium" },
          { id: "high", label: "High", isDefault: true },
          { id: "ultrathink", label: "Ultrathink" },
        ],
        currentValue: "medium",
        promptInjectedValues: ["ultrathink"],
      },
      {
        id: "contextWindow",
        label: "Context Window",
        type: "select",
        options: [
          { id: "200k", label: "200k" },
          { id: "1m", label: "1M", isDefault: true },
        ],
        currentValue: "200k",
      },
    ]);
  });

  it("builds wire-format option selections from descriptors", () => {
    const descriptors = getProviderOptionDescriptors({
      caps: codexCaps,
      selections: [
        { id: "reasoningEffort", value: "high" },
        { id: "fastMode", value: true },
      ],
    });

    expect(buildProviderOptionSelectionsFromDescriptors(descriptors)).toEqual([
      { id: "reasoningEffort", value: "high" },
      { id: "fastMode", value: true },
    ]);
  });

  it("stores option selection arrays in model selections", () => {
    expect(
      createModelSelection(ProviderInstanceId.make("codex"), "gpt-5.4", [
        { id: "reasoningEffort", value: "high" },
        { id: "fastMode", value: true },
      ]),
    ).toEqual({
      instanceId: "codex",
      model: "gpt-5.4",
      options: [
        { id: "reasoningEffort", value: "high" },
        { id: "fastMode", value: true },
      ],
    });
  });

  it("reads typed option selection values", () => {
    const selection = createModelSelection(ProviderInstanceId.make("codex"), "gpt-5.4", [
      { id: "reasoningEffort", value: "high" },
      { id: "fastMode", value: true },
    ]);

    expect(getProviderOptionStringSelectionValue(selection.options, "reasoningEffort")).toBe(
      "high",
    );
    expect(getProviderOptionStringSelectionValue(selection.options, "fastMode")).toBeUndefined();
    expect(getProviderOptionBooleanSelectionValue(selection.options, "fastMode")).toBe(true);
    expect(
      getProviderOptionBooleanSelectionValue(selection.options, "reasoningEffort"),
    ).toBeUndefined();
    expect(getModelSelectionStringOptionValue(selection, "reasoningEffort")).toBe("high");
    expect(getModelSelectionBooleanOptionValue(selection, "fastMode")).toBe(true);
  });
});

describe("formatModelIdLabel", () => {
  it.each([
    ["claude-opus-5-5", "Opus 5.5"],
    ["claude-sonnet-4-5-20250929", "Sonnet 4.5"],
    ["claude-haiku-4-5", "Haiku 4.5"],
    ["claude-fable-5-2", "Fable 5.2"],
    ["claude-opus-4-20250514", "Opus 4"],
    ["claude-3-5-sonnet-20241022", "Sonnet 3.5"],
    ["claude-3-haiku-20240307", "Haiku 3"],
    ["claude-opus-5-5[1m]", "Opus 5.5 (1M)"],
    ["gpt-5.2-codex", "GPT-5.2 Codex"],
    ["gpt-5.1-codex-mini", "GPT-5.1 Codex Mini"],
    ["gpt-5", "GPT-5"],
    ["grok-code-fast-1", "grok-code-fast-1"],
    ["  some/custom-model  ", "some/custom-model"],
  ])("labels %s as %s", (id, label) => {
    expect(formatModelIdLabel(id)).toBe(label);
  });
});
