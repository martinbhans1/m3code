import { expect, it } from "vite-plus/test";
import { ProviderInstanceId } from "@t3tools/contracts";
import { applyModelPreferences, buildModelOptions, type ModelOption } from "./modelOptions";
function model(provider: string, slug: string): ModelOption {
  return {
    key: `${provider}:${slug}`,
    label: slug,
    subtitle: provider,
    providerKey: provider,
    providerLabel: provider,
    providerDriver: "codex",
    selection: { instanceId: ProviderInstanceId.make(provider), model: slug },
  };
}
it("hides models by provider identity, favours visible favourites, and preserves the catalog order", () => {
  const options = [
    model("personal", "a"),
    model("work", "a"),
    model("personal", "b"),
    model("personal", "c"),
  ];
  expect(
    applyModelPreferences(options, ["personal:a"], ["personal:b", "personal:a"]).map((o) => o.key),
  ).toEqual(["personal:b", "work:a", "personal:c"]);
  expect(options.map((o) => o.key)).toEqual(["personal:a", "work:a", "personal:b", "personal:c"]);
});
it("does not reintroduce a hidden current model through the fallback option", () => {
  const options = buildModelOptions(null, model("personal", "a").selection);
  expect(applyModelPreferences(options, ["personal:a"])).toEqual([]);
});
