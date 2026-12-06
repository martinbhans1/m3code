import "../index.css";

import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import { INDEFINITE_SNOOZE_UNTIL } from "@t3tools/client-runtime";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { cleanup, render } from "vitest-browser-react";

const dispatched = vi.hoisted(() => [] as Array<Record<string, unknown>>);
vi.mock("../environmentApi", () => ({
  readEnvironmentApi: () => ({
    orchestration: {
      dispatchCommand: async (command: Record<string, unknown>) => {
        dispatched.push(command);
      },
    },
  }),
}));

vi.mock("~/hooks/useMediaQuery", () => ({
  useIsMobile: () => false,
  useMediaQuery: () => false,
}));

// The header button reads the conversation from the store; feed it directly.
const headerThread = vi.hoisted(() => ({ current: null as unknown }));
vi.mock("../store", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../store")>()),
  selectSidebarThreadSummaryByRef: () => headerThread.current ?? undefined,
}));

import { DEFAULT_INTERACTION_MODE, type SidebarThreadSummary } from "../types";
import { CustomSnoozeDialog, SidebarSnoozedSection, ThreadSnoozeMenuButton } from "./ThreadSnooze";
import { SidebarProvider } from "./ui/sidebar";

const ENVIRONMENT_ID = EnvironmentId.make("environment-local");
const PROJECT_ID = ProjectId.make("project-1");
const HOUR_MS = 60 * 60_000;

function buildThread(id: string, title: string, snoozedUntil: string): SidebarThreadSummary {
  return {
    id: ThreadId.make(id),
    environmentId: ENVIRONMENT_ID,
    projectId: PROJECT_ID,
    title,
    handoffThreadId: null,
    sideChat: false,
    sourceThreadId: null,
    interactionMode: DEFAULT_INTERACTION_MODE,
    session: null,
    createdAt: "2026-08-01T00:00:00.000Z",
    archivedAt: null,
    pinnedAt: null,
    doneAt: null,
    attention: null,
    snoozedUntil,
    snoozeWokeAt: null,
    updatedAt: undefined,
    latestTurn: null,
    branch: null,
    worktreePath: null,
    tags: [],
    latestUserMessageAt: null,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    hasPendingFollowups: false,
    runningSubagentCount: 0,
    hasActionableProposedPlan: false,
  };
}

describe("SidebarSnoozedSection", () => {
  beforeEach(() => {
    dispatched.length = 0;
  });
  afterEach(() => cleanup());

  it("stays collapsed until opened, then lists when each conversation wakes", async () => {
    const nowMs = Date.now();
    const threads = [
      buildThread("thread-soon", "Fix the flaky test", new Date(nowMs + HOUR_MS).toISOString()),
      buildThread("thread-forever", "Someday refactor", INDEFINITE_SNOOZE_UNTIL),
    ];
    await render(
      <SidebarProvider>
        <div style={{ width: 256 }}>
          <SidebarSnoozedSection
            threads={threads}
            nowMs={nowMs}
            activeRouteThreadKey={null}
            navigateToThread={vi.fn()}
          />
        </div>
      </SidebarProvider>,
    );

    const header = page.getByRole("button", { name: /Snoozed/ });
    await expect.element(header).toHaveTextContent("2");
    expect(document.body.textContent).not.toContain("Fix the flaky test");

    await header.click();
    await expect.element(page.getByText("Fix the flaky test")).toBeVisible();
    await expect.element(page.getByText("until you wake it")).toBeVisible();

    await page.getByRole("button", { name: "Wake Fix the flaky test now" }).click();
    expect(dispatched).toEqual([
      expect.objectContaining({ type: "thread.unsnooze", threadId: "thread-soon" }),
    ]);
  });

  it("renders nothing when nothing is snoozed", async () => {
    await render(
      <SidebarProvider>
        <div style={{ width: 256 }}>
          <SidebarSnoozedSection
            threads={[]}
            nowMs={Date.now()}
            activeRouteThreadKey={null}
            navigateToThread={vi.fn()}
          />
        </div>
      </SidebarProvider>,
    );
    expect(document.querySelector('[data-testid="sidebar-snoozed-section"]')).toBeNull();
  });
});

describe("CustomSnoozeDialog", () => {
  beforeEach(() => {
    dispatched.length = 0;
  });
  afterEach(() => cleanup());

  it("snoozes until the typed date and time", async () => {
    const { openCustomSnoozeDialog } = await import("./ThreadSnooze");
    await render(<CustomSnoozeDialog />);
    openCustomSnoozeDialog({ environmentId: ENVIRONMENT_ID, threadId: ThreadId.make("thread-1") });

    const date = page.getByLabelText("Date");
    await expect.element(date).toBeVisible();
    await date.fill("2099-12-24");
    await page.getByLabelText("Time").fill("09:30");
    await page.getByRole("button", { name: "Snooze" }).click();

    expect(dispatched).toEqual([
      expect.objectContaining({
        type: "thread.snooze",
        threadId: "thread-1",
        snoozedUntil: new Date(2099, 11, 24, 9, 30).toISOString(),
      }),
    ]);
  });
});

describe("ThreadSnoozeMenuButton", () => {
  const threadRef = { environmentId: ENVIRONMENT_ID, threadId: ThreadId.make("thread-header") };
  beforeEach(() => {
    dispatched.length = 0;
  });
  afterEach(() => {
    headerThread.current = null;
    cleanup();
  });

  it("snoozes the open conversation from the header menu", async () => {
    headerThread.current = { ...buildThread("thread-header", "Header", ""), snoozedUntil: null };
    await render(<ThreadSnoozeMenuButton threadRef={threadRef} />);

    const before = Date.now();
    await page.getByRole("button", { name: "Snooze" }).click();
    await page.getByRole("menuitem", { name: /1 hour/ }).click();

    expect(dispatched).toHaveLength(1);
    const command = dispatched[0] as { type: string; snoozedUntil: string };
    expect(command.type).toBe("thread.snooze");
    const wakeMs = Date.parse(command.snoozedUntil);
    expect(wakeMs - before).toBeGreaterThanOrEqual(HOUR_MS - 5_000);
    expect(wakeMs - before).toBeLessThanOrEqual(HOUR_MS + 5_000);
  });

  it("offers Wake now while the conversation is snoozed", async () => {
    headerThread.current = buildThread(
      "thread-header",
      "Header",
      new Date(Date.now() + 3 * HOUR_MS).toISOString(),
    );
    await render(<ThreadSnoozeMenuButton threadRef={threadRef} />);

    await page.getByRole("button", { name: /Snoozed until/ }).click();
    await page.getByRole("menuitem", { name: "Wake now" }).click();
    expect(dispatched).toEqual([
      expect.objectContaining({ type: "thread.unsnooze", threadId: "thread-header" }),
    ]);
  });
});
