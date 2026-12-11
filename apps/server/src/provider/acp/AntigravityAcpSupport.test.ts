import { describe, expect, it } from "@effect/vitest";

import {
  resolveAntigravityAcpModelId,
  resolveAntigravityBaseModelId,
  resolveAntigravityThinkingLevel,
  stripAntigravityThinkingFromName,
} from "./AntigravityAcpSupport.ts";

const HYDROGEN_IDS = [
  "gemini-4-hydrogen-high",
  "gemini-4-hydrogen-xhigh",
  "gemini-4-hydrogen-medium",
  "gemini-4-hydrogen-low",
];

describe("Antigravity model ids", () => {
  it("collapses thinking-level variants to one base model", () => {
    expect(resolveAntigravityBaseModelId("gemini-4-hydrogen-xhigh")).toBe("gemini-4-hydrogen");
    expect(resolveAntigravityBaseModelId("gemini-4-hydrogen")).toBe("gemini-4-hydrogen");
    expect(resolveAntigravityBaseModelId(undefined)).toBe("gemini-4-hydrogen");
    expect(stripAntigravityThinkingFromName("Gemini 4 Hydrogen (XHigh)")).toBe("Gemini 4 Hydrogen");
  });

  it("recombines base + thinking into the id the CLI advertised", () => {
    expect(
      resolveAntigravityAcpModelId({
        baseModelId: "gemini-4-hydrogen",
        thinking: "low",
        availableModelIds: HYDROGEN_IDS,
      }),
    ).toBe("gemini-4-hydrogen-low");
  });

  it("uses a level-less id when the model has no thinking variants", () => {
    expect(
      resolveAntigravityAcpModelId({
        baseModelId: "orchestrator",
        thinking: "high",
        availableModelIds: ["orchestrator", ...HYDROGEN_IDS],
      }),
    ).toBe("orchestrator");
  });

  it("falls back to any variant of the same model when the level is missing", () => {
    expect(
      resolveAntigravityAcpModelId({
        baseModelId: "gemini-4-hydrogen",
        thinking: "xhigh",
        availableModelIds: ["gemini-4-hydrogen-high"],
      }),
    ).toBe("gemini-4-hydrogen-high");
  });

  it("defaults thinking to high", () => {
    expect(resolveAntigravityThinkingLevel(undefined)).toBe("high");
    expect(resolveAntigravityThinkingLevel([{ id: "reasoningEffort", value: "LOW" }])).toBe("low");
  });
});
