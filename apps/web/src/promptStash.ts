import { randomUUID } from "./lib/utils";
import type { StashedPrompt } from "./composerDraftStore";

export interface SavedPrompt {
  id: string;
  scope: string;
  savedAt: number;
  content: StashedPrompt;
}

// IndexedDB clones File objects, so drafts don't depend on live blob URLs
// or compete with the composer for localStorage quota.
async function transact<T>(
  mode: IDBTransactionMode,
  request: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const open = indexedDB.open("m3-prompt-stash", 1);
    open.addEventListener("upgradeneeded", () =>
      open.result.createObjectStore("prompts", { keyPath: "id" }).createIndex("scope", "scope"),
    );
    open.addEventListener("success", () => resolve(open.result));
    open.addEventListener("error", () => reject(open.error));
  });
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction("prompts", mode);
      const operation = request(tx.objectStore("prompts"));
      tx.addEventListener("complete", () => resolve(operation.result));
      tx.addEventListener("abort", () => reject(tx.error));
    });
  } finally {
    db.close();
  }
}

export function savePrompt(scope: string, draft: StashedPrompt) {
  const { prompt, images, terminalContexts, elementContexts, previewAnnotations, reviewComments } =
    draft;
  const entry: SavedPrompt = {
    id: randomUUID(),
    scope,
    savedAt: Date.now(),
    content: {
      prompt,
      images: images.map((image) => ({ ...image, previewUrl: "" })),
      terminalContexts,
      elementContexts,
      previewAnnotations,
      reviewComments,
    },
  };
  return transact("readwrite", (store) => store.add(entry));
}

export async function savedPrompts(scope: string) {
  const items: SavedPrompt[] = await transact("readonly", (store) =>
    store.index("scope").getAll(scope),
  );
  return items.toSorted((a, b) => b.savedAt - a.savedAt);
}

export function removePrompt(id: string) {
  return transact("readwrite", (store) => store.delete(id));
}
