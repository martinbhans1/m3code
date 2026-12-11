import type { MenuView } from "@react-native-menu/menu";
import { useState, type ComponentProps, type ReactNode } from "react";
import { Keyboard, Modal, Pressable, ScrollView, View } from "react-native";
import { SymbolView } from "expo-symbols";
import { useThemeColor } from "../lib/useThemeColor";

import { cn } from "../lib/cn";
import { AppText as Text } from "./AppText";

export function ControlPill(props: {
  readonly icon?: ComponentProps<typeof SymbolView>["name"];
  readonly iconNode?: ReactNode;
  readonly label?: string;
  readonly accessibilityLabel?: string;
  readonly onPress?: () => void;
  readonly variant?: "circle" | "pill" | "primary" | "danger";
  readonly disabled?: boolean;
}) {
  const variant = props.variant ?? "circle";

  const iconColor = useThemeColor("--color-icon");
  const iconSubtle = useThemeColor("--color-icon-subtle");
  const primaryFg = useThemeColor("--color-primary-foreground");
  const dangerFg = useThemeColor("--color-danger-foreground");
  const iconTintColor =
    variant === "primary"
      ? props.disabled
        ? iconSubtle
        : primaryFg
      : variant === "danger"
        ? dangerFg
        : iconColor;

  const isCircle =
    variant === "circle" || variant === "danger" || (variant === "primary" && !props.label);
  const containerClassName = cn(
    isCircle
      ? "h-11 w-11 items-center justify-center rounded-full"
      : variant === "primary"
        ? "h-11 flex-row items-center justify-center gap-2 rounded-full px-5"
        : "h-11 flex-row items-center justify-center gap-2 rounded-full px-3.5",
    variant === "primary"
      ? props.disabled
        ? "bg-subtle-strong"
        : "bg-primary"
      : variant === "danger"
        ? "bg-danger"
        : "bg-subtle",
  );
  const labelClassName = cn(
    "text-center text-[12px] font-t3-bold",
    variant === "primary"
      ? props.disabled
        ? "text-foreground-muted"
        : "text-primary-foreground"
      : "",
  );

  return (
    <Pressable
      accessibilityLabel={props.accessibilityLabel ?? props.label}
      accessibilityRole="button"
      onPress={props.onPress}
      disabled={props.disabled}
      className={containerClassName}
    >
      {props.iconNode ? (
        <View className="h-4 w-4 items-center justify-center">{props.iconNode}</View>
      ) : props.icon ? (
        <SymbolView name={props.icon} size={16} tintColor={iconTintColor} type="monochrome" />
      ) : null}
      {props.label ? <Text className={labelClassName}>{props.label}</Text> : null}
    </Pressable>
  );
}

export function ControlPillMenu(
  props: Omit<ComponentProps<typeof MenuView>, "children" | "style" | "themeVariant"> & {
    readonly children: ReactNode;
    readonly onOpenChange?: (open: boolean) => void;
  },
) {
  const [open, setOpen] = useState(false);
  const [path, setPath] = useState<number[]>([]);
  const foreground = useThemeColor("--color-foreground");
  let actions = props.actions ?? [];
  let title = props.title ?? "Choose an option";
  for (const index of path) {
    const parent = actions[index];
    title = parent?.title ?? title;
    actions = parent?.subactions ?? [];
  }
  const close = () => {
    setOpen(false);
    setPath([]);
    props.onOpenChange?.(false);
  };

  // A native MenuView can present from the root controller behind a formSheet.
  // React Native's modal presents above the current sheet on both platforms.
  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={props.title ?? "Choose an option"}
        onPress={() => {
          props.onOpenChange?.(true);
          Keyboard.dismiss();
          setPath([]);
          setOpen(true);
        }}
      >
        <View pointerEvents="none">{props.children}</View>
      </Pressable>
      <Modal
        visible={open}
        transparent
        animationType="fade"
        presentationStyle="overFullScreen"
        onRequestClose={close}
      >
        <View style={{ flex: 1, justifyContent: "center", padding: 24 }}>
          <Pressable
            accessibilityLabel="Dismiss menu"
            onPress={close}
            style={{ position: "absolute", inset: 0, backgroundColor: "rgba(0,0,0,0.55)" }}
          />
          <View
            className="rounded-[24px] bg-sheet"
            style={{ maxHeight: "75%", overflow: "hidden" }}
            accessibilityViewIsModal
          >
            <View className="flex-row items-center justify-between px-5 py-4">
              <Pressable
                accessibilityLabel={path.length ? "Back to options" : "Close menu"}
                onPress={() => (path.length ? setPath(path.slice(0, -1)) : close())}
                hitSlop={12}
              >
                <SymbolView
                  name={path.length ? "chevron.left" : "xmark"}
                  size={18}
                  tintColor={foreground}
                />
              </Pressable>
              <Text className="flex-1 px-4 text-center text-[17px] font-t3-bold">{title}</Text>
            </View>
            <ScrollView keyboardShouldPersistTaps="handled">
              {actions
                .filter((action) => !action.attributes?.hidden)
                .map((action) => {
                  const index = actions.indexOf(action);
                  return (
                    <Pressable
                      key={action.id ?? index}
                      disabled={action.attributes?.disabled}
                      accessibilityRole="button"
                      accessibilityState={{
                        disabled: action.attributes?.disabled,
                        selected: action.state === "on",
                      }}
                      className="flex-row items-center gap-3 px-5 py-4"
                      style={{ opacity: action.attributes?.disabled ? 0.4 : 1 }}
                      onPress={() => {
                        if (action.subactions?.length) {
                          setPath([...path, index]);
                          return;
                        }
                        close();
                        props.onPressAction?.({ nativeEvent: { event: action.id ?? "" } });
                      }}
                    >
                      <View className="flex-1">
                        <Text className="text-[16px]">{action.title}</Text>
                        {action.subtitle ? (
                          <Text className="text-[12px] text-foreground-muted">
                            {action.subtitle}
                          </Text>
                        ) : null}
                      </View>
                      {action.subactions?.length || action.state === "on" ? (
                        <SymbolView
                          name={action.subactions?.length ? "chevron.right" : "checkmark"}
                          size={16}
                          tintColor={foreground}
                        />
                      ) : null}
                    </Pressable>
                  );
                })}
            </ScrollView>
          </View>
        </View>
      </Modal>
    </>
  );
}
