/**
 * Provider sign-in, shared by Settings → Providers and the chat's own
 * "signed out" notices.
 *
 * The in-flight set lives at module level so a sign-in started from a chat
 * shows as running on the Settings card too (and vice versa) — two buttons
 * racing the same browser flow would otherwise both open one.
 */
import type { ProviderInstanceId, ServerProvider } from "@t3tools/contracts";
import { useCallback, useSyncExternalStore } from "react";

import { ensureLocalApi } from "../localApi";
import { stackedThreadToast, toastManager } from "./ui/toast";

let inFlight: ReadonlySet<ProviderInstanceId> = new Set();
const listeners = new Set<() => void>();

function setInFlight(next: ReadonlySet<ProviderInstanceId>) {
  inFlight = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

const getSnapshot = () => inFlight;

/** Drivers whose sign-in this app can run itself. */
export function canSignInFromApp(provider: Pick<ServerProvider, "driver" | "installed">): boolean {
  return (provider.driver === "claudeAgent" || provider.driver === "cursor") && provider.installed;
}

/**
 * Words that mean "this account is signed out", as Claude and Cursor phrase a
 * failed turn. Kept loose on purpose: a false positive only adds a button.
 */
const AUTH_FAILURE_PATTERN =
  /\b401\b|authentication_error|authentication failed|failed to authenticate|not logged in|please run \/login|oauth token|invalid_grant|invalid api key|unauthenticated|sign in again/i;

export function looksLikeSignInFailure(message: string | null | undefined): boolean {
  return message ? AUTH_FAILURE_PATTERN.test(message) : false;
}

export async function signInToProvider(input: {
  readonly instanceId: ProviderInstanceId;
  readonly displayName: string;
}): Promise<void> {
  const { instanceId, displayName } = input;
  if (inFlight.has(instanceId)) return;
  setInFlight(new Set(inFlight).add(instanceId));
  try {
    const result = await ensureLocalApi().server.authenticateProvider({ instanceId });
    const email = result.providers.find((provider) => provider.instanceId === instanceId)?.auth
      .email;
    toastManager.add({
      type: "success",
      title: `${displayName} signed in`,
      description: email
        ? `Now using ${email}. If that is the wrong account, sign in again and pick the right one.`
        : "The provider status was refreshed with the new credentials.",
    });
  } catch (error) {
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title: `Could not sign in to ${displayName}`,
        description: error instanceof Error ? error.message : "The sign-in flow did not complete.",
      }),
    );
  } finally {
    const next = new Set(inFlight);
    next.delete(instanceId);
    setInFlight(next);
  }
}

export function useProviderSignIn() {
  const signingIn = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  const isSigningIn = useCallback(
    (instanceId: ProviderInstanceId) => signingIn.has(instanceId),
    [signingIn],
  );
  return { isSigningIn, signIn: signInToProvider };
}
