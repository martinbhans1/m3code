import { describe, expect, it, vi } from "vite-plus/test";
import { sortThreads } from "./threadSort.ts";

const threads = [
  {
    id: "older",
    createdAt: "2026-10-01T10:00:00Z",
    updatedAt: "2026-10-03T12:00:00Z",
    latestUserMessageAt: "2026-10-01T11:00:00Z",
  },
  {
    id: "newer",
    createdAt: "2026-10-02T10:00:00Z",
    updatedAt: "2026-10-02T12:00:00Z",
    latestUserMessageAt: "2026-10-02T11:00:00Z",
  },
];
describe("shared navigation sorting", () => {
  it("does not let streaming updates bump a chat above more recent user activity", () => {
    expect(sortThreads(threads, "updated_at").map((thread) => thread.id)).toEqual([
      "newer",
      "older",
    ]);
  });
  it("orders by creation when selected and falls back when no user message exists", () => {
    expect(sortThreads(threads, "created_at").map((thread) => thread.id)).toEqual([
      "newer",
      "older",
    ]);
    expect(
      sortThreads(
        threads.map((thread) => ({ ...thread, latestUserMessageAt: null })),
        "updated_at",
      ).map((thread) => thread.id),
    ).toEqual(["older", "newer"]);
  });
  it("uses a stable id tie-breaker", () => {
    expect(
      sortThreads(
        [
          { ...threads[0]!, id: "a" },
          { ...threads[0]!, id: "b" },
        ],
        "updated_at",
      ).map((thread) => thread.id),
    ).toEqual(["b", "a"]);
  });
});

it("sorts without Array.toSorted and preserves the input snapshot", () => {
  const unsupportedMethod = vi.spyOn(Array.prototype, "toSorted").mockImplementation(() => {
    throw new Error("Array.toSorted is unavailable in Hermes");
  });
  try {
    const snapshot = Object.freeze([...threads]);
    expect(sortThreads(snapshot, "updated_at").map((thread) => thread.id)).toEqual([
      "newer",
      "older",
    ]);
    expect(snapshot.map((thread) => thread.id)).toEqual(["older", "newer"]);
  } finally {
    unsupportedMethod.mockRestore();
  }
});
