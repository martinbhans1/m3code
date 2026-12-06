import {
  createSearchQueryHistoryStore,
  type SearchQueryHistoryStore,
} from "@t3tools/client-runtime";
import { useSyncExternalStore } from "react";

export const SEARCH_QUERY_HISTORY_STORAGE_KEY = "t3code:conversation-search-history:v1";

function readStoredQueries(): unknown {
  if (typeof window === "undefined") return undefined;
  const raw = window.localStorage.getItem(SEARCH_QUERY_HISTORY_STORAGE_KEY);
  return raw === null ? undefined : JSON.parse(raw);
}

/** Recent conversation searches on this device, shared by every open window. */
export const searchQueryHistoryStore: SearchQueryHistoryStore = createSearchQueryHistoryStore({
  load: readStoredQueries,
  save: (queries) => {
    if (typeof window === "undefined") return;
    window.localStorage.setItem(SEARCH_QUERY_HISTORY_STORAGE_KEY, JSON.stringify(queries));
  },
});

if (typeof window !== "undefined") {
  const onStorage = (event: StorageEvent) => {
    // A null key means another window cleared all of storage.
    if (event.key === null || event.key === SEARCH_QUERY_HISTORY_STORAGE_KEY) {
      searchQueryHistoryStore.reload();
    }
  };
  window.addEventListener("storage", onStorage);
  import.meta.hot?.dispose(() => window.removeEventListener("storage", onStorage));
}

export function useSearchQueryHistory(): ReadonlyArray<string> {
  return useSyncExternalStore(
    searchQueryHistoryStore.subscribe,
    searchQueryHistoryStore.getSnapshot,
    searchQueryHistoryStore.getSnapshot,
  );
}
