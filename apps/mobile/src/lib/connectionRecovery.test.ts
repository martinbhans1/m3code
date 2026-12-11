import { expect, it } from "vite-plus/test";
import { shouldRecoverRemoteConnection } from "./connectionRecovery";

it("recovers a failed foreground connection even when the transport still reports a fresh heartbeat", () => {
  expect(
    shouldRecoverRemoteConnection({
      state: "disconnected",
      hasSession: true,
      heartbeatFresh: true,
      resumed: false,
    }),
  ).toBe(true);
  expect(
    shouldRecoverRemoteConnection({
      state: "disconnected",
      hasSession: false,
      heartbeatFresh: false,
      resumed: false,
    }),
  ).toBe(true);
});

it("does not repeatedly interrupt a bootstrap or a healthy connection", () => {
  for (const state of ["connecting", "reconnecting"] as const) {
    expect(
      shouldRecoverRemoteConnection({
        state,
        hasSession: false,
        heartbeatFresh: false,
        resumed: true,
      }),
    ).toBe(false);
  }
  expect(
    shouldRecoverRemoteConnection({
      state: "ready",
      hasSession: true,
      heartbeatFresh: true,
      resumed: true,
    }),
  ).toBe(false);
});

it("refreshes stale sessions on resume and recovers missing sessions", () => {
  expect(
    shouldRecoverRemoteConnection({
      state: "ready",
      hasSession: true,
      heartbeatFresh: false,
      resumed: true,
    }),
  ).toBe(true);
  expect(
    shouldRecoverRemoteConnection({
      state: "ready",
      hasSession: false,
      heartbeatFresh: false,
      resumed: false,
    }),
  ).toBe(true);
});

it("rebuilds a reconnect that never delivers its authenticated snapshot", () => {
  expect(
    shouldRecoverRemoteConnection({
      state: "reconnecting",
      hasSession: true,
      heartbeatFresh: true,
      resumed: false,
      bootstrapExpired: true,
    }),
  ).toBe(true);
});
