import { expect, it, vi } from "vite-plus/test";

vi.mock("react-native-gesture-handler", () => ({}));
vi.mock("../PreviewRecovery", () => ({}));
vi.mock("expo-router/entry", () => {
  // HomeScreen builds its environment key even on the first, unpaired launch.
  const ids = [...new Set<string>()];
  return { initialKey: ids.toSorted().join("|") };
});

it("installs non-mutating sorting before Expo Router starts on Hermes", async () => {
  const original = Object.getOwnPropertyDescriptor(Array.prototype, "toSorted");
  try {
    Reflect.deleteProperty(Array.prototype, "toSorted");
    await import("../../index");
    const ids = ["work", "home"];
    expect(ids.toSorted().join("|")).toBe("home|work");
    expect(ids).toEqual(["work", "home"]);
    expect([2, 10].toSorted((a, b) => a - b)).toEqual([2, 10]);
  } finally {
    if (original) Reflect.defineProperty(Array.prototype, "toSorted", original);
    else Reflect.deleteProperty(Array.prototype, "toSorted");
  }
});
