import { SymbolView } from "expo-symbols";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Modal, Pressable, useWindowDimensions, View } from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Animated, {
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import { useThemeColor } from "../../lib/useThemeColor";

import { AppText as Text } from "../../components/AppText";
import { HomeScreen } from "../home/HomeScreen";
import { useRemoteCatalog } from "../../state/use-remote-catalog";
import { useRemoteEnvironmentState } from "../../state/use-remote-environment-registry";
import type {
  EnvironmentScopedProjectShell,
  EnvironmentScopedThreadShell,
} from "@t3tools/client-runtime";

// The drawer is a quick switcher: no tag narrowing, and completed work stays listed.
const NO_SELECTED_TAGS: Readonly<Record<string, ReadonlyArray<string>>> = {};

export function ThreadNavigationDrawer(props: {
  readonly visible: boolean;
  readonly projects: ReadonlyArray<EnvironmentScopedProjectShell>;
  readonly threads: ReadonlyArray<EnvironmentScopedThreadShell>;
  readonly selectedThreadKey: string | null;
  readonly onClose: () => void;
  readonly onAddConnection: () => void;
  readonly onSelectThread: (thread: EnvironmentScopedThreadShell) => void;
  readonly onStartNewTask: () => void;
  readonly onNewThread: (project: EnvironmentScopedProjectShell) => void;
}) {
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const drawerWidth = Math.min(width * 0.84, 360);
  const [mounted, setMounted] = useState(props.visible);
  const translateX = useSharedValue(-drawerWidth);
  const overlayOpacity = useSharedValue(0);

  const backdropColor = useThemeColor("--color-backdrop");
  const drawerBg = useThemeColor("--color-drawer");
  const drawerShadow = useThemeColor("--color-drawer-shadow");
  const primaryForeground = useThemeColor("--color-primary-foreground");
  const { state: catalogState, serverConfigByEnvironmentId } = useRemoteCatalog();
  const { savedConnectionsById } = useRemoteEnvironmentState();

  useEffect(() => {
    if (props.visible) {
      setMounted(true);
      translateX.value = withTiming(0, { duration: 240 });
      overlayOpacity.value = withTiming(1, { duration: 220 });
      return;
    }

    overlayOpacity.value = withTiming(0, { duration: 180 });
    translateX.value = withTiming(-drawerWidth, { duration: 220 }, (finished) => {
      if (finished) {
        runOnJS(setMounted)(false);
      }
    });
  }, [drawerWidth, overlayOpacity, props.visible, translateX]);

  const closeDrawer = useCallback(() => {
    props.onClose();
  }, [props]);

  const panGesture = useMemo(
    () =>
      Gesture.Pan()
        .activeOffsetX([-12, 12])
        .failOffsetY([-24, 24])
        .onUpdate((event) => {
          translateX.value = Math.min(0, event.translationX);
        })
        .onEnd((event) => {
          const shouldClose = event.translationX < -drawerWidth * 0.2 || event.velocityX < -500;
          if (shouldClose) {
            runOnJS(closeDrawer)();
            return;
          }

          translateX.value = withTiming(0, { duration: 180 });
        }),
    [closeDrawer, drawerWidth, translateX],
  );

  const drawerStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: translateX.value }],
  }));

  const backdropStyle = useAnimatedStyle(() => ({
    opacity: overlayOpacity.value,
  }));

  if (!mounted) {
    return null;
  }

  return (
    <Modal transparent visible={mounted} onRequestClose={props.onClose} statusBarTranslucent>
      <View style={{ flex: 1 }}>
        <Animated.View
          pointerEvents="none"
          style={[
            {
              position: "absolute",
              left: 0,
              right: 0,
              top: 0,
              bottom: 0,
              backgroundColor: backdropColor,
            },
            backdropStyle,
          ]}
        />
        <Pressable
          style={{ position: "absolute", left: 0, right: 0, top: 0, bottom: 0 }}
          onPress={props.onClose}
        />

        <GestureDetector gesture={panGesture}>
          <Animated.View
            style={[
              {
                position: "absolute",
                left: 0,
                top: 0,
                bottom: 0,
                width: drawerWidth,
                backgroundColor: drawerBg,
                paddingTop: insets.top + 10,
                paddingBottom: Math.max(insets.bottom, 18),
                boxShadow: `20px 0 36px ${String(drawerShadow)}`,
              },
              drawerStyle,
            ]}
          >
            <View className="flex-row items-center justify-between px-4 pb-5">
              <Text className="text-[26px] font-t3-bold">Threads</Text>
              <Pressable
                onPress={() => {
                  props.onClose();
                  props.onStartNewTask();
                }}
                className="h-11 w-11 items-center justify-center rounded-full bg-primary"
              >
                <SymbolView
                  name="square.and.pencil"
                  size={17}
                  tintColor={primaryForeground}
                  type="monochrome"
                />
              </Pressable>
            </View>

            <HomeScreen
              projects={props.projects}
              threads={props.threads}
              catalogState={catalogState}
              serverConfigByEnvironmentId={serverConfigByEnvironmentId}
              savedConnectionsById={savedConnectionsById}
              searchQuery=""
              hideCompleted={false}
              selectedTagsByProject={NO_SELECTED_TAGS}
              selectedThreadKey={props.selectedThreadKey}
              onAddConnection={() => {
                props.onClose();
                props.onAddConnection();
              }}
              onSelectThread={(thread) => {
                props.onSelectThread(thread);
                props.onClose();
              }}
              // The drawer has no search box, so message search never runs here.
              onSelectSearchResult={() => {}}
              onNewThread={(project) => {
                props.onClose();
                props.onNewThread(project);
              }}
            />
          </Animated.View>
        </GestureDetector>
      </View>
    </Modal>
  );
}
