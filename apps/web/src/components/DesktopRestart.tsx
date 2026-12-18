import { useEffect, useState } from "react";
import { create } from "zustand";
import { usePrimaryEnvironmentId } from "../environments/primary/context";
import { focusAppWindow, showSystemNotification } from "../lib/systemNotifications";
import { useWsConnectionStatus } from "../rpc/wsConnectionState";
import { selectEnvironmentState, useStore } from "../store";
import type { SidebarThreadSummary } from "../types";
import { hasLiveSubagents } from "./Sidebar.logic";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "./ui/alert-dialog";
import { Button } from "./ui/button";
import { stackedThreadToast, toastManager } from "./ui/toast";

interface RestartState {
  reminder: boolean;
  install: { title: string; confirm: () => void } | null;
}
const useRestart = create<RestartState>(() => ({ reminder: false, install: null }));

export function confirmDesktopInstall(title: string, confirm: () => void) {
  useRestart.setState({ install: { title, confirm } });
}

export function countActiveWork(threads: readonly SidebarThreadSummary[], now: number) {
  let conversations = 0;
  let subagents = 0;
  for (const thread of threads) {
    if (
      thread.session?.status === "running" ||
      thread.session?.status === "connecting" ||
      thread.hasPendingApprovals ||
      thread.hasPendingUserInput
    )
      conversations++;
    if (hasLiveSubagents(thread, now)) subagents += thread.runningSubagentCount;
  }
  return { conversations, subagents };
}

function useActiveWork() {
  const id = usePrimaryEnvironmentId();
  const connected = useWsConnectionStatus().phase === "connected";
  const ready = useStore((state) => selectEnvironmentState(state, id).bootstrapComplete);
  const summaries = useStore((state) => selectEnvironmentState(state, id).sidebarThreadSummaryById);
  // Recheck silent subagents even when the shell receives no further events.
  const [, tick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => tick((n) => n + 1), 30_000);
    return () => clearInterval(timer);
  }, []);
  if (!id || !connected || !ready) return null;
  return countActiveWork(Object.values(summaries), Date.now());
}

function IdleReminder() {
  const work = useActiveWork();
  const idle = work !== null && work.conversations === 0 && work.subagents === 0;
  useEffect(() => {
    if (!idle) return;
    // A turn can settle just before the next queued one starts.
    const timer = setTimeout(() => {
      if (!useRestart.getState().reminder) return;
      useRestart.setState({ reminder: false });
      const title = "Local conversations are idle";
      const description = "Check for new work before running the installer or restarting M3 Code.";
      toastManager.add(stackedThreadToast({ type: "success", title, description }));
      showSystemNotification({
        title,
        body: description,
        tag: "m3code-idle",
        onActivate: focusAppWindow,
      });
    }, 3000);
    return () => clearTimeout(timer);
  }, [idle]);
  return null;
}

export function RestartWarning({ onDefer }: { onDefer?: () => void }) {
  const work = useActiveWork();
  const armed = useRestart((state) => state.reminder);
  const idle = work !== null && !work.conversations && !work.subagents;
  return (
    <div className="space-y-2 text-sm">
      <p role="status" className={idle ? "text-muted-foreground" : "text-warning"}>
        {!work
          ? "Cannot verify local activity while disconnected or syncing."
          : idle
            ? "No active local conversations or subagents."
            : `${work.conversations} active local conversation${work.conversations === 1 ? "" : "s"} and ${work.subagents} running subagent${work.subagents === 1 ? "" : "s"}. Restarting can interrupt this work.`}
      </p>
      {armed || !idle ? (
        <Button
          size="xs"
          variant="outline"
          onClick={() => {
            useRestart.setState({ reminder: !armed });
            if (!armed) onDefer?.();
          }}
        >
          {armed ? "Cancel idle reminder" : "Notify when idle"}
        </Button>
      ) : null}
    </div>
  );
}

// An idle notification never holds an install callback. Only the explicit
// confirmation button below may start an install.
export function DesktopRestartHost() {
  const { install, reminder } = useRestart();
  const dismiss = () => useRestart.setState({ install: null });
  return (
    <>
      {reminder ? <IdleReminder /> : null}
      {install ? (
        <AlertDialog
          open
          onOpenChange={(open) => {
            if (!open) dismiss();
          }}
        >
          <AlertDialogPopup>
            <AlertDialogHeader>
              <AlertDialogTitle>{install.title}</AlertDialogTitle>
              <AlertDialogDescription>
                Any running tasks will be interrupted.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <RestartWarning onDefer={dismiss} />
            <AlertDialogFooter>
              <AlertDialogClose render={<Button variant="outline" />}>Cancel</AlertDialogClose>
              <Button
                variant="destructive"
                onClick={() => {
                  dismiss();
                  install.confirm();
                }}
              >
                Install and restart
              </Button>
            </AlertDialogFooter>
          </AlertDialogPopup>
        </AlertDialog>
      ) : null}
    </>
  );
}
