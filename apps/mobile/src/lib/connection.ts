import { EnvironmentId } from "@t3tools/contracts";
import {
  bootstrapRemoteBearerSession,
  bootstrapRemotePasswordSession,
  isRemoteCredentialRejected,
  exchangeRemoteDpopAccessToken,
  ManagedRelayDpopSigner,
  remoteEndpointUrl,
  fetchRemoteEnvironmentDescriptor,
} from "@t3tools/client-runtime";
import { resolveRemotePairingTarget, stripPairingTokenFromUrl } from "@t3tools/shared/remote";
import * as Effect from "effect/Effect";
import * as DateTime from "effect/DateTime";
import { mobileAuthClientMetadata } from "./authClientMetadata";
import { mobileRuntime } from "./runtime";

export { mobileAuthClientMetadata } from "./authClientMetadata";

export type RemoteConnectionInput =
  | { readonly pairingUrl: string; readonly password?: never; readonly host?: never }
  | { readonly host: string; readonly password: string; readonly pairingUrl?: never };

export interface SavedRemoteConnection {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly pairingUrl: string;
  readonly displayUrl: string;
  readonly httpBaseUrl: string;
  readonly wsBaseUrl: string;
  readonly bearerToken: string | null;
  readonly deviceRefreshToken?: string;
  readonly deviceRefreshRequestId?: string;
  readonly accessExpiresAt?: number;
  readonly authenticationMethod?: "bearer" | "dpop";
  readonly dpopAccessToken?: string;
  readonly relayManaged?: true;
}

export type RemoteClientConnectionState =
  | "idle"
  | "connecting"
  | "ready"
  | "reconnecting"
  | "disconnected";

export function redactPairingCredential(pairingUrl: string): string {
  const trimmed = pairingUrl.trim();
  try {
    return stripPairingTokenFromUrl(new URL(trimmed)).toString();
  } catch {
    return trimmed;
  }
}

export function isRelayManagedConnection(
  connection: Pick<SavedRemoteConnection, "authenticationMethod" | "relayManaged">,
): boolean {
  return connection.relayManaged === true || connection.authenticationMethod === "dpop";
}

export function toStableSavedRemoteConnection(
  connection: SavedRemoteConnection,
): SavedRemoteConnection {
  if (!isRelayManagedConnection(connection) || !connection.dpopAccessToken) {
    return connection;
  }

  const { dpopAccessToken: _, ...stableConnection } = connection;
  return stableConnection;
}

export async function bootstrapRemoteConnection(
  input: RemoteConnectionInput,
): Promise<SavedRemoteConnection> {
  if (input.password !== undefined) {
    const url = new URL(input.host.includes("://") ? input.host : `https://${input.host}`);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) {
      throw new Error("Enter a valid server address.");
    }
    const httpBaseUrl = `${url.origin}/`;
    const wsBaseUrl = httpBaseUrl.replace(/^http/, "ws");
    const { descriptor, session } = await mobileRuntime.runPromise(
      Effect.gen(function* () {
        const descriptor = yield* fetchRemoteEnvironmentDescriptor({ httpBaseUrl });
        const session = yield* bootstrapRemotePasswordSession({
          httpBaseUrl,
          password: input.password,
        });
        return { descriptor, session };
      }).pipe(
        Effect.catchIf(isRemoteCredentialRejected, () =>
          Effect.fail(new Error("Incorrect password. Try again.")),
        ),
      ),
    );
    return {
      environmentId: descriptor.environmentId,
      environmentLabel: descriptor.label,
      pairingUrl: httpBaseUrl,
      displayUrl: httpBaseUrl,
      httpBaseUrl,
      wsBaseUrl,
      bearerToken: session.sessionToken,
      accessExpiresAt: DateTime.toDate(session.expiresAt).getTime(),
      authenticationMethod: "bearer",
    };
  }
  const target = resolveRemotePairingTarget({ pairingUrl: input.pairingUrl });

  const { descriptor, bootstrap } = await mobileRuntime.runPromise(
    Effect.gen(function* () {
      const descriptor = yield* fetchRemoteEnvironmentDescriptor({
        httpBaseUrl: target.httpBaseUrl,
      });
      if (!descriptor.capabilities.durableDeviceAuthorization) {
        const bootstrap = yield* bootstrapRemoteBearerSession({
          httpBaseUrl: target.httpBaseUrl,
          credential: target.credential,
          clientMetadata: mobileAuthClientMetadata(),
        });
        return { descriptor, bootstrap };
      }
      const signer = yield* ManagedRelayDpopSigner;
      const dpopProof = yield* signer.createProof({
        method: "POST",
        url: remoteEndpointUrl(target.httpBaseUrl, "/oauth/token"),
      });
      const bootstrap = yield* exchangeRemoteDpopAccessToken({
        httpBaseUrl: target.httpBaseUrl,
        credential: target.credential,
        clientMetadata: mobileAuthClientMetadata(),
        dpopProof,
        durableDevice: true,
      });
      if (!bootstrap.refresh_token || bootstrap.token_type !== "Bearer")
        return yield* Effect.fail(new Error("Backend did not issue durable device authorization."));
      return { descriptor, bootstrap };
    }),
  );

  return {
    environmentId: descriptor.environmentId,
    environmentLabel: descriptor.label,
    pairingUrl: redactPairingCredential(input.pairingUrl),
    displayUrl: target.httpBaseUrl,
    httpBaseUrl: target.httpBaseUrl,
    wsBaseUrl: target.wsBaseUrl,
    bearerToken: bootstrap.access_token,
    ...(bootstrap.refresh_token
      ? {
          deviceRefreshToken: bootstrap.refresh_token,
          accessExpiresAt: Date.now() + bootstrap.expires_in * 1000,
        }
      : {}),
    authenticationMethod: "bearer",
  };
}
