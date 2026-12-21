import { readFileSync, writeFileSync } from "node:fs";

// EAS installs every workspace by default. The relay has a separate deployment
// toolchain with revision-specific tarballs that can expire between builds.
// Exclude it only in the disposable build checkout. Keep the frozen lockfile.
if (process.env.EAS_BUILD === "true") {
  const workspace = new URL("../../../pnpm-workspace.yaml", import.meta.url);
  const original = readFileSync(workspace, "utf8");
  const mobile = original.replace(/^  - infra\/\*\r?\n/m, "");
  if (mobile !== original) writeFileSync(workspace, mobile);
}
