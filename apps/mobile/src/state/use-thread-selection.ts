import { useLocalSearchParams } from "expo-router";
import { useMemo } from "react";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";

import { useRemoteCatalog } from "./use-remote-catalog";
import { useRemoteEnvironmentState } from "./use-remote-environment-registry";

function firstRouteParam(value: string | string[] | undefined): string | null {
  if (Array.isArray(value)) {
    return value[0] ?? null;
  }

  return value ?? null;
}

export function useThreadSelection() {
  const { projectsByKey, threadsByKey } = useRemoteCatalog();
  const { environmentStateById, savedConnectionsById } = useRemoteEnvironmentState();
  const params = useLocalSearchParams<{
    environmentId?: string | string[];
    threadId?: string | string[];
  }>();
  const selectedThreadRef = useMemo(() => {
    const environmentId = firstRouteParam(params.environmentId);
    const threadId = firstRouteParam(params.threadId);
    if (!environmentId || !threadId) {
      return null;
    }

    return {
      environmentId: EnvironmentId.make(environmentId),
      threadId: ThreadId.make(threadId),
    };
  }, [params.environmentId, params.threadId]);
  const selectedThread = useMemo(
    () =>
      selectedThreadRef
        ? (threadsByKey.get(`${selectedThreadRef.environmentId}:${selectedThreadRef.threadId}`) ??
          null)
        : null,
    [selectedThreadRef, threadsByKey],
  );

  const selectedThreadProject = useMemo(
    () =>
      selectedThread
        ? (projectsByKey.get(`${selectedThread.environmentId}:${selectedThread.projectId}`) ?? null)
        : null,
    [projectsByKey, selectedThread],
  );

  const selectedEnvironmentConnection = selectedThread
    ? (savedConnectionsById[selectedThread.environmentId] ?? null)
    : null;
  const selectedEnvironmentRuntime = selectedThread
    ? (environmentStateById[selectedThread.environmentId] ?? null)
    : null;

  return {
    selectedThreadRef,
    selectedThread,
    selectedThreadProject,
    selectedEnvironmentConnection,
    selectedEnvironmentRuntime,
  };
}
