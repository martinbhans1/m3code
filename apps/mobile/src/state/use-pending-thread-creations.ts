import { useSyncExternalStore } from "react";
import { createOptimisticCreationStore } from "../lib/optimisticThreadCreation";
export const pendingThreadCreations = createOptimisticCreationStore();
export function usePendingThreadCreations() {
  return useSyncExternalStore(pendingThreadCreations.subscribe, pendingThreadCreations.getSnapshot);
}
