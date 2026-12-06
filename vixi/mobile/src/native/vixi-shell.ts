import { registerPlugin, type PluginListenerHandle } from '@capacitor/core'
import type { SharePayload } from '../core/deeplink'

/**
 * The app's own small native plugin (ios/App/App/VixiShellPlugin.swift,
 * android/app/src/main/java/dev/tavix/vixi/VixiShellPlugin.kt). It covers what no official
 * Capacitor plugin does:
 *
 * - `authenticate`: a system browser sign-in session that returns the redirect
 *   (ASWebAuthenticationSession on iOS, Custom Tabs on Android). Credentials are never typed
 *   into the app's WebView.
 * - `secure*`: Keychain / Keystore storage for the session tokens. Native code answers only
 *   while the bundled bootstrap page is loaded, so the remote agent page cannot read tokens.
 * - share intake: content shared to Vixi from other apps, held until a page consumes it.
 * - `setChrome`: the colour behind the system bars, matched to the page.
 * - `setPrivacyScreen`: hide the app's content in the app switcher when the app lock is on.
 * - `pushSupported`: false on an Android build without Firebase config (google-services.json),
 *   where the push plugin would throw.
 */
export interface VixiShellPlugin {
  authenticate(options: { url: string; callbackScheme: string }): Promise<{ url: string }>
  secureGet(options: { key: string }): Promise<{ value: string | null }>
  secureSet(options: { key: string; value: string }): Promise<void>
  secureRemove(options: { key: string }): Promise<void>
  /** Returns and clears the pending share, if any. */
  takePendingShare(): Promise<{ share: SharePayload | null }>
  /** Stash a share (from a `vixi://share` link) for the agent page to pick up. */
  setPendingShare(options: { share: SharePayload }): Promise<void>
  setChrome(options: { color: string; dark: boolean }): Promise<void>
  setPrivacyScreen(options: { enabled: boolean }): Promise<void>
  pushSupported(): Promise<{ supported: boolean }>
  addListener(event: 'share', listener: () => void): Promise<PluginListenerHandle>
}

export const VixiShell = registerPlugin<VixiShellPlugin>('VixiShell', {
  web: () => import('./vixi-shell-web').then((m) => new m.VixiShellWeb()),
})
