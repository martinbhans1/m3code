import "../index.css";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { cleanup, render } from "vitest-browser-react";
const router = vi.hoisted(() => ({ environmentId: "first", threadId: "one", navigate: vi.fn() }));
vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => router.navigate,
  useParams: () => router,
}));
vi.mock("../store", () => ({
  useStore: { getState: () => ({}) },
  selectProjectByRef: () => ({ name: "Project" }),
  selectSidebarThreadSummaryByRef: (_: unknown, ref: typeof router) => ({
    title: ref.environmentId + ref.threadId,
    archivedAt: ref.threadId === "archived" ? "yesterday" : null,
  }),
}));
import { RecentThreadSwitcher } from "./RecentThreadSwitcher";
afterEach(() => cleanup());

it("cycles a stable scoped list, skips archives, and opens only on Control release", async () => {
  const view = await render(<RecentThreadSwitcher />);
  for (const id of ["archived", "two", "one"]) {
    router.threadId = id;
    if (id === "one") router.environmentId = "second";
    await view.rerender(<RecentThreadSwitcher />);
  }
  await userEvent.keyboard("{Control>}{Tab}");
  await expect
    .element(page.getByRole("option", { name: /firsttwo/ }))
    .toHaveAttribute("aria-selected", "true");
  await userEvent.keyboard("{Tab}");
  await expect
    .element(page.getByRole("option", { name: /firstone/ }))
    .toHaveAttribute("aria-selected", "true");
  expect(router.navigate).not.toHaveBeenCalled();
  await userEvent.keyboard("{Escape}{/Control}");
  expect(router.navigate).not.toHaveBeenCalled();
  await userEvent.keyboard("{Control>}{Shift>}{Tab}{/Shift}{/Control}");
  expect(router.navigate).toHaveBeenCalledExactlyOnceWith({
    to: "/$environmentId/$threadId",
    params: { environmentId: "first", threadId: "one" },
  });
});
