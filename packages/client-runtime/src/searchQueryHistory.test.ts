import { describe, expect, it, vi } from "vite-plus/test";

import {
  createSearchQueryHistoryStore,
  forgetSearchQuery,
  readSearchQueryHistory,
  rememberSearchQuery,
  SEARCH_QUERY_HISTORY_LIMIT,
  type SearchQueryHistoryStorage,
} from "./searchQueryHistory.ts";

describe("rememberSearchQuery", () => {
  it("puts the newest search first and drops an earlier copy", () => {
    expect(rememberSearchQuery(["alpha", "beta"], "beta")).toEqual(["beta", "alpha"]);
  });

  it("treats case and spacing differences as the same search, keeping the newest spelling", () => {
    expect(rememberSearchQuery(["Deploy  Fix", "other"], "  deploy fix ")).toEqual([
      "deploy fix",
      "other",
    ]);
  });

  it("ignores blank and overly long input", () => {
    const history = ["alpha"];
    expect(rememberSearchQuery(history, "   ")).toBe(history);
    expect(rememberSearchQuery(history, "x".repeat(201))).toBe(history);
  });

  it("returns the same list when the search is already newest", () => {
    const history = ["alpha", "beta"];
    expect(rememberSearchQuery(history, "alpha")).toBe(history);
  });

  it("keeps only the most recent searches", () => {
    let history: ReadonlyArray<string> = [];
    for (let index = 0; index < SEARCH_QUERY_HISTORY_LIMIT + 3; index++) {
      history = rememberSearchQuery(history, `query ${index}`);
    }
    expect(history).toHaveLength(SEARCH_QUERY_HISTORY_LIMIT);
    expect(history[0]).toBe(`query ${SEARCH_QUERY_HISTORY_LIMIT + 2}`);
    expect(history.at(-1)).toBe("query 3");
  });
});

describe("forgetSearchQuery", () => {
  it("removes one search regardless of case", () => {
    expect(forgetSearchQuery(["Alpha", "beta"], "alpha")).toEqual(["beta"]);
  });

  it("returns the same list when nothing matched", () => {
    const history = ["alpha"];
    expect(forgetSearchQuery(history, "gamma")).toBe(history);
  });
});

describe("readSearchQueryHistory", () => {
  it("drops non-strings, blanks and duplicates, keeping the first (newest) copy", () => {
    expect(readSearchQueryHistory(["one", 2, " ", "ONE", null, "two"])).toEqual(["one", "two"]);
  });

  it("reads anything that is not a list as empty", () => {
    expect(readSearchQueryHistory(undefined)).toEqual([]);
    expect(readSearchQueryHistory({ queries: ["x"] })).toEqual([]);
    expect(readSearchQueryHistory("x")).toEqual([]);
  });
});

function memoryStorage(initial: unknown): SearchQueryHistoryStorage & { saved: unknown } {
  const storage = {
    saved: initial,
    load: () => storage.saved,
    save: (queries: ReadonlyArray<string>) => {
      storage.saved = [...queries];
    },
  };
  return storage;
}

describe("createSearchQueryHistoryStore", () => {
  it("loads stored searches and persists every change", () => {
    const storage = memoryStorage(["older"]);
    const store = createSearchQueryHistoryStore(storage);
    expect(store.getSnapshot()).toEqual(["older"]);

    store.remember("newer");
    expect(store.getSnapshot()).toEqual(["newer", "older"]);
    expect(storage.saved).toEqual(["newer", "older"]);

    store.forget("older");
    expect(storage.saved).toEqual(["newer"]);

    store.clear();
    expect(store.getSnapshot()).toEqual([]);
    expect(storage.saved).toEqual([]);
  });

  it("notifies subscribers only when the list changes", () => {
    const store = createSearchQueryHistoryStore(memoryStorage([]));
    const listener = vi.fn();
    const unsubscribe = store.subscribe(listener);

    store.remember("alpha");
    store.remember("alpha");
    store.forget("missing");
    store.clear();
    store.clear();
    expect(listener).toHaveBeenCalledTimes(2);

    unsubscribe();
    store.remember("beta");
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it("keeps working for the session when storage throws", () => {
    const store = createSearchQueryHistoryStore({
      load: () => {
        throw new Error("locked");
      },
      save: () => {
        throw new Error("quota");
      },
    });
    store.remember("session only");
    expect(store.getSnapshot()).toEqual(["session only"]);
  });

  it("replays changes made before an asynchronous load finishes", async () => {
    let resolveLoad: (value: unknown) => void = () => undefined;
    const save = vi.fn();
    const store = createSearchQueryHistoryStore({
      load: () =>
        new Promise((resolve) => {
          resolveLoad = resolve;
        }),
      save,
    });

    store.remember("typed early");
    expect(store.getSnapshot()).toEqual(["typed early"]);
    expect(save).not.toHaveBeenCalled();

    resolveLoad(["stored", "typed early"]);
    await vi.waitFor(() => expect(store.getSnapshot()).toEqual(["typed early", "stored"]));
    expect(save).toHaveBeenCalledWith(["typed early", "stored"]);
  });

  it("falls back to an empty list when an asynchronous load fails", async () => {
    const store = createSearchQueryHistoryStore({
      load: () => Promise.reject(new Error("unavailable")),
      save: () => undefined,
    });
    store.remember("still remembered");
    await Promise.resolve();
    await Promise.resolve();
    expect(store.getSnapshot()).toEqual(["still remembered"]);
  });

  it("picks up changes another tab wrote when reloaded", () => {
    const storage = memoryStorage(["mine"]);
    const store = createSearchQueryHistoryStore(storage);
    storage.saved = ["theirs", "mine"];
    store.reload();
    expect(store.getSnapshot()).toEqual(["theirs", "mine"]);
  });
});
