import { ProviderDriverKind } from "@t3tools/contracts";

import {
  makeProviderMaintenanceCapabilities,
  type ProviderLatestVersionSource,
  type ProviderMaintenanceCapabilitiesResolver,
} from "./providerMaintenance.ts";

const DRIVER_KIND = ProviderDriverKind.make("cursor");
const DEFAULT_CURSOR_BINARY = "cursor-agent";

/**
 * Cursor's CLI is not on npm. Its installer script pins the current release
 * in the download URL, e.g. `downloads.cursor.com/lab/2026.11.19-f005e9d/...`.
 */
const CURSOR_INSTALLER_URL = "https://cursor.com/install";
const CURSOR_RELEASE_IN_URL =
  /downloads\.cursor\.com\/lab\/(\d{4}\.\d{1,2}\.\d{1,2}(?:-[0-9A-Za-z-]+)?)\//;

export function extractCursorLatestVersion(installerScript: string): string | null {
  return CURSOR_RELEASE_IN_URL.exec(installerScript)?.[1] ?? null;
}

/** `2026.08.31-4057e58` -> 20260831; null when it is not a Cursor date version. */
function cursorReleaseDate(version: string): number | null {
  const match = /^(\d{4})\.(\d{1,2})\.(\d{1,2})/.exec(version.trim());
  if (!match) return null;
  const [, year, month, day] = match;
  return Number(`${year}${month!.padStart(2, "0")}${day!.padStart(2, "0")}`);
}

/**
 * Cursor versions are release dates plus a build hash. Only the date orders
 * them: two builds on the same day are treated as equal rather than guessing
 * from the hash.
 */
export function compareCursorVersions(current: string, latest: string): number {
  const currentDate = cursorReleaseDate(current);
  const latestDate = cursorReleaseDate(latest);
  if (currentDate === null || latestDate === null) return 0;
  return currentDate - latestDate;
}

export const CURSOR_LATEST_VERSION_SOURCE: ProviderLatestVersionSource = {
  cacheKey: "cursor-agent:installer",
  url: CURSOR_INSTALLER_URL,
  extractVersion: extractCursorLatestVersion,
  compareVersions: compareCursorVersions,
};

/**
 * Update through the same binary the provider runs. The bare `agent` alias is
 * not safe: other CLIs (Grok) install an `agent` executable earlier on PATH.
 */
export const cursorProviderMaintenanceResolver: ProviderMaintenanceCapabilitiesResolver = {
  resolve: (options) => {
    const configured = options?.binaryPath?.trim() || DEFAULT_CURSOR_BINARY;
    const executable = options?.resolvedCommandPath?.trim() || configured;
    return makeProviderMaintenanceCapabilities({
      provider: DRIVER_KIND,
      packageName: null,
      updateExecutable: executable,
      updateArgs: ["update"],
      updateLockKey: "cursor-agent",
      latestVersionSource: CURSOR_LATEST_VERSION_SOURCE,
    });
  },
};
