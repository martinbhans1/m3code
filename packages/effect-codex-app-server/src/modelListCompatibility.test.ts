import { describe, expect, it } from "@effect/vitest";
import * as Schema from "effect/Schema";

import * as CodexSchema from "./schema.ts";
import liveModelList from "./__fixtures__/codex-0.169-model-list.json" with { type: "json" };

describe("model/list compatibility", () => {
  it("decodes a real model/list response from Codex 0.169", () => {
    const decoded = Schema.decodeUnknownSync(CodexSchema.V2ModelListResponse)(liveModelList);
    expect(decoded.data.length).toBeGreaterThan(0);
    expect(decoded.data.some((model) => model.inputModalities?.includes("audio"))).toBe(true);
  });

  it("accepts input modalities it has never seen", () => {
    const [first] = (liveModelList as { data: Array<Record<string, unknown>> }).data;
    const payload = { data: [{ ...first, inputModalities: ["text", "video"] }], nextCursor: null };
    expect(() => Schema.decodeUnknownSync(CodexSchema.V2ModelListResponse)(payload)).not.toThrow();
  });
});
