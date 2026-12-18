import { expect, it, vi } from "vite-plus/test";
import { subscribeForegroundClock } from "./use-foreground-clock";
const state = vi.hoisted(() => ({ change: (_value: string) => {}, remove: vi.fn() }));
vi.mock("react-native", () => ({
  AppState: {
    currentState: "active",
    addEventListener: (_: string, change: (value: string) => void) => {
      state.change = change;
      return { remove: state.remove };
    },
  },
}));
it("shares a timer and suspends all elapsed-time labels in the background", () => {
  vi.useFakeTimers();
  const updates = Array.from({ length: 20 }, () => vi.fn());
  const stop = updates.map(subscribeForegroundClock);
  try {
    expect(vi.getTimerCount()).toBe(1);
    state.change("background");
    expect(vi.getTimerCount()).toBe(0);
    updates.forEach((fn) => fn.mockClear());
    vi.advanceTimersByTime(3600000);
    expect(updates.every((fn) => !fn.mock.calls.length)).toBe(true);
    state.change("active");
    expect(updates.every((fn) => fn.mock.calls.length === 1)).toBe(true);
  } finally {
    stop.forEach((fn) => fn());
    vi.useRealTimers();
  }
  expect(state.remove).toHaveBeenCalledOnce();
});
