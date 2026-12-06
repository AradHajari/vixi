# Vixi mobile (iOS and Android)

A Capacitor 9 native shell around the Vixi web app that every user's agent serves at
`https://<slug>.agents.tavix.dev`. The shell supplies what a browser tab can't:

- native sign-in
- push notifications
- an app lock
- share into Vixi from any app (iOS share extension, Android share sheet), text, links, images
  and files
- "Ask Vixi" with Siri, Spotlight and the Shortcuts app; home-screen quick actions and Android
  app shortcuts
- document scanning into a new chat
- reminders that go off when you arrive at or leave a place, set by your agent, kept on the phone
- Vixi plans bought in the app (App Store / Google Play), off until the products exist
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
| `ios/App/App/` | `VixiBridgeViewController.swift`, `VixiShellPlugin.swift`, `ShellChrome.swift`, SwiftUI `App.swift`; `ShareInbox.swift`, `VixiIntents.swift`, `DocumentScanner.swift`, `LocationReminders.swift`, `StoreKitBridge.swift` |
| `ios/App/ShareExtension/` | The share extension (`dev.tavix.vixi.share`) |
| `android/app/src/main/java/dev/tavix/vixi/` | `MainActivity.kt`, `VixiShellPlugin.kt`, `LocationReminders.kt`, `PlayBilling.kt` |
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
- the phone-approvals API (`dev/mock-server/approvals.mjs`): the agent routes, the phone's list,
  review and resolve routes, and notification preferences, with the server's token, expiry and
  confirmation rules
- a placeholder agent page behind its own OIDC round trip

The placeholder page reports whether the native shell connected, the hash route (`#/` is a new
chat), and the files dropped into its composer; Enter sends, like the web app.

```sh
npm run mock                              # http://app.localhost:8787
curl -X POST 'http://app.localhost:8787/__mock/scenario?agent=sleeping'   # running|sleeping|provisioning|none
curl -X POST 'http://app.localhost:8787/__mock/reset'                     # forget sessions, devices and approvals
curl 'http://app.localhost:8787/__mock/approvals'                          # every request and how it ended
curl 'http://app.localhost:8787/__mock/approvals/<id>/push' > push.json    # the APNs payload, with a fresh action token
xcrun simctl push booted dev.tavix.vixi push.json                         # deliver it to the Simulator
```

The mock has no APNs. An agent authenticates with any `Bearer vxi_…` token. The native action
handlers accept plain `http` only for `localhost`, `*.localhost` and `127.0.0.1` (iOS), and
`localhost`, `10.0.2.2` and `*.nip.io` (Android).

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
| `MOCK_PLAN` | `free` | The signed-in user's plan |
| `MOCK_IAP` | `on` | `off` makes `GET /api/me/store` report that neither store sells |
| `MOCK_KEEP_SESSIONS` | `0` | `1` accepts refresh tokens from an earlier mock run, so a signed-in device stays signed in |

Any email signs in.

**iOS Simulator:**

```sh
VIXI_ENV=dev scripts/ios-sim.sh               # optional device name, default "iPhone 18 Pro"
xcrun simctl openurl booted 'vixi://share?text=Hello'
xcrun simctl openurl booted 'vixi://ask?text=What%27s%20on%20today%3F'   # new chat, sent
xcrun simctl openurl booted 'vixi://remind?title=Buy%20milk&place=Safeway&lat=37.3349&lon=-122.00902'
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

## Share, Siri, scanning, place reminders and plans

**Share into Vixi.**

- iOS: the share extension (`ios/App/ShareExtension/`) accepts text, one web link, and up to 10
  images or files, 15 MB in all. It copies them into the App Group `group.dev.tavix.vixi`
  (`ShareInbox.swift`: files first, `item.json` last) and opens `vixi://share?inbox=<id>`. The app
  takes the newest share when it opens or becomes active and empties the inbox. Shares older
  than an hour are dropped. If iOS will not open the app, the extension says "Saved. Open Vixi to
  continue."
- Android: `ACTION_SEND` / `ACTION_SEND_MULTIPLE` for text, images, PDFs and other files.
- Either way the shell opens a **new chat** (`#/`) and puts the content in the composer; files
  arrive as a drop. Nothing is sent until you press send.

**Ask Vixi.** `vixi://ask?text=` opens a new chat and sends the text. `vixi://new` opens an
empty one and `vixi://scan` starts a scan.

- iOS App Intents (`VixiIntents.swift`): "Ask Vixi" (asks for the question), "New chat" and
  "Scan a document". They are App Shortcuts, so they work in Siri ("Ask Vixi"), Spotlight, the
  Shortcuts app and the Action button, with no setup.
- Quick actions (long press on the icon): iOS has New chat, Scan a document and App settings
  (`Info.plist` `UIApplicationShortcutItems`); Android has the same three in
  `res/xml/shortcuts.xml`.

**Scan a document.** VisionKit's document camera (iOS) or the ML Kit document scanner (Android,
through Google Play services, no camera permission) makes one PDF, "Scan 2026-12-06 14.05.pdf",
attached to a new chat. The Simulator has no camera and says so.

**Place reminders.** The agent's `vixi_location_reminder` tool (`vixi/plugins/vixi_cloud/`) sends
a push whose tap opens `vixi://remind?title=&body=&place=&lat=&lon=&radius=&when=arrive|leave`.

- The phone asks you to confirm each one in a system dialog. Opening such a link never sets a
  reminder silently.
- It looks the place up on the phone if it has no coordinates, then asks for notifications and
  location: iOS "While Using" (`UNLocationNotificationTrigger`); Android "Allow all the time" for
  geofencing, which the dialog explains before Android's screen.
- The phone keeps the reminder and shows a local notification when you get there. Your location
  never leaves the phone, and the agent never learns whether the reminder went off. Each one goes
  off once. App settings list them, with Remove. Android re-registers them after a reboot.
- Limits: 20 on iOS, 50 on Android, radius 100–5000 m (200 by default).

**Plans in the app.** See [`../CONTRACT.md`](../CONTRACT.md) "In-app purchases".

- App settings show the plan. When the server's `GET /api/me/store` says this platform's store
  sells and the store returns the products, it also offers Plus and Pro, monthly or yearly, with
  the store's localised prices, the subscription terms, Restore purchases, Terms and Privacy.
- iOS uses StoreKit 2 with `appAccountToken` = the account's token; Android uses Play Billing 8
  with `obfuscatedAccountId`. The app sends the signed transaction or purchase token to
  `/api/billing/apple/transactions` or `/api/billing/google/purchases`, and finishes the
  transaction only after the server has verified it and changed the plan. Purchases that were
  not confirmed (no network, app killed) are retried on the next launch. Renewals, refunds and
  cancellations reach the server through App Store Server Notifications v2 and Play Real-time
  developer notifications.
- Store rules: inside the app (`VixiApp` user agent, or `?client=vixi-app`) the accounts pages
  offer no Stripe checkout or portal. A plan bought on the web is managed on the web, and the app
  says so without a link. A store plan is managed in the store (Manage subscription).
- **Off until the owner sets it up**: the accounts server answers `apple: false, google: false`
  until `VIXI_IAP_APPLE` / `VIXI_IAP_GOOGLE` are set (`../cloud/deploy/README.md`). With them off, the app
  shows the plan only.

Owner setup (App Store Connect products and Server Notifications, Play Console products, service
account and Real-time developer notifications, then `VIXI_IAP_APPLE=true` / `VIXI_IAP_GOOGLE=true`)
is in [`../cloud/deploy/README.md`](../cloud/deploy/README.md) "In-app purchases".

To try StoreKit locally, `ios/App/App/Vixi.storekit` has the four products: in Xcode, Edit
Scheme > Run > Options > StoreKit Configuration > `Vixi.storekit`, run from Xcode, and set
`VIXI_IAP_APPLE` on a local accounts server (or use the mock, which sells by default and trusts
any transaction). `simctl launch` does not load a StoreKit configuration, so the plan section
shows no offers there.

### How to verify

Automated: `npm run lint && npm run typecheck && npm test` (deep links, reminder parsing, plan
logic, purchase confirmation and retries, composer insertion); `scripts/run_tests.sh
vixi/plugins/vixi_cloud/tests` for the reminder tool; the accounts tests for receipt
verification and notifications.

By hand, against the mock (`MOCK_KEEP_SESSIONS=1 npm run mock`, `VIXI_ENV=dev scripts/ios-sim.sh`):

| Check | How | Expect |
|---|---|---|
| Ask Vixi | `xcrun simctl openurl booted 'vixi://ask?text=Hi'` | A new chat, "Hi" sent |
| Share extension | Photos or Files > Share > Vixi | Vixi opens a new chat with the image attached |
| Share (no UI) | Write a share into the App Group's `ShareInbox/<id>/` (`item.json` with `createdAt` in seconds since 2001) and open `vixi://share?inbox=<id>` | Same, also when Vixi is already open |
| Siri / Spotlight | Search "Ask Vixi" in Spotlight, or the Shortcuts app | The three Vixi actions |
| Quick actions | Long press the Vixi icon | New chat, Scan a document, App settings |
| Scan | A device: quick action > Scan a document | The PDF attached to a new chat |
| Reminder | Open the `vixi://remind` link above > Remind me > allow | Listed in App settings; on a device, a notification on arrival |
| Plans | Xcode run with `Vixi.storekit` > App settings > Plus | Store sheet; after buying, the plan reads Vixi Plus (mock) |
| Android share | Files > a picture > Share > Vixi | New chat with the picture |
| Android reminder | `adb shell am start -a android.intent.action.VIEW -d '<remind link>' dev.tavix.vixi` | Confirm, location "While using", the "all the time" explainer, Android's screen, notifications; listed in App settings |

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

### Phone approvals

When an agent waits on the user (a dangerous command to approve, or a `clarify` question), the
phone gets an actionable notification (`vixi/CONTRACT.md` "Phone approvals"):

- **Categories.** `VIXI_APPROVAL`: Approve (needs the phone unlocked) and Deny.
  `VIXI_APPROVAL_REVIEW` (a risky or cut-off command): Review (opens the app) and Deny.
  `VIXI_QUESTION`: Reply with text (needs the phone unlocked) and Open.
- **Answered natively, with no page loaded.** iOS: `ios/App/App/ApprovalNotifications.swift`
  registers the categories and is the notification center's delegate from launch; it forwards
  everything else to Capacitor's router. Android: `VixiMessagingService` replaces Capacitor's FCM
  service, draws approvals (sent as data-only messages) on the `approvals` channel, and
  `ApprovalActionReceiver` sends the answer. Both POST the push's single-use `actionToken` to
  `plugins.VixiShell.apiOrigin` (set from the environment in `capacitor.config.ts`). A refused or
  failed answer turns into a notice that opens the review screen.
- **Android before 12** cannot require unlocking for an action, so Approve becomes Review and
  Reply becomes Open there.
- **Review screen** (`vixi://approvals/<id>`, or tapping the notification): the whole command,
  Approve after a one-second hold and then Face ID / fingerprint (sent as `confirmed: true`).
  A risky request cannot be approved on a phone without either; Deny always works.
  `vixi://approvals` lists everything waiting. The agent page's shell script hands these links
  to the bundled bootstrap, which holds the session.
- **Badge.** Pushes carry the "needs you" count; a background push (`approval_closed`)
  withdraws a request answered elsewhere and updates it, and the app sets it when it lists
  requests.
- **Quiet hours** are in App settings and stored on the account, so they apply to every device.
- **Android FCM toggle.** FCM, and with it approvals on Android, is on exactly when
  `android/app/google-services.json` exists (`BuildConfig.VIXI_FCM`). On the server,
  `FCM_ACTIONABLE=0` sends Android approvals as plain notifications that open the app, for
  builds without the approvals messaging service.

#### End to end on the iOS Simulator

`dev/e2e/run-ios.sh <udid> [port]` runs both halves against the mock:

- `dev/e2e/phone_approvals_agent.py` (Hermes environment) blocks real upstream waits (the gateway
  approval queue, a desktop clarify card) through the `vixi-cloud` plugin and `simctl push`es
  each request the mock records.
- `dev/e2e/ios` (an XCUITest bundle that drives the installed app) signs in, allows
  notifications, approves the first request from its notification, answers a question with
  Reply, opens a risky request, reviews it and denies it in the app, then shows App settings.

It passes when upstream's waits return `once`, the typed answer and `deny`, and the plugin
settled all three. Screenshots and both logs are in `build/e2e-shots`. Build the app for the
mock's port first: `VIXI_ENV=dev VIXI_BASE_DOMAIN=localhost:<port> npm run build`, `npx cap sync
ios`, then `scripts/ios-sim.sh` or the same `xcodebuild` into `build/ios-derived`.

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
- For CI, set `VIXI_IOS_SIGNING=manual`, `VIXI_IOS_PROFILE=<app profile name>` and
  `VIXI_IOS_SHARE_PROFILE=<share extension profile name>`, with the distribution certificate in
  the keychain.
- Both App IDs (`dev.tavix.vixi`, `dev.tavix.vixi.share`) need the App Group
  `group.dev.tavix.vixi`. Automatic signing registers them when the Xcode account may.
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

- **Share text by link.** `vixi://share?text=&url=&title=` still works, for example from a
  Shortcut. Files only come through the share extension or Android's share sheet.
- **Not built, on purpose:**
  - Android Assistant App Actions: Google is retiring them in favour of Gemini, and the app
    shortcuts plus `vixi://ask` cover the same ground.
  - A scan-to-text (OCR) step: the agent reads PDFs and images itself, so the phone sends the
    scan as it is.
  - Reminders by time: the agent already has scheduled tasks and push notifications.
- **Geofences on the Android emulator** register (`dumpsys activity service
  com.google.android.gms/com.google.android.location.internal.GoogleLocationManagerService`
  lists them) but the emulator's location rarely reaches the geofencer, so check arrival on a
  device. Android needs Google Location Accuracy on for geofences; the app says so if it is off.
- **Biometric approvals.** `window.VixiNative.confirm(reason)` exists, but the web app does not
  call it yet. Gating approvals behind Face ID belongs in a web-app plugin.
- **App settings** have no entry in the web app's own UI yet. They are reached in two ways:
  - with a long press of two fingers in the agent page
  - from the home-screen quick action or shortcut, or `vixi://settings`
- **Back gestures.** iOS back and forward swipes go through the WebView history. Android's back
  button goes back in the WebView history first.
