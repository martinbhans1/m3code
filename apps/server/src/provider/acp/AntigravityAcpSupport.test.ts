import { describe, expect, it } from "@effect/vitest";

import {
  antigravitySessionMeta,
  buildAntigravitySystemPromptAppend,
  resolveAntigravityAcpModelId,
  resolveAntigravityBaseModelId,
  resolveAntigravityThinkingLevel,
  stripAntigravityThinkingFromName,
} from "./AntigravityAcpSupport.ts";
import { composeM3CodeAgentBriefs } from "../M3CodeAgentBriefs.ts";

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

describe("Antigravity standing rules", () => {
  it("carries the app briefs and the user's global rules", () => {
    const append = buildAntigravitySystemPromptAppend({
      m3CodeBriefs: composeM3CodeAgentBriefs({ mcpMounted: true, orchestrator: false }),
      userRules: "NEVER git stash anything.",
    });
    expect(append).toContain("suggest_followup");
    expect(append).toContain("Write the final message of a turn so that it stands alone");
    expect(append).toContain("NEVER git stash anything.");
    expect(antigravitySessionMeta(append)).toEqual({
      antigravity: { systemPrompt: { append } },
    });
  });

  it("leaves out tool briefs when the app's tools are not mounted, and a missing rules file", () => {
    const append = buildAntigravitySystemPromptAppend({
      m3CodeBriefs: composeM3CodeAgentBriefs({ mcpMounted: false, orchestrator: false }),
      userRules: undefined,
    });
    expect(append).not.toContain("suggest_followup");
    expect(append).not.toContain("standing rules");
  });
});
