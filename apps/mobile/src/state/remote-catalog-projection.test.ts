import { describe, expect, it } from "vite-plus/test";
import {
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  type OrchestrationShellSnapshot,
} from "@t3tools/contracts";
import type { ShellSnapshotState } from "@t3tools/client-runtime";
import { createRemoteCatalogProjection } from "./remote-catalog-projection";
const BASE_SNAPSHOT: OrchestrationShellSnapshot = {
  snapshotSequence: 1,
  updatedAt: "2026-04-01T00:00:00.000Z",
  projects: [
    {
      id: ProjectId.make("project-1"),
      title: "Project",
      workspaceRoot: "/repo",
      repositoryIdentity: null,
      defaultModelSelection: null,
      scripts: [],
      threadTags: [],
      createdAt: "2026-04-01T00:00:00.000Z",
      updatedAt: "2026-04-01T00:00:00.000Z",
    },
  ],
  threads: [
    {
      handoffThreadId: null,
      sourceThreadId: null,
      sideChat: false,
      goal: null,
      tags: [],
      runningSubagentCount: 0,
      id: ThreadId.make("thread-1"),
      projectId: ProjectId.make("project-1"),
      title: "Thread",
      modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      latestTurn: null,
      createdAt: "2026-04-01T00:00:00.000Z",
      updatedAt: "2026-04-01T00:00:00.000Z",
      archivedAt: null,
      pinnedAt: null,
      doneAt: null,
      attention: null,
      session: null,
      latestUserMessageAt: null,
      hasPendingApprovals: false,
      hasPendingUserInput: false,
      hasPendingFollowups: false,
      hasActionableProposedPlan: false,
    },
  ],
};

const env = EnvironmentId.make("desktop");
const loaded: ShellSnapshotState = { data: BASE_SNAPSHOT, error: null, isPending: false };
describe("shared mobile catalog projection", () => {
  it("reuses the catalog across consumers and connection/loading changes", () => {
    const project = createRemoteCatalogProjection();
    const first = project([env], { [env]: loaded });
    expect(project([env], { [env]: { ...loaded, isPending: true, error: "offline" } })).toBe(first);
    expect(first.threadsByKey.get(`${env}:thread-1`)).toBe(first.threads[0]);
    expect(first.projectsByKey.get(`${env}:project-1`)).toBe(first.projects[0]);
  });
  it("refreshes new data, preserves unchanged rows, and drops removed environments", () => {
    const project = createRemoteCatalogProjection();
    const first = project([env], { [env]: loaded });
    const changed = {
      ...BASE_SNAPSHOT,
      snapshotSequence: 2,
      threads: [
        ...BASE_SNAPSHOT.threads,
        {
          ...BASE_SNAPSHOT.threads[0]!,
          id: ThreadId.make("new"),
          updatedAt: "2026-10-03T00:00:00Z",
        },
      ],
    };
    const next = project([env], { [env]: { ...loaded, data: changed } });
    expect(next.threads.map((t) => t.id)).toEqual(["new", "thread-1"]);
    expect(next.threadsByKey.get(`${env}:thread-1`)).toBe(first.threads[0]);
    const removed = project([], {});
    expect(removed.threads).toEqual([]);
    expect(removed.threadsByKey.size).toBe(0);
  });
  it("keeps matching thread IDs in different environments separate", () => {
    const project = createRemoteCatalogProjection();
    const other = EnvironmentId.make("other");
    const result = project([env, other], { [env]: loaded, [other]: loaded });
    expect(result.threadsByKey.size).toBe(2);
    expect(result.threadsByKey.get(`${other}:thread-1`)?.environmentId).toBe(other);
    expect(result.threadsByKey.get(`${env}:thread-1`)?.environmentId).toBe(env);
  });
  it("shares a large catalog without rebuilding it on each chat hook mount", () => {
    const project = createRemoteCatalogProjection();
    const data = {
      ...BASE_SNAPSHOT,
      threads: Array.from({ length: 14085 }, (_, i) => ({
        ...BASE_SNAPSHOT.threads[0]!,
        id: ThreadId.make(String(i)),
      })),
    };
    const first = project([env], { [env]: { ...loaded, data } });
    for (let i = 0; i < 30; i++) expect(project([env], { [env]: { ...loaded, data } })).toBe(first);
    expect(first.threadsByKey.size).toBe(14085);
  });
});
