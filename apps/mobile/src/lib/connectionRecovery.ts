import type { EnvironmentConnectionState } from "@t3tools/client-runtime";

export function shouldRecoverRemoteConnection(input: {
  readonly state: EnvironmentConnectionState;
  readonly hasSession: boolean;
  readonly heartbeatFresh: boolean;
  readonly resumed: boolean;
  readonly bootstrapExpired?: boolean;
}): boolean {
  if (input.state === "connecting" || input.state === "reconnecting")
    return input.bootstrapExpired === true;
  if (input.state === "disconnected" || input.state === "idle" || !input.hasSession) return true;
  return input.resumed && !input.heartbeatFresh;
}
