import { describe, expect, it, vi } from "vite-plus/test";
import * as Schema from "effect/Schema";
import { deriveProviderSettingsFields } from "./providerSettings.ts";

describe("mobile provider settings fields", () => {
  it("keeps the configured field order when Hermes lacks Array.toSorted", () => {
    const settingsSchema = Schema.Struct({
      first: Schema.String,
      second: Schema.String,
    }).annotate({ providerSettingsFormSchema: { order: ["second", "first"] } });
    const unsupported = vi.spyOn(Array.prototype, "toSorted").mockImplementation(() => {
      throw new Error("Array.toSorted is unavailable in Hermes");
    });
    try {
      expect(deriveProviderSettingsFields({ settingsSchema }).map((field) => field.key)).toEqual([
        "second",
        "first",
      ]);
      expect(Object.keys(settingsSchema.fields)).toEqual(["first", "second"]);
    } finally {
      unsupported.mockRestore();
    }
  });
});
