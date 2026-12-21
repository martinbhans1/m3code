import { useEffect, useRef, type ReactNode } from "react";
import { useNavigate } from "@tanstack/react-router";

import { threadWindow } from "../threadWindow";
import ThreadSidebar from "./Sidebar";
import { DesktopRestartHost } from "./DesktopRestart";
import { RecentThreadSwitcher } from "./RecentThreadSwitcher";
import { StarfieldCanvas } from "./StarfieldCanvas";
import { SidebarSwipeGesture } from "./SidebarSwipeGesture";
import { Sidebar, SidebarProvider, SidebarRail } from "./ui/sidebar";
import {
  clearShortcutModifierState,
  syncShortcutModifierStateFromKeyboardEvent,
} from "../shortcutModifierState";

const THREAD_SIDEBAR_WIDTH_STORAGE_KEY = "chat_thread_sidebar_width";
const THREAD_SIDEBAR_MIN_WIDTH = 13 * 16;
const THREAD_MAIN_CONTENT_MIN_WIDTH = 40 * 16;
export function AppSidebarLayout({ children }: { children: ReactNode }) {
  const navigate = useNavigate();
  const shellRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const shell = shellRef.current;
    if (!shell) return;
    const syncAmbientVisibility = () => {
      shell.dataset.ambientPaused = String(document.hidden);
    };
    syncAmbientVisibility();
    document.addEventListener("visibilitychange", syncAmbientVisibility);
    return () => {
      document.removeEventListener("visibilitychange", syncAmbientVisibility);
    };
  }, []);

  useEffect(() => {
    const onWindowKeyDown = (event: KeyboardEvent) => {
      syncShortcutModifierStateFromKeyboardEvent(event);
    };
    const onWindowKeyUp = (event: KeyboardEvent) => {
      syncShortcutModifierStateFromKeyboardEvent(event);
    };
    const onWindowBlur = () => {
      clearShortcutModifierState();
    };

    window.addEventListener("keydown", onWindowKeyDown, true);
    window.addEventListener("keyup", onWindowKeyUp, true);
    window.addEventListener("blur", onWindowBlur);

    return () => {
      window.removeEventListener("keydown", onWindowKeyDown, true);
      window.removeEventListener("keyup", onWindowKeyUp, true);
      window.removeEventListener("blur", onWindowBlur);
    };
  }, []);

  useEffect(() => {
    const onMenuAction = window.desktopBridge?.onMenuAction;
    if (typeof onMenuAction !== "function") {
      return;
    }

    const unsubscribe = onMenuAction((action) => {
      if (action === "open-settings") {
        void navigate({ to: "/settings" });
      }
    });

    return () => {
      unsubscribe?.();
    };
  }, [navigate]);

  return (
    <SidebarProvider
      ref={shellRef}
      className="app-ambient-shell h-dvh! min-h-0!"
      defaultOpen={!threadWindow}
    >
      {!threadWindow ? <RecentThreadSwitcher /> : null}
      <DesktopRestartHost />
      <StarfieldCanvas />
      <SidebarSwipeGesture />
      <Sidebar
        side="left"
        collapsible="offcanvas"
        className="app-ambient-sidebar border-r-0 bg-transparent text-foreground"
        resizable={{
          minWidth: THREAD_SIDEBAR_MIN_WIDTH,
          shouldAcceptWidth: ({ nextWidth, wrapper }) =>
            wrapper.clientWidth - nextWidth >= THREAD_MAIN_CONTENT_MIN_WIDTH,
          storageKey: THREAD_SIDEBAR_WIDTH_STORAGE_KEY,
        }}
      >
        <ThreadSidebar />
        <SidebarRail />
      </Sidebar>
      {children}
    </SidebarProvider>
  );
}
