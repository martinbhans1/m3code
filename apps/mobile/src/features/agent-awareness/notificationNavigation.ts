import { useEffect, useRef } from "react";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import * as Notifications from "expo-notifications";
import { useRouter } from "expo-router";

import { prefetchThreadDetail } from "../../state/use-thread-detail";
import { routeAgentNotificationResponseOnce } from "./notificationPayload";

function prefetchDeepLinkThread(deepLink: string): void {
  const parts = deepLink.split("/");
  if (parts.length !== 4 || parts[0] !== "" || parts[1] !== "threads") {
    return;
  }
  try {
    const environmentId = decodeURIComponent(parts[2] ?? "");
    const threadId = decodeURIComponent(parts[3] ?? "");
    if (!environmentId || !threadId) {
      return;
    }
    prefetchThreadDetail({
      environmentId: EnvironmentId.make(environmentId),
      threadId: ThreadId.make(threadId),
    });
  } catch {
    // Ignore malformed deep links.
  }
}

export function useAgentNotificationNavigation(): void {
  const router = useRouter();
  const handledResponseIds = useRef(new Set<string>());

  useEffect(() => {
    const handleResponse = (response: Notifications.NotificationResponse): void => {
      routeAgentNotificationResponseOnce({
        handledResponseIds: handledResponseIds.current,
        response,
        navigate: (deepLink) => {
          prefetchDeepLinkThread(deepLink);
          router.push(deepLink as never);
        },
      });
    };

    const subscription = Notifications.addNotificationResponseReceivedListener(handleResponse);
    void Notifications.getLastNotificationResponseAsync()
      .then((response) => {
        if (response) {
          handleResponse(response);
          return Notifications.clearLastNotificationResponseAsync();
        }
        return undefined;
      })
      .catch(() => undefined);

    return () => {
      subscription.remove();
    };
  }, [router]);
}
