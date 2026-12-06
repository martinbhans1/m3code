import "../../index.css";

import {
  EnvironmentId,
  type EnvironmentApi,
  type OrchestrationThreadActivity,
  SECRET_REQUEST_REQUESTED_ACTIVITY_KIND,
  ThreadId,
} from "@t3tools/contracts";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { cleanup, render } from "vitest-browser-react";

import { __setEnvironmentApiOverrideForTests } from "../../environmentApi";
import { SecretRequestCards } from "./SecretRequestCards";

const environmentId = EnvironmentId.make("environment-secret-card");
const threadId = ThreadId.make("thread-secret-card");

const activities = [
  {
    id: "activity-1",
    tone: "approval",
    kind: SECRET_REQUEST_REQUESTED_ACTIVITY_KIND,
    summary: "Secret requested: GitHub token",
    payload: {
      secretRequestId: "secret-1",
      label: "GitHub token",
      reason: "Push the release branch",
      placeholder: "ghp_...",
    },
    turnId: null,
    createdAt: "2026-12-01T10:00:00.000Z",
  } as unknown as OrchestrationThreadActivity,
];

const withAnswer = (answer: EnvironmentApi["secretRequests"]["answer"]) =>
  __setEnvironmentApiOverrideForTests(environmentId, {
    secretRequests: { answer },
  } as unknown as EnvironmentApi);

const renderCards = () =>
  render(
    <SecretRequestCards
      environmentId={environmentId}
      threadId={threadId}
      activities={activities}
      latestTurn={null}
    />,
  );

describe("SecretRequestCards", () => {
  afterEach(() => cleanup());

  it("hides what was typed until the eye is pressed, and keeps the caret where it was", async () => {
    withAnswer(vi.fn(async () => undefined));
    await renderCards();
    const field = page.getByLabelText("GitHub token", { exact: true });
    await field.fill("hunter2");
    const input = field.element() as HTMLInputElement;
    expect(input.type).toBe("password");

    input.focus();
    input.setSelectionRange(3, 3);
    await page.getByRole("button", { name: "Show secret" }).click();
    expect(input.type).toBe("text");
    expect(input.selectionStart).toBe(3);

    await page.getByRole("button", { name: "Hide secret" }).click();
    expect(input.type).toBe("password");
  });

  it("sends the value exactly as typed through its own request", async () => {
    const answer = vi.fn(async () => undefined);
    withAnswer(answer);
    await renderCards();
    await page.getByLabelText("GitHub token", { exact: true }).fill(" pass word ");
    await page.getByRole("button", { name: "Save" }).click();
    expect(answer).toHaveBeenCalledWith({
      threadId,
      secretRequestId: "secret-1",
      answer: { type: "save", secret: " pass word " },
    });
  });

  it("declines without sending a value", async () => {
    const answer = vi.fn(async () => undefined);
    withAnswer(answer);
    await renderCards();
    await page.getByRole("button", { name: "Decline" }).click();
    expect(answer).toHaveBeenCalledWith({
      threadId,
      secretRequestId: "secret-1",
      answer: { type: "decline" },
    });
  });

  it("keeps Save off until something is typed", async () => {
    withAnswer(vi.fn(async () => undefined));
    await renderCards();
    await expect.element(page.getByRole("button", { name: "Save" })).toBeDisabled();
  });
});
