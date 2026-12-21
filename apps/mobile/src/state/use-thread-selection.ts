import { usePendingThreadCreations } from "./use-pending-thread-creations";
import { optimisticShell } from "../lib/optimisticThreadCreation";
import { useLocalSearchParams } from "expo-router";
import { useMemo } from "react";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";

import { scopeProjectShell, scopeThreadShell } from "@t3tools/client-runtime";
import { useEnvironmentRuntime } from "./use-environment-runtime";
import { useSavedConnection } from "./use-remote-environment-registry";
import { useShellSnapshot } from "./use-shell-snapshot";

function firstRouteParam(value: string | string[] | undefined): string | null {
  if (Array.isArray(value)) {
    return value[0] ?? null;
  }

  return value ?? null;
}

export function useThreadSelection() {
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

  const environmentId = selectedThreadRef?.environmentId ?? null;
  const shellSnapshot = useShellSnapshot(environmentId);
  const savedConnection = useSavedConnection(environmentId);
  const environmentRuntime = useEnvironmentRuntime(environmentId);

  const rawSelectedThread = useMemo(() => {
    if (!selectedThreadRef || !shellSnapshot.data) {
      return null;
    }
    return (
      shellSnapshot.data.threads.find((thread) => thread.id === selectedThreadRef.threadId) ?? null
    );
  }, [selectedThreadRef, shellSnapshot.data]);

  const pending = usePendingThreadCreations().find(
    (e) => e.environmentId === environmentId && e.command.threadId === selectedThreadRef?.threadId,
  );
  const selectedThread = useMemo(
    () =>
      environmentId && rawSelectedThread
        ? scopeThreadShell(environmentId, rawSelectedThread)
        : environmentId && savedConnection && pending?.thread
          ? optimisticShell(environmentId, pending.thread)
          : null,
    [environmentId, rawSelectedThread, savedConnection, pending],
  );

  const rawSelectedProject = useMemo(() => {
    if (!selectedThread || !shellSnapshot.data) {
      return null;
    }
    return (
      shellSnapshot.data.projects.find((project) => project.id === selectedThread.projectId) ?? null
    );
  }, [selectedThread, shellSnapshot.data]);

  const selectedThreadProject = useMemo(
    () =>
      environmentId && rawSelectedProject
        ? scopeProjectShell(environmentId, rawSelectedProject)
        : null,
    [environmentId, rawSelectedProject],
  );

  const selectedEnvironmentConnection = selectedThread ? savedConnection : null;
  const selectedEnvironmentRuntime = selectedThread ? environmentRuntime : null;

  return {
    selectedThreadRef,
    selectedThread,
    selectedThreadProject,
    selectedEnvironmentConnection,
    selectedEnvironmentRuntime,
  };
}
