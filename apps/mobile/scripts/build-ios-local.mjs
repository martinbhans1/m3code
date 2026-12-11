import { execFileSync, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const mobileRoot = fileURLToPath(new URL("..", import.meta.url));
const workspace = path.join(mobileRoot, "ios/M3Code.xcworkspace");
const team = process.env.APPLE_DEVELOPMENT_TEAM;
if (!team) throw new Error("Set APPLE_DEVELOPMENT_TEAM to your Apple Developer team ID.");
if (!existsSync(workspace)) throw new Error("Generate the iOS project with Expo prebuild first.");
const baseArgs = [
  "-workspace",
  workspace,
  "-scheme",
  "M3Code",
  "-configuration",
  "Release",
  "-destination",
  "generic/platform=iOS",
];
const command = (file, args) =>
  execFileSync(file, args, { cwd: mobileRoot, encoding: "utf8", windowsHide: true }).trim();
const settings = JSON.parse(command("xcodebuild", [...baseArgs, "-showBuildSettings", "-json"]));
const app = settings.find((entry) => entry.target === "M3Code")?.buildSettings;
if (!app?.TARGET_BUILD_DIR || !app?.INFOPLIST_PATH)
  throw new Error("Could not locate the iPhone build output.");
const builtPlist = path.join(app.TARGET_BUILD_DIR, app.INFOPLIST_PATH);
const previous = existsSync(builtPlist)
  ? Number(command("/usr/libexec/PlistBuddy", ["-c", "Print :CFBundleVersion", builtPlist]))
  : 0;
if (!Number.isSafeInteger(previous) || previous < 0)
  throw new Error(
    "The previous local build number is not an integer; set a numeric build number before continuing.",
  );
const number = previous + 1;
const version = command("/usr/libexec/PlistBuddy", [
  "-c",
  "Print :CFBundleShortVersionString",
  path.join(mobileRoot, "ios/M3Code/Info.plist"),
]);
const revision = command("git", ["rev-parse", "--short=9", "HEAD"]);
const dirty = command("git", ["status", "--porcelain"]).length > 0;
// Expo writes literal values to these generated files; let Xcode stamp both targets.
for (const relative of ["ios/M3Code/Info.plist", "ios/ExpoWidgetsTarget/Info.plist"]) {
  command("/usr/libexec/PlistBuddy", [
    "-c",
    "Set :CFBundleVersion $(CURRENT_PROJECT_VERSION)",
    path.join(mobileRoot, relative),
  ]);
}
console.log(
  `Building M3 Code ${version} (${number}) from ${revision}${dirty ? " + local changes" : ""}`,
);
const result = spawnSync(
  "xcodebuild",
  [
    ...baseArgs,
    `DEVELOPMENT_TEAM=${team}`,
    "CODE_SIGN_STYLE=Automatic",
    `CURRENT_PROJECT_VERSION=${number}`,
    "-allowProvisioningUpdates",
    "build",
  ],
  {
    cwd: mobileRoot,
    windowsHide: true,
    stdio: "inherit",
    env: {
      ...process.env,
      APP_VARIANT: "production",
      EXPO_NO_GIT_STATUS: "1",
      MOBILE_BUILD_NUMBER: String(number),
      MOBILE_BUILD_REVISION: `${revision}${dirty ? " + local changes" : ""}`,
      MOBILE_BUILD_TIME: new Date().toISOString(),
      MOBILE_DISTRIBUTION: "Direct install",
    },
  },
);
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
