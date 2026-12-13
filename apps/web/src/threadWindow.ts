import { isElectron } from "./env";

export const threadWindow = isElectron
  ? new URLSearchParams(window.location.search).get("threadWindow")
  : null;

// A second renderer must never write back a stale snapshot of the main
// window's drafts or drain the same queued commands.
export function windowStorageKey(key: string) {
  return threadWindow ? `${key}:window:${threadWindow}` : key;
}
