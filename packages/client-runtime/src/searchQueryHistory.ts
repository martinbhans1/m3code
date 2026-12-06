/**
 * Recent conversation searches, kept per device. The list logic is shared by
 * the web command palette and the mobile home search; each client supplies its
 * own storage (localStorage on web, the secure store on the phone).
 */

export const SEARCH_QUERY_HISTORY_LIMIT = 10;
/** A pasted wall of text is not a search anyone wants to recall. */
const MAX_REMEMBERED_QUERY_LENGTH = 200;
const EMPTY: ReadonlyArray<string> = [];

function normalizeQuery(value: string): string {
  return value.trim().replace(/\s+/g, " ");
}

function sameQuery(left: string, right: string): boolean {
  return normalizeQuery(left).toLocaleLowerCase() === normalizeQuery(right).toLocaleLowerCase();
}

/** Puts `value` first, dropping an earlier copy that differs only in case or spacing. */
export function rememberSearchQuery(
  history: ReadonlyArray<string>,
  value: string,
): ReadonlyArray<string> {
  const query = normalizeQuery(value);
  if (query.length === 0 || query.length > MAX_REMEMBERED_QUERY_LENGTH) return history;
  if (history[0] === query) return history;
  return [query, ...history.filter((previous) => !sameQuery(previous, query))].slice(
    0,
    SEARCH_QUERY_HISTORY_LIMIT,
  );
}

export function forgetSearchQuery(
  history: ReadonlyArray<string>,
  value: string,
): ReadonlyArray<string> {
  const query = normalizeQuery(value);
  const next = history.filter((previous) => !sameQuery(previous, query));
  return next.length === history.length ? history : next;
}

/** Reads whatever storage held, keeping only well-formed, distinct queries. */
export function readSearchQueryHistory(value: unknown): ReadonlyArray<string> {
  if (!Array.isArray(value)) return EMPTY;
  let history: ReadonlyArray<string> = EMPTY;
  // Oldest first, so the newest copy of a duplicate wins its place.
  for (const entry of value.toReversed()) {
    if (typeof entry === "string") history = rememberSearchQuery(history, entry);
  }
  return history;
}

export interface SearchQueryHistoryStorage {
  /** Returns the stored list (any shape; it is validated), synchronously or not. */
  readonly load: () => unknown;
  readonly save: (queries: ReadonlyArray<string>) => void | Promise<void>;
}

export interface SearchQueryHistoryStore {
  readonly getSnapshot: () => ReadonlyArray<string>;
  readonly subscribe: (listener: () => void) => () => void;
  readonly remember: (query: string) => void;
  readonly forget: (query: string) => void;
  readonly clear: () => void;
  /** Re-reads storage, e.g. after another tab changed it. */
  readonly reload: () => void;
}

type HistoryUpdate = (history: ReadonlyArray<string>) => ReadonlyArray<string>;

function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    "then" in value &&
    typeof (value as { then: unknown }).then === "function"
  );
}

/**
 * An in-memory list mirrored to storage. Storage failures (quota, a locked
 * keychain) never surface: the list keeps working for the session. Changes
 * made before an asynchronous load finishes are replayed on top of it.
 */
export function createSearchQueryHistoryStore(
  storage: SearchQueryHistoryStorage,
): SearchQueryHistoryStore {
  let queries: ReadonlyArray<string> = EMPTY;
  let loaded = false;
  let loadGeneration = 0;
  const pending: HistoryUpdate[] = [];
  const listeners = new Set<() => void>();

  const publish = (next: ReadonlyArray<string>) => {
    if (next === queries) return;
    queries = next;
    for (const listener of listeners) listener();
  };

  const persist = () => {
    try {
      void Promise.resolve(storage.save(queries)).catch(() => undefined);
    } catch {
      // Storage is best-effort.
    }
  };

  const applyLoaded = (stored: unknown) => {
    let next = readSearchQueryHistory(stored);
    const replayed = pending.length > 0;
    for (const update of pending.splice(0)) next = update(next);
    loaded = true;
    publish(next);
    if (replayed) persist();
  };

  const load = () => {
    const generation = ++loadGeneration;
    let stored: unknown;
    try {
      stored = storage.load();
    } catch {
      stored = undefined;
    }
    if (!isPromiseLike(stored)) {
      applyLoaded(stored);
      return;
    }
    Promise.resolve(stored).then(
      (value) => {
        if (generation === loadGeneration) applyLoaded(value);
      },
      () => {
        if (generation === loadGeneration) applyLoaded(undefined);
      },
    );
  };

  const update = (change: HistoryUpdate) => {
    if (!loaded) pending.push(change);
    const next = change(queries);
    if (next === queries) return;
    publish(next);
    if (loaded) persist();
  };

  load();

  return {
    getSnapshot: () => queries,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    remember: (query) => update((history) => rememberSearchQuery(history, query)),
    forget: (query) => update((history) => forgetSearchQuery(history, query)),
    clear: () => update((history) => (history.length === 0 ? history : EMPTY)),
    reload: () => {
      if (loaded) load();
    },
  };
}
