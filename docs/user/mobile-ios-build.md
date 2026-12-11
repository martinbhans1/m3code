# Building M3 Code for your own iPhone

The mobile app lives in `apps/mobile` (Expo / React Native). It is already branded as
M3 Code, uses the `no.leep.m3code` bundle identifiers, and builds under this fork's own
Expo account — nothing points at upstream.

This guide covers a personal build only: your Apple Developer account, your phone, no
TestFlight, no App Store, no other users.

## What you need

- A Mac with Xcode installed
- A paid Apple Developer account (a free one signs builds that expire after 7 days)
- Node 24 and pnpm 10 (`packageManager` in the root `package.json` pins the versions)

No `.env` is required. Clerk and the hosted relay are optional and stay off.

## One-time setup on the Mac

```bash
git clone https://github.com/martinbhans1/m3code.git
cd m3code
pnpm --filter @t3tools/mobile... --filter @t3tools/monorepo install --frozen-lockfile
```

This installs the mobile app, its shared packages, and the root build tools. The
hosted relay infrastructure is not needed for direct Tailscale connections.

## Build and install

```bash
cd apps/mobile
EXPO_NO_GIT_STATUS=1 APP_VARIANT=production npx expo prebuild --clean --platform ios
npx expo run:ios --device --configuration Release
```

For later local Release builds, use the numbered build command (replace the team ID
with your Apple Developer team):

```bash
APPLE_DEVELOPMENT_TEAM=YOUR_TEAM_ID pnpm run build:ios:local
```

This builds the production app, increments the previous local build number, and
embeds the build date and source revision. Settings → App shows the native version,
build number, revision (including local changes), and installation method. This
command creates a local developer-signed build; it does not upload to TestFlight.

`prebuild` generates the `ios/` folder (gitignored, safe to regenerate any time).
`run:ios --device` lists your connected iPhones and installs to the one you pick.

The first build will fail signing until Xcode knows your team. Open `apps/mobile/ios`
in Xcode once, set **Signing & Capabilities → Team** to your Apple Developer team
for both **M3Code** and **ExpoWidgetsTarget**, and let it auto-provision the app and
widget bundle identifiers. Then re-run the command
above. With a paid account the installed build stays valid for a year.

The app and its widget share the App Group `group.no.leep.m3code`. If signing reports
that the provisioning profile does not match `com.apple.security.application-groups`,
[register the App Group](https://developer.apple.com/help/account/identifiers/register-an-app-group)
in your Apple Developer account and assign it to both `no.leep.m3code` and
`no.leep.m3code.widgets` under each App ID's **App Groups** capability. Rebuild with
automatic signing so Xcode can refresh both provisioning profiles.

## Connecting it to your machine

The phone talks to the M3 Code server running on your desktop — it does not run agents
itself. With Tailscale connected, open **Connect to M3 Code → Password** and enter the
same remote access password you use on the web. This fork defaults to
`https://desktop-gopkobh.tail0343db.ts.net`, so the host does not need to be entered.
Use **Change host** for another server, or set `T3CODE_MOBILE_DEFAULT_HOST` in the
repository-root environment before building. The app stores the issued session in
secure storage; it does not save your password.

You can also use **Pairing code** or scan a QR code to pair over your tailnet:

1. On the desktop app, open **Settings → Connections** and turn on network access.
2. Pick a Tailscale endpoint as the default, then **Create Link** and show the QR code.
3. In the mobile app, add a connection and scan the QR.

See [remote-access.md](./remote-access.md) for the server side in detail, including
Tailscale Serve for HTTPS.

## Shipping changes without rebuilding

A local build has no update channel, so every change means re-running the build on the
Mac. If that gets tedious, build once through EAS instead:

```bash
npx eas build --profile preview -p ios
```

That produces an internal-distribution build wired to the `preview` update channel.
After that, JavaScript-only changes reach the phone with `npx eas update --channel
preview` — no Mac, no reinstall. Native changes (new Expo modules, config plugin edits,
anything under `modules/`) still need a fresh build.

## Notes

- iOS variants install side by side: `M3 Code`, `M3 Code Dev`, `M3 Code Preview`.
- `npx expo run:ios --device` without `--configuration Release` gives a debug build that
  needs Metro running on the Mac. Use Release for a standalone app.
