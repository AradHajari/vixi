import type { ConfigContext, ExpoConfig } from "expo/config";

// Hostnames are never hard-coded in app code: they come from the build environment (docs/API.md).
// Override at build time, e.g. for the local mock: HERMES_API_URL=http://10.0.2.2:8787 HERMES_EDGE_URL=http://10.0.2.2:8787
// HERMES_TARGET=local: the local dev stack (scripts/dev up) on its direct loopback ports (infra/dev/ENDPOINTS.md; the web
// clients' copy is apps/shell/local-stack.mjs). The iOS simulator shares the Mac's loopback; an Android emulator needs
// `adb reverse tcp:18080 tcp:18080` and `tcp:18081` (scripts/android-build.sh does it), or VIXI_LOCAL_HOST=10.0.2.2.
// A local build has no push (iosPush off), whatever HERMES_PUSH says.
const LOCAL = process.env.HERMES_TARGET === "local";
const LOCAL_HOST = (process.env.VIXI_LOCAL_HOST || "localhost").trim();
const API_URL = process.env.HERMES_API_URL ?? (LOCAL ? `http://${LOCAL_HOST}:18080` : "https://api.tavix.dev");
const EDGE_URL = process.env.HERMES_EDGE_URL ?? (LOCAL ? `http://${LOCAL_HOST}:18081` : "https://edge.tavix.dev");
const BUNDLE_ID = process.env.HERMES_BUNDLE_ID ?? "dev.tavix.app";
// Free Apple ID (Personal Team) builds cannot use Apple Pay, push or Associated Domains: they are off unless
// HERMES_APPLE_PAY=1 / HERMES_IOS_PAID=1 (paid Developer Program). HERMES_APPLE_TEAM_ID pins the signing team.
const APPLE_PAY = process.env.HERMES_APPLE_PAY === "1";
const IOS_PAID = process.env.HERMES_IOS_PAID === "1";
const APPLE_TEAM_ID = process.env.HERMES_APPLE_TEAM_ID;
const APPLE_MERCHANT_ID = process.env.HERMES_APPLE_MERCHANT_ID ?? "merchant.com.hermes.cloud";
// Plain-HTTP backends (local mock) need cleartext on Android. Never enabled for https builds.
// Web hosts whose /c/<token> capture links open in the app (universal links / Android App Links):
// the site (tavix.dev, www-staging.vixi.example) and the web app (app.tavix.dev, app-staging.vixi.example).
// Override with a comma list in HERMES_CAPTURE_HOSTS.
const CAPTURE_HOSTS = (process.env.HERMES_CAPTURE_HOSTS ?? "tavix.dev,www-staging.vixi.example,app.tavix.dev,app-staging.vixi.example").split(",").map((h) => h.trim()).filter(Boolean);
// One camera sentence for every camera plugin (the last plugin wins, so they must agree): attach a photo AND scan pages / QR codes.
const CAMERA_USAGE = "Vixi uses the camera when you attach a photo to a chat, and while you scan to photograph pages and read QR codes. Nothing leaves your phone until you send it.";
const ALLOW_CLEARTEXT = process.env.HERMES_ALLOW_CLEARTEXT === "1" || API_URL.startsWith("http://");

export default ({ config }: ConfigContext): ExpoConfig => ({
  ...config,
  name: "Vixi",
  slug: "tavix",
  // `hermes` stays first (Linking.createURL, Stripe and connection returns: an OTA must never generate a scheme the
  // installed binary lacks); `tavix` is for Work deep links (tavix://work/approvals/:id, tavix://work/ask) and the
  // SSO return (tavix://auth/callback); `vixi` (vixi://chat?q=…) is claimed from the next native build.
  scheme: ["hermes", "tavix", "vixi"],
  // Release version (store "version"); bump buildNumber / versionCode on every store upload.
  version: "0.6.1",
  orientation: "portrait",
  icon: "./assets/icon.png",
  userInterfaceStyle: "automatic",
  backgroundColor: "#FFFFFF",
  ios: {
    bundleIdentifier: BUNDLE_ID,
    buildNumber: "3",
    // iPhone only for v1 (docs/handoffs/appstore-readiness.md M11): no iPad screenshots or iPad layout review.
    supportsTablet: false,
    // Vixi phone capture: https://tavix.dev/c/<token> opens the in-app capture screen (apple-app-site-association
    // is served by the website, docs/education/CONTRACT.md §7).
    ...(IOS_PAID ? { associatedDomains: CAPTURE_HOSTS.map((h) => `applinks:${h}`) } : {}),
    // SecureStore needs a keychain access group even on unsigned simulator builds ("A required entitlement isn't present").
    // $(AppIdentifierPrefix) resolves at build time; this is free-account safe (no Apple Pay, push or associated domains added).
    entitlements: { "keychain-access-groups": [`$(AppIdentifierPrefix)${BUNDLE_ID}`] },
    ...(APPLE_TEAM_ID ? { appleTeamId: APPLE_TEAM_ID } : {}),
    infoPlist: {
      NSCameraUsageDescription: CAMERA_USAGE,
      NSMicrophoneUsageDescription: "Vixi listens while you hold the orb or the mic button to talk or dictate.",
      NSSpeechRecognitionUsageDescription: "Vixi turns your voice into text on this iPhone.",
      NSFaceIDUsageDescription: "Vixi uses Face ID to confirm approvals and payments.",
      NSCalendarsFullAccessUsageDescription: "Vixi reads and adds events when you ask it to.",
      NSContactsUsageDescription: "Vixi looks up people you mention.",
      NSLocationWhenInUseUsageDescription: "Vixi uses your location only while the app is open: for directions, nearby requests, place reminders and leave-on-time alerts.",
      ITSAppUsesNonExemptEncryption: false,
      // The app's languages (src/i18n, BUG-QA-2). Declaring them lets iOS pick the device language for the app and mirror the layout for ar / fa / he.
      CFBundleLocalizations: ["en", "ar", "de", "es", "fa", "fr", "he", "hi", "id", "it", "ja", "ko", "nl", "pl", "pt-BR", "ru", "sv", "th", "tr", "uk", "vi", "zh-Hans", "zh-Hant"],
      CFBundleAllowMixedLocalizations: true,
      // Handoff: the open chat is published under this type (modules/phonekit); also lets the phone continue it.
      NSUserActivityTypes: ["dev.tavix.app.chat"],
    },
  },
  android: {
    package: BUNDLE_ID,
    // Chat push (lib/push.ts) needs Firebase: HERMES_GOOGLE_SERVICES_FILE=./google-services.json (native rebuild).
    ...(process.env.HERMES_GOOGLE_SERVICES_FILE ? { googleServicesFile: process.env.HERMES_GOOGLE_SERVICES_FILE } : {}),
    versionCode: 3,
    adaptiveIcon: {
      backgroundColor: "#0B0B10",
      foregroundImage: "./assets/android-icon-foreground.png",
      backgroundImage: "./assets/android-icon-background.png",
      monochromeImage: "./assets/android-icon-monochrome.png",
    },
    predictiveBackGestureEnabled: false,
    // App Links for phone capture (assetlinks.json on the website); expo-router maps /c/<token> to learn/capture.
    intentFilters: [
      {
        action: "VIEW",
        autoVerify: true,
        data: CAPTURE_HOSTS.map((host) => ({ scheme: "https", host, pathPrefix: "/c/" })),
        category: ["BROWSABLE", "DEFAULT"],
      },
    ],
    permissions: [
      "android.permission.RECORD_AUDIO",
      "android.permission.USE_BIOMETRIC",
      "android.permission.READ_CALENDAR",
      "android.permission.WRITE_CALENDAR",
      "android.permission.READ_CONTACTS",
      "android.permission.ACCESS_COARSE_LOCATION",
      "android.permission.ACCESS_FINE_LOCATION",
      // Google Play Billing (plans bought in the app, lib/iap.ts). expo-iap's manifest adds it too; listed so it's visible.
      "com.android.vending.BILLING",
    ],
    // Pulled in by libraries but never used (Play reviews every declared permission): overlay, contact writes, the
    // deprecated fingerprint permission (BiometricPrompt needs only USE_BIOMETRIC) and legacy external storage.
    blockedPermissions: [
      "android.permission.SYSTEM_ALERT_WINDOW",
      "android.permission.WRITE_CONTACTS",
      "android.permission.USE_FINGERPRINT",
      "android.permission.READ_EXTERNAL_STORAGE",
      "android.permission.WRITE_EXTERNAL_STORAGE",
      "android.permission.ACTIVITY_RECOGNITION",
      // Pulled in by Stripe (NFC tap-to-pay, unused: PaymentSheet only) and by expo-notifications' launcher-badge shim (we never set badges).
      "android.permission.NFC",
      "android.permission.READ_APP_BADGE",
      "com.anddoes.launcher.permission.UPDATE_COUNT",
      "com.htc.launcher.permission.READ_SETTINGS",
      "com.htc.launcher.permission.UPDATE_SHORTCUT",
      "com.huawei.android.launcher.permission.CHANGE_BADGE",
      "com.huawei.android.launcher.permission.READ_SETTINGS",
      "com.huawei.android.launcher.permission.WRITE_SETTINGS",
      "com.majeur.launcher.permission.UPDATE_BADGE",
      "com.oppo.launcher.permission.READ_SETTINGS",
      "com.oppo.launcher.permission.WRITE_SETTINGS",
      "com.sec.android.provider.badge.permission.READ",
      "com.sec.android.provider.badge.permission.WRITE",
      "com.sonyericsson.home.permission.BROADCAST_BADGE",
      "com.sonymobile.home.permission.PROVIDER_INSERT_BADGE",
      "me.everything.badger.permission.BADGE_COUNT_READ",
      "me.everything.badger.permission.BADGE_COUNT_WRITE",
      "android.permission.ACCESS_BACKGROUND_LOCATION",   // never used: the app asks for foreground location only
    ],
  },
  web: { favicon: "./assets/favicon.png", output: "single", bundler: "metro" },
  plugins: [
    "./plugins/with-no-push-entitlement",
    "expo-router",
    "expo-secure-store",
    "expo-web-browser",
    "expo-font",
    ["expo-local-authentication", { faceIDPermission: "Vixi uses Face ID to confirm approvals and payments." }],
    [
      "expo-speech-recognition",
      {
        microphonePermission: "Vixi listens while you hold the orb or the mic button to talk or dictate.",
        speechRecognitionPermission: "Vixi turns your voice into text for dictation and voice memos. It happens on your iPhone when your iPhone supports it.",
        androidSpeechServicePackages: ["com.google.android.googlequicksearchbox", "com.google.android.as"],
      },
    ],
    // expo-notifications: local leave-time alerts, plus chat push (lib/push.ts) in builds with HERMES_PUSH=1 (iOS) /
    // HERMES_GOOGLE_SERVICES_FILE (Android). Expo applies its config plugin
    // automatically anyway; it is listed here only for the Android small icon (white Vixi symbol) and accent colour. The
    // aps-environment (push) entitlement it adds is stripped by ./plugins/with-no-push-entitlement (listed first, so it runs last).
    ["expo-notifications", { icon: "./assets/notification-icon.png", color: "#EF4036", enableRemoteNotifications: IOS_PAID }],
    // Launch screen (expo-splash-screen config plugin): the Vixi symbol on white, on near-black in dark mode.
    ["expo-splash-screen", {
      image: "./assets/splash-icon.png", imageWidth: 120, resizeMode: "contain", backgroundColor: "#FFFFFF",
      dark: { image: "./assets/splash-icon-dark.png", backgroundColor: "#0B0B10" },
    }],
    // Purpose strings only for what the app does. Reminders, Core Motion, Always location and temporary full accuracy are unused,
    // so their plugin defaults ("Allow $(PRODUCT_NAME) to access your reminders", ...) are switched off (M7). Shake uses the
    // accelerometer, which needs no permission prompt.
    ["expo-calendar", { calendarPermission: "Vixi reads and adds events when you ask it to.", remindersPermission: false }],
    ["expo-sensors", { motionPermission: false }],
    ["expo-contacts", { contactsPermission: "Vixi looks up people you mention." }],
    ["expo-location", {
      locationWhenInUsePermission: "Vixi uses your location only while the app is open: for directions, nearby requests, place reminders and leave-on-time alerts.",
      locationAlwaysAndWhenInUsePermission: false, locationAlwaysPermission: false, motionUsagePermission: false, locationFullAccuracyPermission: false,
      isIosBackgroundLocationEnabled: false, isAndroidBackgroundLocationEnabled: false,
    }],
    // Files in chat (docs/FILES.md §5): attach from the camera / photo library.
    ["expo-image-picker", { cameraPermission: CAMERA_USAGE, photosPermission: "Vixi opens your photos when you attach them to a chat.", microphonePermission: "Vixi listens while you hold the orb or the mic button to talk or dictate." }],
    // Vixi for Education: Scan (QR) and the phone-capture / assignment camera; PDF export uses expo-print.
    ["expo-camera", { cameraPermission: CAMERA_USAGE, microphonePermission: "Vixi listens while you hold the orb or the mic button to talk or dictate.", recordAudioAndroid: false, barcodeScannerEnabled: true }],
    // Payments (docs/PAYMENTS.md): PaymentSheet for saving cards, 3-D Secure, Google Pay. The Apple merchant id is a
    // placeholder until the Apple Developer account + merchant id exist (iOS build blocked, P14).
    ["@stripe/stripe-react-native", { ...(APPLE_PAY ? { merchantIdentifier: APPLE_MERCHANT_ID } : {}), enableGooglePay: true }],
    // Plans bought in the app (lib/iap.ts, docs/runbooks/in-app-purchases.md): StoreKit 2 on iOS (no entitlement needed:
    // In-App Purchase is on for every App ID), Google Play Billing on Android. Products: tavix_{plus,pro}_{monthly,yearly}.
    "expo-iap",
    "./plugins/with-release-lint-off",
    "./plugins/with-release-signing",
    "./plugins/with-stripe-cocoapods",
    // App Intents: "Ask Vixi" for Siri / Spotlight / Action Button (Swift file compiled into the app target).
    "./plugins/with-tavix-intents",
    [
      "expo-build-properties",
      {
        android: {
          usesCleartextTraffic: ALLOW_CLEARTEXT, minSdkVersion: 31,
          // Play requires new apps and updates to target API 36 (since 2026-08-31).
          compileSdkVersion: 37, targetSdkVersion: 37,
          // Stripe RN references its optional Issuing push-provisioning SDK (not used, not bundled).
          extraProguardRules: "-dontwarn com.stripe.android.pushProvisioning.**",
        },
        ios: { deploymentTarget: "16.4" },
      },
    ],
  ],
  experiments: { typedRoutes: false },
  extra: {
    apiUrl: API_URL,
    edgeUrl: EDGE_URL,
    e2e: process.env.HERMES_E2E === "1",
    // The iOS build keeps the aps-environment entitlement only with HERMES_PUSH=1 (plugins/with-no-push-entitlement strips
    // it otherwise, paid account or not): without it chat push can never work, so Settings says so up front instead of
    // asking for permission first (iOS QA r2).
    iosPush: process.env.HERMES_PUSH === "1" && !LOCAL,
  },
});
