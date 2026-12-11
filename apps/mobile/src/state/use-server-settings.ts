import { useCallback, useRef, useState } from "react";
import type { EnvironmentId, ServerSettings, ServerSettingsPatch } from "@t3tools/contracts";
import { useRemoteEnvironmentState } from "./use-remote-environment-registry";
import { getEnvironmentClient } from "./environment-session-registry";
import { environmentRuntimeManager } from "./use-environment-runtime";

export function useServerSettings(environmentId: EnvironmentId | null) {
  const { environmentStateById } = useRemoteEnvironmentState();
  const config = environmentId ? (environmentStateById[environmentId]?.serverConfig ?? null) : null;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const locked = useRef(false);
  const update = useCallback(
    async (patch: ServerSettingsPatch | ((current: ServerSettings) => ServerSettingsPatch)) => {
      if (!environmentId || locked.current) return false;
      locked.current = true;
      setBusy(true);
      setError(null);
      try {
        const client = getEnvironmentClient(environmentId);
        if (!client) throw new Error("Reconnect to this desktop to change its settings.");
        const settings = await client.server.updateSettings(
          typeof patch === "function" ? patch(await client.server.getSettings()) : patch,
        );
        if (getEnvironmentClient(environmentId) === client)
          environmentRuntimeManager.patch({ environmentId }, (s) => ({
            ...s,
            serverConfig: s.serverConfig ? { ...s.serverConfig, settings } : null,
          }));
        return true;
      } catch (e) {
        setError(e instanceof Error ? e.message : "Could not save settings.");
        return false;
      } finally {
        locked.current = false;
        setBusy(false);
      }
    },
    [environmentId],
  );
  return { config, settings: config?.settings ?? null, update, busy, error };
}
