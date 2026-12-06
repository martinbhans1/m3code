/**
 * Snoozing a conversation on desktop and web: the actions, the custom date
 * dialog, the header menu, and the collapsed "Snoozed" section of the sidebar.
 *
 * The server does the waking; everything here only asks for a snooze, shows
 * what is snoozed, and wakes one by hand.
 */
import {
  formatSnoozeWake,
  isThreadSnoozed,
  msUntilNextSnoozeWake,
  resolveCustomSnoozeUntil,
  resolveSnoozePresets,
  scopedThreadKey,
  scopeThreadRef,
  snoozeInputValues,
  type ThreadSnoozeFields,
} from "@t3tools/client-runtime";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { AlarmClockIcon, AlarmClockOffIcon, ChevronRightIcon } from "lucide-react";
import { memo, useCallback, useEffect, useId, useMemo, useState } from "react";
import { create } from "zustand";

import { readEnvironmentApi } from "../environmentApi";
import { newCommandId } from "../lib/utils";
import { readLocalApi } from "../localApi";
import { selectSidebarThreadSummaryByRef, useStore } from "../store";
import type { SidebarThreadSummary } from "../types";
import { buildSnoozeContextMenuItems, resolveSnoozeContextMenuChoice } from "./ThreadSnooze.logic";
import { Button } from "./ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "./ui/dialog";
import { Input } from "./ui/input";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "./ui/menu";
import {
  SidebarGroup,
  SidebarMenu,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
  SidebarSeparator,
} from "./ui/sidebar";
import { stackedThreadToast, toastManager } from "./ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "./ui/tooltip";

// setTimeout overflows past ~24.8 days; re-check at least daily instead.
const MAX_WAKE_TIMER_MS = 24 * 60 * 60 * 1000;

/**
 * "Now", for deciding what is snoozed, re-read when the next snooze in `threads`
 * is due. The server wakes it too; this keeps the list right if that event is
 * late (an environment offline at the moment it was due).
 */
export function useSnoozeNowMs(threads: ReadonlyArray<ThreadSnoozeFields>): number {
  const [nowMs, setNowMs] = useState(() => Date.now());
  const nextWakeMs = useMemo(() => msUntilNextSnoozeWake(threads, nowMs), [threads, nowMs]);
  useEffect(() => {
    if (nextWakeMs === null) return;
    const timer = window.setTimeout(
      () => setNowMs(Date.now()),
      Math.min(nextWakeMs + 250, MAX_WAKE_TIMER_MS),
    );
    return () => window.clearTimeout(timer);
  }, [nextWakeMs]);
  return nowMs;
}

// ── Actions ─────────────────────────────────────────────────────────────

const showSnoozeError = (title: string, error: unknown) =>
  toastManager.add(
    stackedThreadToast({
      type: "error",
      title,
      description: error instanceof Error ? error.message : "An error occurred.",
    }),
  );

export async function snoozeThread(target: ScopedThreadRef, snoozedUntil: string): Promise<void> {
  const api = readEnvironmentApi(target.environmentId);
  if (!api) return;
  try {
    await api.orchestration.dispatchCommand({
      type: "thread.snooze",
      commandId: newCommandId(),
      threadId: target.threadId,
      snoozedUntil,
    });
  } catch (error) {
    showSnoozeError("Could not snooze the conversation", error);
  }
}

export async function wakeThread(target: ScopedThreadRef): Promise<void> {
  const api = readEnvironmentApi(target.environmentId);
  if (!api) return;
  try {
    await api.orchestration.dispatchCommand({
      type: "thread.unsnooze",
      commandId: newCommandId(),
      threadId: target.threadId,
    });
  } catch (error) {
    showSnoozeError("Could not wake the conversation", error);
  }
}

interface CustomSnoozeDialogState {
  readonly target: ScopedThreadRef | null;
  readonly open: (target: ScopedThreadRef) => void;
  readonly close: () => void;
}

const useCustomSnoozeDialogStore = create<CustomSnoozeDialogState>((set) => ({
  target: null,
  open: (target) => set({ target }),
  close: () => set({ target: null }),
}));

export const openCustomSnoozeDialog = (target: ScopedThreadRef) =>
  useCustomSnoozeDialogStore.getState().open(target);

/**
 * Snooze entries for a native context menu, and the handler for whatever was
 * clicked. Returns true when the click was a snooze entry.
 */
export function snoozeContextMenuItems(thread: ThreadSnoozeFields) {
  return buildSnoozeContextMenuItems(thread, Date.now());
}

export function handleSnoozeContextMenuClick(
  clicked: string | null,
  target: ScopedThreadRef,
): boolean {
  const choice = resolveSnoozeContextMenuChoice(clicked);
  if (choice === null) return false;
  if (choice.kind === "wake") void wakeThread(target);
  else if (choice.kind === "custom") openCustomSnoozeDialog(target);
  else void snoozeThread(target, choice.snoozedUntil);
  return true;
}

// ── Custom date and time ────────────────────────────────────────────────

/** Mounted once at the app root; opened from any snooze menu. */
export function CustomSnoozeDialog() {
  const target = useCustomSnoozeDialogStore((state) => state.target);
  const close = useCustomSnoozeDialogStore((state) => state.close);
  const [date, setDate] = useState("");
  const [time, setTime] = useState("");
  const formId = useId();

  useEffect(() => {
    if (target === null) return;
    // Prefill with tomorrow morning: the most common "later" a person types.
    const tomorrow = resolveSnoozePresets({ now: Date.now() }).find(
      (preset) => preset.id === "tomorrow-morning",
    );
    const values = snoozeInputValues(
      tomorrow ? Date.parse(tomorrow.snoozedUntil) : Date.now() + 60 * 60_000,
    );
    setDate(values.date);
    setTime(values.time);
  }, [target]);

  const nowMs = Date.now();
  const snoozedUntil = resolveCustomSnoozeUntil({ date, time }, { now: nowMs });

  const submit = () => {
    if (target === null || snoozedUntil === null) return;
    void snoozeThread(target, snoozedUntil);
    close();
  };

  return (
    <Dialog
      open={target !== null}
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogPopup className="max-w-sm">
        <DialogHeader>
          <DialogTitle>Snooze until…</DialogTitle>
          <DialogDescription>
            The conversation leaves your list and comes back at the top at this time, or sooner if
            the agent needs you.
          </DialogDescription>
        </DialogHeader>
        <DialogPanel scrollFade={false}>
          <form
            id={formId}
            className="flex gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              submit();
            }}
          >
            <Input
              aria-label="Date"
              type="date"
              value={date}
              onChange={(event) => setDate(event.target.value)}
            />
            <Input
              aria-label="Time"
              type="time"
              value={time}
              onChange={(event) => setTime(event.target.value)}
            />
          </form>
          <p className="mt-2 text-xs text-muted-foreground">
            {snoozedUntil === null
              ? "Pick a date and time in the future."
              : `Wakes ${formatSnoozeWake(snoozedUntil, { now: nowMs })}`}
          </p>
        </DialogPanel>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={close}>
            Cancel
          </Button>
          <Button type="submit" form={formId} disabled={snoozedUntil === null}>
            Snooze
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

// ── Conversation header ─────────────────────────────────────────────────

/** Snooze button for the conversation header. Hidden until the thread exists on the server. */
export const ThreadSnoozeMenuButton = memo(function ThreadSnoozeMenuButton(props: {
  threadRef: ScopedThreadRef;
}) {
  const { threadRef } = props;
  const summary = useStore((state) => selectSidebarThreadSummaryByRef(state, threadRef));
  const [openedAtMs, setOpenedAtMs] = useState(() => Date.now());
  if (!summary) return null;
  const snoozed = isThreadSnoozed(summary, openedAtMs);
  const presets = resolveSnoozePresets({ now: openedAtMs });
  const label = snoozed
    ? `Snoozed until ${formatSnoozeWake(summary.snoozedUntil!, { now: openedAtMs })}`
    : "Snooze";

  return (
    <Menu onOpenChange={(open) => open && setOpenedAtMs(Date.now())}>
      <Tooltip>
        <TooltipTrigger
          render={
            <MenuTrigger
              render={
                <Button
                  variant="ghost"
                  size="xs"
                  aria-label={label}
                  className={snoozed ? "text-amber-600 dark:text-amber-400" : undefined}
                />
              }
            />
          }
        >
          <AlarmClockIcon className="size-3.5" />
        </TooltipTrigger>
        <TooltipPopup side="bottom">{label}</TooltipPopup>
      </Tooltip>
      <MenuPopup align="end" className="min-w-56">
        {snoozed ? (
          <MenuItem onClick={() => void wakeThread(threadRef)}>
            <AlarmClockOffIcon className="size-3.5" />
            Wake now
          </MenuItem>
        ) : (
          <>
            {presets.map((preset) => (
              <MenuItem
                key={preset.id}
                onClick={() => void snoozeThread(threadRef, preset.snoozedUntil)}
              >
                <span className="flex-1">{preset.label}</span>
                {preset.detail ? (
                  <span className="text-xs text-muted-foreground">{preset.detail}</span>
                ) : null}
              </MenuItem>
            ))}
            <MenuSeparator />
            <MenuItem onClick={() => openCustomSnoozeDialog(threadRef)}>
              Custom date and time…
            </MenuItem>
          </>
        )}
      </MenuPopup>
    </Menu>
  );
});

// ── Sidebar section ─────────────────────────────────────────────────────

/**
 * The conversations put away for later, collapsed by default under the
 * project list. Each row says when it wakes and can be woken by hand.
 */
export const SidebarSnoozedSection = memo(function SidebarSnoozedSection(props: {
  threads: readonly SidebarThreadSummary[];
  nowMs: number;
  activeRouteThreadKey: string | null;
  navigateToThread: (threadRef: ScopedThreadRef) => void;
}) {
  const { threads, nowMs, activeRouteThreadKey, navigateToThread } = props;
  const [expanded, setExpanded] = useState(false);
  if (threads.length === 0) return null;

  return (
    <>
      <SidebarSeparator />
      <SidebarGroup className="px-2 py-2" data-testid="sidebar-snoozed-section">
        <button
          type="button"
          aria-expanded={expanded}
          className="mb-1 flex h-6 w-full items-center gap-2 rounded-md px-2 text-[10px] font-medium uppercase tracking-wider text-muted-foreground/60 hover:text-muted-foreground"
          onClick={() => setExpanded((value) => !value)}
        >
          <ChevronRightIcon
            className={`size-3 transition-transform ${expanded ? "rotate-90" : ""}`}
          />
          <AlarmClockIcon className="size-3" />
          <span>Snoozed</span>
          <span className="ml-auto tabular-nums">{threads.length}</span>
        </button>
        {expanded ? (
          <SidebarMenu>
            <SidebarMenuSub className="mx-0.5 gap-0.5 px-1 py-0 sm:mx-1 sm:px-1.5">
              {threads.map((thread) => (
                <SidebarSnoozedThreadRow
                  key={scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id))}
                  thread={thread}
                  nowMs={nowMs}
                  activeRouteThreadKey={activeRouteThreadKey}
                  navigateToThread={navigateToThread}
                />
              ))}
            </SidebarMenuSub>
          </SidebarMenu>
        ) : null}
      </SidebarGroup>
    </>
  );
});

const SidebarSnoozedThreadRow = memo(function SidebarSnoozedThreadRow(props: {
  thread: SidebarThreadSummary;
  nowMs: number;
  activeRouteThreadKey: string | null;
  navigateToThread: (threadRef: ScopedThreadRef) => void;
}) {
  const { thread, nowMs, activeRouteThreadKey, navigateToThread } = props;
  const threadRef = scopeThreadRef(thread.environmentId, thread.id);
  const isActive = activeRouteThreadKey === scopedThreadKey(threadRef);
  const wakeLabel = formatSnoozeWake(thread.snoozedUntil!, { now: nowMs });

  const onContextMenu = useCallback(
    (event: React.MouseEvent) => {
      event.preventDefault();
      const api = readLocalApi();
      if (!api) return;
      void (async () => {
        const clicked = await api.contextMenu.show(snoozeContextMenuItems(thread), {
          x: event.clientX,
          y: event.clientY,
        });
        handleSnoozeContextMenuClick(clicked, threadRef);
      })();
    },
    [thread, threadRef],
  );

  return (
    <SidebarMenuSubItem className="flex w-full items-center gap-0.5">
      <SidebarMenuSubButton
        render={<button type="button" />}
        data-thread-item
        data-thread-selection-safe
        size="sm"
        isActive={isActive}
        className="min-w-0 flex-1 gap-1.5"
        onClick={() => navigateToThread(threadRef)}
        onContextMenu={onContextMenu}
      >
        <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
          {thread.title}
        </span>
        <span
          className="ml-auto shrink-0 text-[10px] tabular-nums text-muted-foreground/60"
          title={`Wakes ${wakeLabel}`}
        >
          {wakeLabel}
        </span>
      </SidebarMenuSubButton>
      <Tooltip>
        <TooltipTrigger
          render={
            <button
              type="button"
              aria-label={`Wake ${thread.title} now`}
              className="inline-flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground/60 hover:bg-accent hover:text-foreground"
              onClick={() => void wakeThread(threadRef)}
            />
          }
        >
          <AlarmClockOffIcon className="size-3" />
        </TooltipTrigger>
        <TooltipPopup side="right">Wake now</TooltipPopup>
      </Tooltip>
    </SidebarMenuSubItem>
  );
});
