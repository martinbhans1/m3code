import {
  createSearchQueryHistoryStore,
  type SearchQueryHistoryStore,
} from "@t3tools/client-runtime";
import { useSyncExternalStore } from "react";

import { loadSearchHistory, saveSearchHistory } from "../../lib/storage";

/** Recent conversation searches on this phone, loaded once and kept in the secure store. */
export const searchHistoryStore: SearchQueryHistoryStore = createSearchQueryHistoryStore({
  load: loadSearchHistory,
  save: saveSearchHistory,
});

export function useSearchHistory(): ReadonlyArray<string> {
  return useSyncExternalStore(
    searchHistoryStore.subscribe,
    searchHistoryStore.getSnapshot,
    searchHistoryStore.getSnapshot,
  );
}
