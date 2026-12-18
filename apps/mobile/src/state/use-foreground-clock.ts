import { useSyncExternalStore } from "react";
import { AppState } from "react-native";

const listeners = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | undefined;
let watch: ReturnType<typeof AppState.addEventListener> | undefined;
let now = Date.now();
function tick() {
  now = Date.now();
  for (const notify of listeners) notify();
}
function update(state: string | null) {
  if (timer !== undefined) {
    clearInterval(timer);
    timer = undefined;
  }
  if (listeners.size > 0 && (state === "active" || state === null)) {
    tick();
    timer = setInterval(tick, 1000);
  }
}
export function subscribeForegroundClock(notify: () => void) {
  listeners.add(notify);
  if (listeners.size === 1) {
    watch = AppState.addEventListener("change", update);
    update(AppState.currentState);
  }
  return () => {
    listeners.delete(notify);
    if (!listeners.size) {
      watch?.remove();
      watch = undefined;
      update(null);
    }
  };
}
const idle = () => () => {};
const snapshot = () => now;
export function useForegroundClock(enabled = true) {
  return useSyncExternalStore(enabled ? subscribeForegroundClock : idle, snapshot);
}
