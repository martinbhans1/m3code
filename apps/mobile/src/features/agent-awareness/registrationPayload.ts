import type { RelayDeviceRegistrationRequest } from "@t3tools/contracts/relay";

import type { MobilePreferences } from "../../lib/storage";

export function makeRelayDeviceRegistrationRequest(input: {
  readonly deviceId: string;
  readonly label: string;
  readonly iosMajorVersion: number;
  readonly appVersion?: string;
  readonly pushToken?: string;
  readonly pushToStartToken?: string;
  readonly notificationsEnabled: boolean;
  readonly preferences: MobilePreferences;
}): RelayDeviceRegistrationRequest {
  const liveActivitiesEnabled = input.preferences.liveActivitiesEnabled !== false;
  return {
    deviceId: input.deviceId,
    label: input.label,
    platform: "ios",
    iosMajorVersion: input.iosMajorVersion,
    appVersion: input.appVersion,
    ...(input.pushToken ? { pushToken: input.pushToken } : {}),
    ...(input.pushToStartToken ? { pushToStartToken: input.pushToStartToken } : {}),
    preferences: {
      liveActivitiesEnabled,
      notificationsEnabled:
        input.notificationsEnabled && input.preferences.notificationsEnabled !== false,
      notifyOnApproval: input.preferences.notifyOnApproval !== false,
      notifyOnInput: input.preferences.notifyOnInput !== false,
      notifyOnCompletion: input.preferences.notifyOnCompletion !== false,
      notifyOnFailure: input.preferences.notifyOnFailure !== false,
    },
  };
}
