import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { HttpClient, HttpClientResponse } from "effect/unstable/http";

import {
  compareCursorVersions,
  cursorProviderMaintenanceResolver,
  extractCursorLatestVersion,
} from "./cursorMaintenance.ts";
import {
  createProviderVersionAdvisory,
  ProviderVersionCache,
  resolveLatestProviderVersion,
} from "./providerMaintenance.ts";

const INSTALLER_EXCERPT = `
DOWNLOAD_URL="https://downloads.cursor.com/lab/2026.11.19-f005e9d/\${OS}/\${ARCH}/agent-cli-package.tar.gz"
`;

it("reads the current release out of Cursor's installer script", () => {
  expect(extractCursorLatestVersion(INSTALLER_EXCERPT)).toBe("2026.11.19-f005e9d");
  expect(extractCursorLatestVersion("<html>maintenance</html>")).toBeNull();
});

it("orders Cursor versions by release date, ignoring the build hash", () => {
  expect(compareCursorVersions("2026.08.31-4057e58", "2026.11.19-f005e9d")).toBeLessThan(0);
  expect(compareCursorVersions("2026.11.19-aaaaaaa", "2026.11.19-f005e9d")).toBe(0);
  expect(compareCursorVersions("2026.11.20-aaaaaaa", "2026.11.19-f005e9d")).toBeGreaterThan(0);
  expect(compareCursorVersions("2026.11.19-13-02-11-abc", "2026.11.19-f005e9d")).toBe(0);
  expect(compareCursorVersions("garbage", "2026.11.19-f005e9d")).toBe(0);
});

it("updates through the configured Cursor binary, never the bare agent alias", () => {
  const resolved = cursorProviderMaintenanceResolver.resolve({
    binaryPath: "cursor-agent",
    resolvedCommandPath: "C:\\Users\\me\\AppData\\Local\\cursor-agent\\cursor-agent.cmd",
  });
  expect(resolved.update).toMatchObject({
    executable: "C:\\Users\\me\\AppData\\Local\\cursor-agent\\cursor-agent.cmd",
    args: ["update"],
  });
  expect(cursorProviderMaintenanceResolver.resolve().update?.executable).toBe("cursor-agent");
});

it("flags an old Cursor CLI as behind and offers the update", () => {
  const advisory = createProviderVersionAdvisory({
    driver: cursorProviderMaintenanceResolver.resolve().provider,
    currentVersion: "2026.08.31-4057e58",
    latestVersion: "2026.11.19-f005e9d",
    maintenanceCapabilities: cursorProviderMaintenanceResolver.resolve(),
  });
  expect(advisory).toMatchObject({
    status: "behind_latest",
    canUpdate: true,
    updateCommand: "cursor-agent update",
  });
});

it("treats a same-day Cursor build as current", () => {
  const advisory = createProviderVersionAdvisory({
    driver: cursorProviderMaintenanceResolver.resolve().provider,
    currentVersion: "2026.11.19-aaaaaaa",
    latestVersion: "2026.11.19-f005e9d",
    maintenanceCapabilities: cursorProviderMaintenanceResolver.resolve(),
  });
  expect(advisory.status).toBe("current");
});

it.effect("fetches the latest Cursor version from the installer, not npm", () => {
  const requested: Array<string> = [];
  return resolveLatestProviderVersion(cursorProviderMaintenanceResolver.resolve()).pipe(
    Effect.provideService(ProviderVersionCache, new Map()),
    Effect.provideService(
      HttpClient.HttpClient,
      HttpClient.make((request) => {
        requested.push(request.url);
        return Effect.succeed(
          HttpClientResponse.fromWeb(request, new Response(INSTALLER_EXCERPT, { status: 200 })),
        );
      }),
    ),
    Effect.map((version) => {
      expect(version).toBe("2026.11.19-f005e9d");
      expect(requested).toEqual(["https://cursor.com/install"]);
    }),
  );
});
