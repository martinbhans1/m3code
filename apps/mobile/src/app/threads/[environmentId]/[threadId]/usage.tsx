import { useLocalSearchParams } from "expo-router";
import { EnvironmentId } from "@t3tools/contracts";
import { ProviderUsageScreen } from "../../../../features/threads/ProviderUsageScreen";
export default function ThreadUsageRoute() {
  const { environmentId } = useLocalSearchParams<{ environmentId: string }>();
  return <ProviderUsageScreen showContext environmentId={EnvironmentId.make(environmentId)} />;
}
