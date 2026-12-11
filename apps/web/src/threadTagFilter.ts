/**
 * Title-prefix tags for the sidebar project row. A conversation titled
 * "Dealy Dev — fix the importer" (em dash, en dash or "--") belongs to the
 * "Dealy Dev" tag. Tags shared by at least two conversations in a project show
 * as chips on the project row; clicking a chip hides or shows that group.
 * Conversations without a tag fall under "Other".
 */
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import { resolveStorage } from "./lib/storage";

export {
  OTHER_THREAD_TAG_KEY,
  threadTitleTagKey,
  deriveThreadTags,
  resolveThreadTag,
  type ThreadTag,
} from "@t3tools/shared/threadTitleTags";

interface ThreadTagFilterState {
  /** project key -> tag keys the user switched off. */
  hiddenTagsByProject: Record<string, string[]>;
  toggleTag: (projectKey: string, tagKey: string) => void;
}

export const useThreadTagFilterStore = create<ThreadTagFilterState>()(
  persist(
    (set) => ({
      hiddenTagsByProject: {},
      toggleTag: (projectKey, tagKey) =>
        set((state) => {
          const hidden = state.hiddenTagsByProject[projectKey] ?? [];
          const next = hidden.includes(tagKey)
            ? hidden.filter((key) => key !== tagKey)
            : [...hidden, tagKey];
          return { hiddenTagsByProject: { ...state.hiddenTagsByProject, [projectKey]: next } };
        }),
    }),
    {
      name: "m3code:thread-tag-filter:v1",
      storage: createJSONStorage(() =>
        resolveStorage(typeof window !== "undefined" ? window.localStorage : undefined),
      ),
    },
  ),
);
