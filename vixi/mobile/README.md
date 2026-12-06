# Vixi mobile (iOS and Android)

A Capacitor 9 native shell around the Vixi web app that every user's agent serves at
`https://<slug>.agents.tavix.dev`. The shell supplies what a browser tab can't:

- native sign-in
- push notifications
- an app lock
- share into Vixi
- deep links and universal links
- the camera and microphone for the web app
- haptics
- calm waiting, offline and error screens
- safe areas that match the page

Bundle id `dev.tavix.vixi`, display name **Vixi**, URL scheme `vixi`.

Screenshots from the Simulator and the emulator, both against the local mock, are in
[`docs/screenshots/`](docs/screenshots).

## How it fits together

```
 bundled bootstrap (src/, Vite)                        agent web app (remote)
 capacitor://localhost | https://localhost             https://<slug>.agents.tavix.dev
 ┌───────────────────────────────┐   location.replace  ┌──────────────────────────────┐
 │ sign-in · waiting · offline   │ ──────────────────▶ │ upstream Hermes web app      │
 │ onboarding · settings · lock  │                     │ + shell.js (injected natively│
 │ state machine (agent-state.ts)│ ◀── ?reauth / ───── │   at document start)         │
 └───────────────────────────────┘   ?settings=1       └──────────────────────────────┘
          │ VixiShell plugin (Swift / Kotlin): system-browser sign-in, Keychain/Keystore,
          │ share intake, bar colours, privacy cover, push availability
```

1. **Sign-in.**
   - The bootstrap runs OIDC authorization code + PKCE against `app.tavix.dev` with the public
     client `vixi-mobile` and redirect `vixi://auth/callback`.
   - The sign-in page runs in ASWebAuthenticationSession (iOS) or a Custom Tab (Android).
     Credentials are never typed into the app's WebView.
   - Tokens go to the Keychain or Keystore through the VixiShell plugin. The plugin answers only
     while the bundled page is loaded, so the remote page can never read the tokens.
2. **Find the agent.**
   - The bootstrap calls `GET /api/me/agent`.
   - `sleeping` → `POST /api/me/agent/wake`, then polls while honouring `Retry-After`.
   - `provisioning` → polls.
   - `none` → a "no agent on your plan" screen.
   - All of this lives in `src/core/agent-state.ts`, a pure state machine with tests.
3. **Seamless SSO.**
   - `POST /api/me/web-session {next}` returns a one-time URL that sets the accounts session
     cookie in the WebView and then redirects to the agent.
   - The agent's own OIDC hop (`vixi-agent` client) then completes without a prompt.
   - If the endpoint returns 404, the app loads the agent directly and its normal sign-in runs.
     The shell bounces any accounts sign-in page back to native sign-in.
4. **In the agent page.**
   - Capacitor's bridge plus `dist/shell.js` (`src/shell/`) are injected natively, only into
     allowlisted origins:
     - iOS: a WKUserScript added in `VixiBridgeViewController`.
     - Android: `WebViewCompat.addDocumentStartJavaScript` in `MainActivity.kt`.
   - The shell handles:
     - notification taps and deep links while the app is open
     - shared content into the composer
     - the app lock on resume
     - system bar colours that follow the page
     - a long press with two fingers to open the app settings
   - It also exposes `window.VixiNative` (`version`, `platform`, `haptic`, `confirm`,
     `openSettings`) for the web app to use later.
5. **Allowlist.**
   - Only the accounts host and `*.agents.<base>` load in the WebView.
   - Everything else opens in the system browser: Capacitor's `allowNavigation` plus
     `src/core/allowlist.ts`, both generated from `src/config/env.ts`.

| Path | What |
|---|---|
| `src/core/` | Pure logic with tests: allowlist, deep links, OIDC helpers, agent state machine |
| `src/services/` | HTTP (CapacitorHttp, no CORS), auth (tokens, refresh, revoke), Vixi API, push, lock, settings |
| `src/ui/` | Bootstrap screens, theme from `vixi/brand/tokens.json` |
| `src/shell/` | Script injected into the agent page |
| `src/native/` | TypeScript side of the VixiShell plugin |
| `ios/App/App/` | `VixiBridgeViewController.swift`, `VixiShellPlugin.swift`, `ShellChrome.swift`, SwiftUI `App.swift` |
| `android/app/src/main/java/dev/tavix/vixi/` | `MainActivity.kt`, `VixiShellPlugin.kt` |
| `dev/mock-server/` | Local mock of the Vixi cloud contract |
| `scripts/` | Asset generation, Simulator/emulator runs, release builds |

The interfaces this app depends on are in [`../CONTRACT.md`](../CONTRACT.md):

- the `vixi-mobile` client
- `/api/me/web-session`
- the push `url` key
- `apple-app-site-association` and `assetlinks.json`

## Setup

- Node 22+.
- This is a standalone npm package with its own lockfile, not part of the repo's pnpm
  workspace. Capacitor 9.1 is newer than the workspace's release-age rule allows.
- Xcode 26+ for iOS.
- Android SDK (`~/Library/Android/sdk`) and JDK 21 for Android. The scripts default `JAVA_HOME`
  to Homebrew's `openjdk@21`.

```sh
cd vixi/mobile
npm ci
npm run lint && npm run typecheck && npm test
```

## Environments

The target cloud is chosen **at build time**, and the same values feed the native allowlist:

| `VIXI_ENV` | Accounts host | Agent hosts |
|---|---|---|
| `production` (default) | `https://app.tavix.dev` | `https://<slug>.agents.tavix.dev` |
| `staging` | `https://staging-app.tavix.dev` | `https://staging-<slug>.agents.tavix.dev` |
| `dev` | `http://app.<base>` | `http://<slug>.agents.<base>` |

For `dev`, `VIXI_BASE_DOMAIN` sets `<base>`. The default is `localhost:8787`, the mock. Set
`VIXI_DEV_SCHEME=https` for a dev stack behind TLS. Debug builds allow cleartext only to
`localhost`, `10.0.2.2` and `nip.io` names. Release builds are HTTPS only.

After changing the environment, run `npx cap sync` (all the scripts below do this).

## Run against the mock cloud

The mock (`dev/mock-server/server.mjs`, no dependencies) is one Node server routed by `Host`. It
provides:

- an OIDC provider with PKCE and rotating refresh tokens
- the Vixi API, including wake, push registration and web-session
- a placeholder agent page behind its own OIDC round trip

The placeholder page reports whether the native shell connected.

```sh
npm run mock                              # http://app.localhost:8787
curl -X POST 'http://app.localhost:8787/__mock/scenario?agent=sleeping'   # running|sleeping|provisioning|none
curl -X POST 'http://app.localhost:8787/__mock/reset'                     # forget sessions and devices
```

Mock settings come from environment variables:

| Variable | Default | What it sets |
|---|---|---|
| `PORT` | `8787` | Port the mock listens on |
| `MOCK_BASE` | `localhost` | Base domain for the accounts and agent hosts |
| `MOCK_AGENT` | `running` | Starting agent scenario |
| `MOCK_SLUG` | `demo` | Agent slug in the agent host name |
| `MOCK_TOKEN_TTL` | `3600` | Access token lifetime in seconds |
| `MOCK_WAKE_SECONDS` | `4` | How long a sleeping agent takes to wake |
| `MOCK_PROVISION_SECONDS` | `8` | How long provisioning takes |

Any email signs in.

**iOS Simulator:**

```sh
VIXI_ENV=dev scripts/ios-sim.sh               # optional device name, default "iPhone 18 Pro"
xcrun simctl openurl booted 'vixi://share?text=Hello'
xcrun simctl push booted dev.tavix.vixi push.json   # {"aps":{"alert":{"title":"…","body":"…"}},"url":"/sessions/42"}
```

**Android emulator:**

Android's resolver does not send `*.localhost` to loopback, so use a nip.io name for the
emulator's host alias:

```sh
MOCK_BASE=10.0.2.2.nip.io npm run mock
VIXI_ENV=dev VIXI_BASE_DOMAIN=10.0.2.2.nip.io:8787 scripts/android-emu.sh
adb shell am start -a android.intent.action.SEND -t text/plain --es android.intent.extra.TEXT 'Hello' -n dev.tavix.vixi/.MainActivity
adb shell am start -a android.intent.action.VIEW -d 'vixi://settings' dev.tavix.vixi
```

`npm run ios` and `npm run android` sync and open the projects in Xcode or Android Studio.

## Icons and splash screens

`npm run assets` renders every icon and splash screen from `vixi/brand/logo/` and the paper and
ink colours from `vixi/brand/tokens.json`:

- iOS: app icon (light, dark and tinted), splash, and the privacy-cover mark
- Android: legacy, round, adaptive and monochrome launcher icons; Android 12+ splash icon;
  pre-12 splash images in light and night variants

The outputs are committed, so re-run the script only when the brand changes. The notification
icon is `android/app/src/main/res/drawable/ic_stat_vixi.xml`, a vector copy of
`vixi-mark.svg`.

## Push notifications

- **iOS** uses APNs directly. The `aps-environment` entitlement is set to `development`; for
  App Store builds Xcode switches it to `production` when signing.
- **Android** uses FCM.
  1. Put the Firebase project's `google-services.json` in `android/app/`. The file is
     git-ignored, so supply it through CI secrets.
  2. Without it, the build still works, but `VixiShell.pushSupported()` reports `false`, the
     notification step is skipped, and settings say "Not available in this build".
- Tokens are registered with `POST /api/push/register` after sign-in when permission is
  granted, and again only when the token changes.
- A tap opens the payload's `url` key. That can be an agent URL, an agent path such as
  `/sessions/42`, or a `vixi://` link.

## Release builds

Nothing here uploads anywhere. No signing material is committed.
`.gitignore` covers:

- `*.jks`, `*.keystore` and `*.p12`
- `*.mobileprovision`
- `android/keystore.properties`
- `.env*`

**iOS:**

```sh
VIXI_IOS_TEAM_ID=ABCDE12345 VIXI_BUILD_NUMBER=7 npm run release:ios
# → build/ios-release/App.ipa
```

- Signing is automatic through the Apple account signed in to Xcode.
- For CI, set `VIXI_IOS_SIGNING=manual` and `VIXI_IOS_PROFILE=<profile name>`, with the
  distribution certificate in the keychain.
- `VIXI_IOS_EXPORT_METHOD` is `app-store-connect` (default), `release-testing` or `debugging`.
- `ExportOptions.plist` is generated per run under `build/`, so the team id stays out of git.
- Before shipping universal links, `app.tavix.dev` must serve `apple-app-site-association` for
  `<TEAM_ID>.dev.tavix.vixi`.

**Android:**

```sh
# either android/keystore.properties (storeFile is relative to android/):
#   storeFile=../../secrets/vixi-upload.jks
#   storePassword=…
#   keyAlias=vixi
#   keyPassword=…
# or the environment:
export VIXI_ANDROID_KEYSTORE=/secure/vixi-upload.jks VIXI_ANDROID_KEYSTORE_PASSWORD=… \
       VIXI_ANDROID_KEY_ALIAS=vixi VIXI_ANDROID_KEY_PASSWORD=…
VIXI_BUILD_NUMBER=7 npm run release:android
# → android/app/build/outputs/bundle/release/app-release.aab (+ a signed APK)
```

- Without signing values, the outputs are unsigned.
- Release builds run R8. `proguard-rules.pro` keeps the Capacitor members that `MainActivity`
  reads by reflection.
- `app.tavix.dev/.well-known/assetlinks.json` needs the upload or app signing certificate's
  SHA-256 so App Links verify.

The version is `0.1.0` in both projects: `MARKETING_VERSION` in Xcode and `versionName` in
Gradle. Build numbers come from `VIXI_BUILD_NUMBER`.

## Notes and limits

- **Share on iOS** goes through the `vixi://share?text=&url=&title=` scheme, for example from a
  Shortcut. A share-sheet extension needs an App Group and is not built yet.
- **Biometric approvals.** `window.VixiNative.confirm(reason)` exists, but the web app does not
  call it yet. Gating approvals behind Face ID belongs in a web-app plugin.
- **App settings** have no entry in the web app's own UI yet. They are reached in two ways:
  - with a long press of two fingers in the agent page
  - from the home-screen quick action or shortcut, or `vixi://settings`
- **Back gestures.** iOS back and forward swipes go through the WebView history. Android's back
  button goes back in the WebView history first.
