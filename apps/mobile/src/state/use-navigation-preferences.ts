import { useEffect, useSyncExternalStore } from "react";
import { AppState } from "react-native";
import { writeAsStringAsync } from "expo-file-system/legacy";
import { File, Paths } from "expo-file-system";

export interface NavigationPreferences {
  hiddenModels: Record<string, string[]>;
  favoriteModels: Record<string, string[]>;
  enableAssistantStreaming: boolean;
  diffWordWrap: boolean;
  diffIgnoreWhitespace: boolean;
  appearance: "system" | "light" | "dark";
  defaultRuntimeMode: "approval-required" | "full-access";
  defaultInteractionMode: "default" | "plan";
  threadOrder: "updated_at" | "created_at";
  projectOrder: "activity" | "name";
  hiddenTags: Record<string, string[]>;
  visitedAt: Record<string, string>;
}
let state: NavigationPreferences = {
  hiddenModels: {},
  favoriteModels: {},
  enableAssistantStreaming: true,
  diffWordWrap: false,
  diffIgnoreWhitespace: true,
  appearance: "system",
  defaultRuntimeMode: "full-access",
  defaultInteractionMode: "default",
  threadOrder: "updated_at",
  projectOrder: "activity",
  hiddenTags: {},
  visitedAt: {},
};
const listeners = new Set<() => void>();
let initialized = false;
const file = () => new File(Paths.document, "m3code-navigation.json");
let persistTimer: ReturnType<typeof setTimeout> | undefined;
let writes: Promise<void> = Promise.resolve();
function flushPreferences() {
  clearTimeout(persistTimer);
  persistTimer = undefined;
  const contents = JSON.stringify(state);
  // Serialize asynchronous writes so an older save cannot overwrite a newer one.
  writes = writes
    .then(() => writeAsStringAsync(file().uri, contents))
    .catch((error) => {
      console.warn("Could not save navigation preferences", error);
    });
}
function initialize() {
  if (initialized) return;
  initialized = true;
  AppState.addEventListener("change", (next) => {
    if (next !== "active" && persistTimer !== undefined) flushPreferences();
  });
  try {
    const saved = file();
    if (!saved.exists) return;
    const parsed = JSON.parse(saved.textSync());
    const records = (value: unknown, array: boolean) =>
      value &&
      typeof value === "object" &&
      Object.values(value).every((entry) =>
        array
          ? Array.isArray(entry) && entry.every((item) => typeof item === "string")
          : typeof entry === "string",
      );
    state = {
      hiddenModels: records(parsed.hiddenModels, true) ? parsed.hiddenModels : {},
      favoriteModels: records(parsed.favoriteModels, true) ? parsed.favoriteModels : {},
      enableAssistantStreaming: parsed.enableAssistantStreaming !== false,
      diffWordWrap: parsed.diffWordWrap === true,
      diffIgnoreWhitespace: parsed.diffIgnoreWhitespace !== false,
      appearance:
        parsed.appearance === "light" || parsed.appearance === "dark"
          ? parsed.appearance
          : "system",
      defaultRuntimeMode:
        parsed.defaultRuntimeMode === "approval-required" ? "approval-required" : "full-access",
      defaultInteractionMode: parsed.defaultInteractionMode === "plan" ? "plan" : "default",
      threadOrder: parsed.threadOrder === "created_at" ? "created_at" : "updated_at",
      projectOrder: parsed.projectOrder === "name" ? "name" : "activity",
      hiddenTags: records(parsed.hiddenTags, true) ? parsed.hiddenTags : {},
      visitedAt: records(parsed.visitedAt, false) ? parsed.visitedAt : {},
    };
  } catch {
    /* Corrupt local preferences fall back to defaults. */
  }
  for (const listener of listeners) listener();
}
export function updateNavigationPreferences(patch: Partial<NavigationPreferences>) {
  initialize();
  state = { ...state, ...patch };
  clearTimeout(persistTimer);
  persistTimer = setTimeout(flushPreferences, 250);
  for (const listener of listeners) listener();
}
export function toggleNavigationTag(projectKey: string, tag: string) {
  initialize();
  const hidden = state.hiddenTags[projectKey] ?? [];
  updateNavigationPreferences({
    hiddenTags: {
      ...state.hiddenTags,
      [projectKey]: hidden.includes(tag) ? hidden.filter((key) => key !== tag) : [...hidden, tag],
    },
  });
}
export function markThreadVisited(key: string) {
  initialize();
  updateNavigationPreferences({
    visitedAt: { ...state.visitedAt, [key]: new Date().toISOString() },
  });
}
export function useNavigationPreferences() {
  const preferences = useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    () => state,
  );
  useEffect(initialize, []);
  return preferences;
}

export function toggleModelPreference(
  environmentId: string,
  key: string,
  setting: "hiddenModels" | "favoriteModels",
) {
  initialize();
  const values = state[setting][environmentId] ?? [];
  updateNavigationPreferences({
    [setting]: {
      ...state[setting],
      [environmentId]: values.includes(key)
        ? values.filter((value) => value !== key)
        : [...values, key],
    },
  });
}
