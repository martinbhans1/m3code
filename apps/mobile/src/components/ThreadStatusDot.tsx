import type { EnvironmentScopedThreadShell } from "@t3tools/client-runtime";
import { View } from "react-native";
import { resolveMobileThreadStatus } from "../lib/threadStatus";

export function ThreadStatusDot(props: {
  thread: EnvironmentScopedThreadShell;
  now: number;
  lastVisitedAt?: string;
}) {
  const status = resolveMobileThreadStatus(props.thread, props.now, props.lastVisitedAt);
  return (
    <View
      accessible={status !== null}
      accessibilityLabel={status?.label}
      style={{
        width: 8,
        height: 8,
        borderRadius: 4,
        backgroundColor: status?.color ?? "transparent",
      }}
    />
  );
}
