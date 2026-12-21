import { describe, expect, it } from "vite-plus/test";
import { THREAD_PAGE_SIZE, visibleThreadPage } from "./navigationLogic";
describe("project chat pagination", () => {
  it("reveals only six more chats from a 14,085-chat project per tap", () => {
    const threads = Object.freeze(Array.from({ length: 14085 }, (_, i) => i));
    expect(visibleThreadPage(threads)).toEqual([0, 1, 2, 3, 4, 5]);
    expect(visibleThreadPage(threads, THREAD_PAGE_SIZE * 2)).toHaveLength(12);
    expect(visibleThreadPage(threads, THREAD_PAGE_SIZE * 3)).toHaveLength(18);
    expect(threads).toHaveLength(14085);
  });
  it("shows only the latest orchestrator chat until expanded", () => {
    expect(visibleThreadPage([1, 2, 3], 1, 1)).toEqual([1]);
    expect(visibleThreadPage([1, 2, 3], 7, 1)).toEqual([1, 2, 3]);
  });
  it("handles short lists and clamps at the end of a project", () => {
    expect(visibleThreadPage([])).toEqual([]);
    expect(visibleThreadPage([1, 2], 12)).toEqual([1, 2]);
    expect(visibleThreadPage([1, 2], 0)).toEqual([1, 2]);
  });
});
