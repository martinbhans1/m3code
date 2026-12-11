import { View } from "react-native";
import type { OrchestrationThread } from "@t3tools/contracts";
import {
  deriveLatestContextWindowSnapshot,
  formatContextWindowTokens,
} from "@t3tools/shared/contextWindow";
import { AppText as Text } from "../../components/AppText";
export function ContextWindowCard({ thread }: { thread: OrchestrationThread | null }) {
  const usage = thread ? deriveLatestContextWindowSnapshot(thread.activities) : null;
  return (
    <View className="gap-3 rounded-2xl bg-card p-4">
      <Text className="text-[17px] font-t3-bold text-foreground">Conversation context</Text>
      {!usage ? (
        <Text className="text-foreground-muted">
          The provider has not reported context usage for this conversation yet.
        </Text>
      ) : (
        <>
          <Text className="text-foreground">
            {formatContextWindowTokens(usage.usedTokens)} tokens used
            {usage.maxTokens == null
              ? " · limit not reported"
              : ` of ${formatContextWindowTokens(usage.maxTokens)}`}
          </Text>
          {usage.usedPercentage !== null ? (
            <>
              <View
                accessibilityRole="progressbar"
                accessibilityLabel="Conversation context used"
                accessibilityValue={{ min: 0, max: 100, now: usage.usedPercentage }}
                className="h-2 overflow-hidden rounded-full bg-subtle"
              >
                <View
                  style={{
                    width: `${usage.usedPercentage}%`,
                    height: "100%",
                    backgroundColor: usage.usedPercentage >= 90 ? "#d97706" : "#3b82f6",
                  }}
                />
              </View>
              <Text className="text-foreground-muted">
                {Math.round(usage.usedPercentage)}% used ·{" "}
                {formatContextWindowTokens(usage.remainingTokens)} tokens remaining
              </Text>
            </>
          ) : null}
          <Text className="text-[12px] text-foreground-muted">
            {usage.compactsAutomatically ? "The agent compacts context automatically. " : ""}Last
            reported {new Date(usage.updatedAt).toLocaleTimeString()}
          </Text>
        </>
      )}
    </View>
  );
}
