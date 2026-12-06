import type { CapacitorConfig } from '@capacitor/cli'
import { allowNavigationEntries, appOrigin, resolveEnv } from './src/config/env'

// Build-time environment; the same values are baked into the web bundle by vite.config.ts.
const env = resolveEnv({
  env: process.env.VIXI_ENV,
  baseDomain: process.env.VIXI_BASE_DOMAIN,
  devScheme: process.env.VIXI_DEV_SCHEME,
})

const config: CapacitorConfig = {
  appId: 'dev.tavix.vixi',
  appName: 'Vixi',
  webDir: 'dist',
  // The web app can tell it runs inside the Vixi shell (and which version) from the user agent.
  appendUserAgent: 'VixiApp/0.1',
  loggingBehavior: env.name === 'production' ? 'none' : 'debug',
  server: {
    // The bootstrap (sign-in, waiting, offline screens) is bundled; the agent's web app is
    // loaded from these hosts only. Every other URL opens outside the app.
    allowNavigation: allowNavigationEntries(env),
    // Load failures of the agent page land on the bundled offline screen.
    errorPath: 'error.html',
    androidScheme: 'https',
    iosScheme: 'capacitor',
  },
  ios: {
    // App.swift keeps the WebView inside the safe area, so no automatic insets.
    contentInset: 'never',
    limitsNavigationsToAppBoundDomains: false,
  },
  android: {
    allowMixedContent: false,
    captureInput: false,
    webContentsDebuggingEnabled: env.name !== 'production',
  },
  plugins: {
    SplashScreen: {
      // The OS launch screen already shows the mark; the bootstrap paints on the same paper
      // colour right after, so no extra plugin splash (it would sit inside the safe area and jump).
      launchShowDuration: 0,
      launchAutoHide: true,
      launchFadeOutDuration: 0,
      showSpinner: false,
      splashFullScreen: false,
      splashImmersive: false,
    },
    PushNotifications: {
      presentationOptions: ['badge', 'sound', 'alert'],
    },
    VixiShell: {
      // Native code answers approval notifications (Approve / Deny / Reply) here, with no page loaded.
      apiOrigin: appOrigin(env),
    },
    SystemBars: {
      // The upstream web app does not opt into viewport-fit=cover, so let Capacitor keep the
      // WebView out of the system bars.
      insetsHandling: 'native',
    },
    CapacitorHttp: {
      // Never patch window.fetch: the agent's web app streams over fetch and WebSockets.
      enabled: false,
    },
  },
}

export default config
