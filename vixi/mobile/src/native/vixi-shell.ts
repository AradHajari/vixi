import { registerPlugin, type PluginListenerHandle } from '@capacitor/core'
import type { SharePayload, SharedFile } from '../core/deeplink'
import type { ReminderRequest, StoredReminder } from '../core/reminder'
import type { StoreProduct, StorePurchase } from '../core/store'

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
 * - `scanDocument`: VisionKit's document camera (iOS) or ML Kit's document scanner (Android),
 *   returned as one PDF.
 * - location reminders: the native code asks the owner to confirm each one (a system alert the
 *   page cannot draw or skip), asks for location and notification permission, and keeps the
 *   geofence on the device (iOS: a UNLocationNotificationTrigger; Android: a Play services
 *   geofence that posts a local notification).
 * - `store*`: StoreKit 2 / Google Play Billing. Only the bundled bootstrap page may call them.
 * - `setBadge`: the app icon's "needs you" count (iOS; Android badges follow the notifications).
 *
 * Approval notifications are answered natively, without this page (ios/App/App/ApprovalNotifications.swift,
 * android/.../ApprovalNotifications.kt): they POST the push's single-use action token to
 * `plugins.VixiShell.apiOrigin` from capacitor.config.ts.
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

  /** `file` is null when the owner cancelled. Rejects with code UNAVAILABLE without a scanner. */
  scanDocument(): Promise<{ file: SharedFile | null }>

  /** Confirm (native alert), get permissions, geocode `place` if needed, and schedule. `reminder`
   * is null when the owner said no. Rejects with PERMISSION_DENIED, NOT_FOUND or LIMIT. */
  addLocationReminder(options: { reminder: ReminderRequest }): Promise<{ reminder: StoredReminder | null }>
  listLocationReminders(): Promise<{ reminders: StoredReminder[] }>
  removeLocationReminder(options: { id: string }): Promise<void>

  /** Which store this build sells through, if any (`google` needs Play services). */
  storeAvailable(): Promise<{ store: 'apple' | 'google' | null }>
  storeProducts(options: { ids: string[] }): Promise<{ products: StoreProduct[] }>
  /** `purchase` is null when cancelled or pending (Ask to Buy, a slow payment method). */
  storePurchase(options: { productId: string; accountToken: string }): Promise<{ purchase: StorePurchase | null }>
  /** Purchases the server has not confirmed yet (unfinished / unacknowledged). */
  storePending(): Promise<{ purchases: StorePurchase[] }>
  /** Every current subscription, after syncing with the store (Restore purchases). */
  storeRestore(): Promise<{ purchases: StorePurchase[] }>
  /** Tell the store the server has the purchase (iOS finishes the transaction). */
  storeFinish(options: { id: string }): Promise<void>
  /** The system's subscription management screen. */
  storeManage(): Promise<void>

  /** The app icon's "needs you" count (iOS; Android badges follow the notifications). */
  setBadge(options: { count: number }): Promise<void>

  /** `share`: content is waiting (takePendingShare). `storePurchase`: a purchase arrived outside a
   * storePurchase call (a renewal, an Ask to Buy approval); see storePending. */
  addListener(event: 'share' | 'storePurchase', listener: () => void): Promise<PluginListenerHandle>
}

export const VixiShell = registerPlugin<VixiShellPlugin>('VixiShell', {
  web: () => import('./vixi-shell-web').then((m) => new m.VixiShellWeb()),
})
