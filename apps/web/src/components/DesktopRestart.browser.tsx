import "../index.css";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { cleanup, render } from "vitest-browser-react";
import type { SidebarThreadSummary } from "../types";
const fixture = vi.hoisted(() => ({
  phase: "connected",
  threads: {} as Record<string, SidebarThreadSummary>,
  notify: vi.fn(),
  toast: vi.fn(),
  refresh: () => {},
}));
vi.mock("../environments/primary/context", () => ({ usePrimaryEnvironmentId: () => "local" }));
vi.mock("../lib/systemNotifications", () => ({
  focusAppWindow: vi.fn(),
  showSystemNotification: fixture.notify,
}));
vi.mock("../rpc/wsConnectionState", () => ({ useWsConnectionStatus: () => fixture }));
vi.mock("../store", async () => {
  const { create } = await import("zustand");
  const useRefresh = create(() => ({ version: 0 }));
  fixture.refresh = () => useRefresh.setState(({ version }) => ({ version: version + 1 }));
  return {
    useStore: (selector: (state: unknown) => unknown) => selector(useRefresh()),
    selectEnvironmentState: () => ({
      bootstrapComplete: true,
      sidebarThreadSummaryById: fixture.threads,
    }),
  };
});
vi.mock("./ui/toast", () => ({
  toastManager: { add: fixture.toast },
  stackedThreadToast: (input: unknown) => input,
}));
import {
  confirmDesktopInstall,
  countActiveWork,
  DesktopRestartHost,
  RestartWarning,
} from "./DesktopRestart";

function thread(status: string, runningSubagentCount = 0) {
  return {
    session: { status, orchestrationStatus: status, updatedAt: new Date().toISOString() },
    runningSubagentCount,
  } as SidebarThreadSummary;
}
beforeEach(() => {
  vi.clearAllMocks();
  fixture.phase = "connected";
  fixture.threads = { main: thread("running"), side: { ...thread("ready", 2), sideChat: true } };
});
afterEach(() => cleanup());

it("counts active turns, blocked chats and surviving subagents independently", () => {
  expect(
    countActiveWork(
      [
        ...Object.values(fixture.threads),
        { ...thread("ready"), hasPendingApprovals: true },
        thread("closed", 4),
      ],
      Date.now(),
    ),
  ).toEqual({ conversations: 2, subagents: 2 });
});

it("deferring drops the install callback, waits for a connection and only notifies once", async () => {
  const install = vi.fn();
  confirmDesktopInstall("Restart?", install);
  const view = await render(<DesktopRestartHost />);
  await expect
    .element(page.getByText(/1 active local conversation and 2 running subagents/))
    .toBeVisible();
  await page.getByRole("button", { name: "Notify when idle" }).click();
  fixture.phase = "disconnected";
  fixture.threads = {};
  fixture.refresh();
  await view.rerender(
    <>
      <DesktopRestartHost />
      <RestartWarning />
    </>,
  );
  await expect.element(page.getByText(/Cannot verify local activity/)).toBeVisible();
  expect(fixture.notify).not.toHaveBeenCalled();
  fixture.phase = "connected";
  fixture.refresh();
  await view.rerender(
    <>
      <DesktopRestartHost />
      <RestartWarning />
    </>,
  );
  await expect.element(page.getByText(/No active local/)).toBeVisible();
  await vi.waitFor(() => expect(fixture.notify).toHaveBeenCalledOnce(), { timeout: 5000 });
  expect(fixture.toast).toHaveBeenCalledOnce();
  expect(install).not.toHaveBeenCalled();
}, 10000);

it("refreshes the warning and requires an explicit install click", async () => {
  const install = vi.fn();
  confirmDesktopInstall("Restart?", install);
  const view = await render(<DesktopRestartHost />);
  fixture.threads = {};
  fixture.refresh();
  await view.rerender(<DesktopRestartHost />);
  await expect.element(page.getByText(/No active local/)).toBeVisible();
  expect(install).not.toHaveBeenCalled();
  await page.getByRole("button", { name: "Install and restart" }).click();
  expect(install).toHaveBeenCalledOnce();
});
