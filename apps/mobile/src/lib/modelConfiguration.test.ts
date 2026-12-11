import { describe, expect, it } from "vite-plus/test";
import {
  ProviderInstanceId,
  type ModelSelection,
  type ProviderOptionDescriptor,
  type ServerConfig,
} from "@t3tools/contracts";
import {
  modelChangeDisabledReason,
  modelConfigurationActions,
  modelConfigurationLabel,
  modelOptionAction,
  modelOptionDescriptors,
  setModelOption,
  switchModelSelection,
} from "./modelConfiguration";

const codexEffort: ProviderOptionDescriptor = {
  id: "reasoningEffort",
  label: "Reasoning",
  type: "select",
  currentValue: "low",
  options: [
    { id: "low", label: "Low", isDefault: true },
    { id: "medium", label: "Medium" },
    { id: "high", label: "High" },
  ],
};
const claudeEffort: ProviderOptionDescriptor = {
  id: "effort",
  label: "Reasoning",
  type: "select",
  currentValue: "medium",
  promptInjectedValues: ["ultrathink"],
  options: [
    { id: "low", label: "Low" },
    { id: "medium", label: "Medium", isDefault: true },
    { id: "high", label: "High" },
    { id: "ultracode", label: "Ultra Code" },
    { id: "ultrathink", label: "Ultra Think" },
  ],
};
const providers = [
  {
    instanceId: "codex",
    driver: "codex",
    models: [{ slug: "gpt-6.1-sol", capabilities: { optionDescriptors: [codexEffort] } }],
  },
  ...["claude-5x", "claude-20x", "claude-other"].map((instanceId) => ({
    instanceId,
    driver: "claudeAgent",
    continuation: { groupKey: instanceId === "claude-other" ? "other" : "claude" },
    models: [
      {
        slug: "claude-opus-5-5",
        capabilities: {
          optionDescriptors: [
            claudeEffort,
            { id: "fastMode", label: "Fast", type: "boolean", currentValue: false },
          ],
        },
      },
    ],
  })),
];
const config = { providers } as unknown as ServerConfig;
function select(instanceId: string): ModelSelection {
  return {
    instanceId: ProviderInstanceId.make(instanceId),
    model: instanceId === "codex" ? "gpt-6.1-sol" : "claude-opus-5-5",
  };
}
function choose(selection: ModelSelection, value: string) {
  const descriptors = modelOptionDescriptors(config, selection);
  const action = modelConfigurationActions(descriptors)[0]?.subactions.find(
    (entry) => entry.title === value,
  );
  expect(action).toBeDefined();
  const option = modelOptionAction(descriptors, action!.id)!;
  return setModelOption(selection, descriptors, option.id, option.value);
}

describe("mobile model configuration", () => {
  it("shows Codex's real default and sends a changed reasoningEffort under its own option id", () => {
    const selection = select("codex");
    expect(modelConfigurationLabel(modelOptionDescriptors(config, selection))).toBe("Low");
    const changed = choose(selection, "High");
    expect(changed.options).toEqual([{ id: "reasoningEffort", value: "high" }]);
    expect(modelConfigurationLabel(modelOptionDescriptors(config, changed))).toBe("High");
    expect(
      modelConfigurationActions(modelOptionDescriptors(config, changed))[0]?.subactions,
    ).toEqual([
      { id: "model-option:0:0", title: "Low (default)", state: undefined },
      { id: "model-option:0:1", title: "Medium", state: undefined },
      { id: "model-option:0:2", title: "High", state: "on" },
    ]);
  });

  it("offers Claude's advertised choices and keeps prompt-injected effort visibly selected", () => {
    const selection = select("claude-20x");
    const descriptors = modelOptionDescriptors(config, selection);
    expect(modelConfigurationLabel(descriptors)).toBe("Medium");
    expect(
      modelConfigurationActions(descriptors)[0]?.subactions.map((action) => action.title),
    ).toEqual(["Low", "Medium (default)", "High", "Ultra Code", "Ultra Think"]);
    const changed = choose(selection, "Ultra Think");
    expect(changed.options).toEqual([{ id: "effort", value: "ultrathink" }]);
    expect(modelConfigurationLabel(modelOptionDescriptors(config, changed))).toBe("Ultra Think");
  });

  it("preserves unrelated options, replaces rather than duplicates a choice, and rejects unsupported values", () => {
    const original = { ...select("claude-20x"), options: [{ id: "fastMode", value: true }] };
    const changed = choose(choose(original, "High"), "Low");
    expect(changed.options).toEqual([
      { id: "fastMode", value: true },
      { id: "effort", value: "low" },
    ]);
    expect(
      setModelOption(changed, modelOptionDescriptors(config, changed), "effort", "invalid"),
    ).toBe(changed);
    expect(
      setModelOption(changed, modelOptionDescriptors(config, changed), "fastMode", "true"),
    ).toBe(changed);
  });

  it("changes Claude account and carries compatible effort and fast mode through to the next turn", () => {
    const current = {
      ...choose(select("claude-20x"), "Ultra Code"),
      options: [
        { id: "effort", value: "ultracode" },
        { id: "fastMode", value: true },
      ],
    };
    const next = switchModelSelection(config, current, select("claude-5x"));
    expect(next).toEqual({ ...select("claude-5x"), options: current.options });
    expect(modelConfigurationLabel(modelOptionDescriptors(config, next))).toBe("Ultra Code · Fast");
    expect(switchModelSelection(config, current, select("codex"))).toEqual(select("codex"));
  });

  it("does not invent choices when capabilities are unavailable or a model has no traits", () => {
    expect(modelOptionDescriptors(null, select("codex"))).toEqual([]);
    expect(modelOptionDescriptors(config, { ...select("codex"), model: "unknown" })).toEqual([]);
    expect(modelConfigurationLabel([])).toBe("Configuration");
    expect(modelOptionAction([], "model-option:0:2")).toBeNull();
  });
});

describe("started conversation model choices", () => {
  function reason(
    next: ModelSelection,
    overrides: Partial<Parameters<typeof modelChangeDisabledReason>[0]> = {},
  ) {
    return modelChangeDisabledReason({
      config,
      current: select("claude-20x"),
      next,
      hasStarted: true,
      sessionInstanceId: "claude-20x",
      ...overrides,
    });
  }
  it("allows compatible Max accounts and disables other drivers and incompatible continuation groups", () => {
    expect(reason(select("claude-5x"))).toBeNull();
    expect(reason(select("codex"))).toContain("change providers");
    expect(reason(select("claude-other"))).toContain("cannot continue");
    expect(reason(select("codex"), { hasStarted: false })).toBeNull();
  });
  it("uses the actual session account after metadata changes, and honours providers that forbid model changes", () => {
    expect(reason(select("codex"), { current: select("codex") })).toContain("change providers");
    const restricted = {
      ...config,
      providers: config.providers.map((provider) => ({
        ...provider,
        requiresNewThreadForModelChange: true,
      })),
    };
    expect(reason(select("claude-5x"), { config: restricted })).toContain("change models");
    expect(reason(select("claude-20x"), { config: restricted })).toBeNull();
  });
});
