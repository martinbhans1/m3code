import Stack from "expo-router/stack";
import { StyleSheet } from "react-native";
import { useResolveClassNames } from "uniwind";
import { useThemeColor } from "../../../../lib/useThemeColor";

export default function ThreadLayout() {
  const sheetStyle = StyleSheet.flatten(useResolveClassNames("bg-sheet"));
  const foreground = useThemeColor("--color-foreground");
  const headerBg = {
    backgroundColor: (sheetStyle as { backgroundColor?: string })?.backgroundColor,
  };

  return (
    <Stack screenOptions={{ headerShown: false }}>
      <Stack.Screen
        name="index"
        options={{
          contentStyle: { backgroundColor: "transparent" },
          headerShown: true,
          headerTransparent: true,
          headerShadowVisible: false,
          headerTitle: "",
        }}
      />
      <Stack.Screen
        name="message"
        options={{
          contentStyle: sheetStyle,
          presentation: "card",
          headerShown: true,
          headerTitle: "Side conversation",
          headerTintColor: foreground,
          headerStyle: headerBg,
          headerBackButtonDisplayMode: "minimal",
        }}
      />
      <Stack.Screen
        name="actions"
        options={{
          contentStyle: sheetStyle,
          presentation: "formSheet",
          sheetAllowedDetents: [0.85, 0.95],
          sheetGrabberVisible: true,
          headerShown: true,
          headerTitle: "Conversation",
          headerTintColor: foreground,
          headerTitleStyle: { color: foreground },
          headerStyle: headerBg,
          headerShadowVisible: false,
        }}
      />
      <Stack.Screen
        name="usage"
        options={{
          contentStyle: sheetStyle,
          presentation: "formSheet",
          sheetAllowedDetents: [0.75, 0.95],
          sheetGrabberVisible: true,
          headerShown: true,
          headerTitle: "Plan usage",
          headerTintColor: foreground,
          headerTitleStyle: { color: foreground, fontFamily: "DMSans_700Bold" },
          headerShadowVisible: false,
          headerStyle: headerBg,
        }}
      />
      <Stack.Screen
        name="git"
        options={{
          contentStyle: sheetStyle,
          gestureEnabled: true,
          headerShown: false,
          presentation: "formSheet" as const,
          sheetAllowedDetents: [0.85],
          sheetGrabberVisible: true,
        }}
      />
      <Stack.Screen
        name="git-confirm"
        options={{
          contentStyle: sheetStyle,
          gestureEnabled: true,
          headerShown: false,
          presentation: "formSheet" as const,
          sheetAllowedDetents: [0.4],
          sheetGrabberVisible: true,
        }}
      />
      <Stack.Screen
        name="followups"
        options={{
          contentStyle: sheetStyle,
          gestureEnabled: true,
          headerShown: false,
          presentation: "formSheet" as const,
          sheetAllowedDetents: [0.85],
          sheetGrabberVisible: true,
        }}
      />
      <Stack.Screen
        name="review"
        options={{
          animation: "slide_from_right",
          contentStyle: sheetStyle,
          headerBackButtonDisplayMode: "minimal",
          headerShown: true,
          headerTitle: "Files changed",
          headerBackTitle: "",
          headerShadowVisible: false,
          headerStyle: headerBg,
        }}
      />
      <Stack.Screen
        name="review-comment"
        options={{
          contentStyle: sheetStyle,
          gestureEnabled: true,
          headerShown: false,
          presentation: "formSheet" as const,
          sheetAllowedDetents: [0.72, 0.92],
          sheetGrabberVisible: true,
        }}
      />
      <Stack.Screen
        name="file"
        options={{
          animation: "slide_from_right",
          contentStyle: sheetStyle,
          headerBackButtonDisplayMode: "minimal",
          headerShown: true,
          headerBackTitle: "",
          headerShadowVisible: false,
          headerStyle: headerBg,
        }}
      />
      <Stack.Screen
        name="attachment"
        options={{
          animation: "slide_from_right",
          contentStyle: sheetStyle,
          headerBackButtonDisplayMode: "minimal",
          headerShown: true,
          headerBackTitle: "",
          headerShadowVisible: false,
          headerStyle: headerBg,
        }}
      />
      <Stack.Screen
        name="terminal"
        options={{
          animation: "slide_from_right",
          contentStyle: { backgroundColor: "#050505" },
          headerBackButtonDisplayMode: "minimal",
          headerShown: true,
          headerShadowVisible: false,
        }}
      />
    </Stack>
  );
}
