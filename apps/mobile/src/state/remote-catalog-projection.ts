import {
  scopeProjectShell,
  scopeThreadShell,
  type EnvironmentScopedProjectShell,
  type EnvironmentScopedThreadShell,
  type ShellSnapshotState,
} from "@t3tools/client-runtime";
import type { EnvironmentId } from "@t3tools/contracts";

import { threadActivityMs } from "../lib/threadSnooze";

// All consumers share one projection of the current snapshots. Connection status
// changes do not invalidate it; new snapshot data and removed environments do.
export function createRemoteCatalogProjection() {
  let previousIds: readonly EnvironmentId[] = [];
  let previousData: ShellSnapshotState["data"][] = [];
  const scopedProjects = new WeakMap<object, Map<EnvironmentId, EnvironmentScopedProjectShell>>();
  const scopedThreads = new WeakMap<object, Map<EnvironmentId, EnvironmentScopedThreadShell>>();
  function scopeCached<T extends object, S>(
    cache: WeakMap<object, Map<EnvironmentId, S>>,
    id: EnvironmentId,
    item: T,
    scope: (id: EnvironmentId, item: T) => S,
  ): S {
    let byEnvironment = cache.get(item);
    if (!byEnvironment) {
      byEnvironment = new Map();
      cache.set(item, byEnvironment);
    }
    let scoped = byEnvironment.get(id);
    if (!scoped) {
      scoped = scope(id, item);
      byEnvironment.set(id, scoped);
    }
    return scoped;
  }
  let result = {
    projects: [] as EnvironmentScopedProjectShell[],
    threads: [] as EnvironmentScopedThreadShell[],
    projectsByKey: new Map<string, EnvironmentScopedProjectShell>(),
    threadsByKey: new Map<string, EnvironmentScopedThreadShell>(),
    hasRemoteActivity: false,
  };
  return (
    ids: readonly EnvironmentId[],
    snapshots: Readonly<Record<EnvironmentId, ShellSnapshotState>>,
  ) => {
    const data = ids.map((id) => snapshots[id]?.data ?? null);
    if (
      ids.length === previousIds.length &&
      ids.every((id, i) => id === previousIds[i] && data[i] === previousData[i])
    )
      return result;

    const projects: EnvironmentScopedProjectShell[] = [];
    const threads: EnvironmentScopedThreadShell[] = [];
    for (const [i, id] of ids.entries()) {
      for (const project of data[i]?.projects ?? [])
        projects.push(scopeCached(scopedProjects, id, project, scopeProjectShell));
      for (const thread of data[i]?.threads ?? [])
        threads.push(scopeCached(scopedThreads, id, thread, scopeThreadShell));
    }
    projects.sort(
      (a, b) => a.title.localeCompare(b.title) || a.environmentId.localeCompare(b.environmentId),
    );
    // Newest activity first; a conversation woken from a snooze counts as active from its wake.
    const activityByThread = new Map(threads.map((thread) => [thread, threadActivityMs(thread)]));
    threads.sort(
      (a, b) =>
        activityByThread.get(b)! - activityByThread.get(a)! ||
        a.environmentId.localeCompare(b.environmentId),
    );
    result = {
      projects,
      threads,
      projectsByKey: new Map(projects.map((p) => [`${p.environmentId}:${p.id}`, p])),
      threadsByKey: new Map(threads.map((t) => [`${t.environmentId}:${t.id}`, t])),
      hasRemoteActivity: threads.some(
        (t) => t.session?.status === "running" || t.session?.status === "starting",
      ),
    };
    previousIds = [...ids];
    previousData = data;
    return result;
  };
}

export const projectRemoteCatalog = createRemoteCatalogProjection();
