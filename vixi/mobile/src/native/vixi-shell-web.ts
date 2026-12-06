import { WebPlugin } from '@capacitor/core'
import type { SharePayload, SharedFile } from '../core/deeplink'
import type { StoredReminder } from '../core/reminder'
import type { StoreProduct, StorePurchase } from '../core/store'
import type { VixiShellPlugin } from './vixi-shell'

/** Browser stand-in so the bootstrap screens can be previewed with `npm run dev`. */
export class VixiShellWeb extends WebPlugin implements Omit<VixiShellPlugin, 'addListener'> {
  private share: SharePayload | null = null

  authenticate(): Promise<{ url: string }> {
    return Promise.reject(this.unavailable('Sign-in needs the iOS or Android app.'))
  }

  secureGet({ key }: { key: string }): Promise<{ value: string | null }> {
    return Promise.resolve({ value: sessionStorage.getItem(`vixi.secure.${key}`) })
  }

  secureSet({ key, value }: { key: string; value: string }): Promise<void> {
    sessionStorage.setItem(`vixi.secure.${key}`, value)
    return Promise.resolve()
  }

  secureRemove({ key }: { key: string }): Promise<void> {
    sessionStorage.removeItem(`vixi.secure.${key}`)
    return Promise.resolve()
  }

  takePendingShare(): Promise<{ share: SharePayload | null }> {
    const share = this.share
    this.share = null
    return Promise.resolve({ share })
  }

  setPendingShare({ share }: { share: SharePayload }): Promise<void> {
    this.share = share
    this.notifyListeners('share', {})
    return Promise.resolve()
  }

  pushSupported(): Promise<{ supported: boolean }> {
    return Promise.resolve({ supported: false })
  }

  setBadge(): Promise<void> {
    return Promise.resolve()
  }

  setChrome(): Promise<void> {
    return Promise.resolve()
  }

  setPrivacyScreen(): Promise<void> {
    return Promise.resolve()
  }

  scanDocument(): Promise<{ file: SharedFile | null }> {
    return Promise.reject(this.unavailable('Scanning needs the iOS or Android app.'))
  }

  addLocationReminder(): Promise<{ reminder: StoredReminder | null }> {
    return Promise.reject(this.unavailable('Location reminders need the iOS or Android app.'))
  }

  listLocationReminders(): Promise<{ reminders: StoredReminder[] }> {
    return Promise.resolve({ reminders: [] })
  }

  removeLocationReminder(): Promise<void> {
    return Promise.resolve()
  }

  storeAvailable(): Promise<{ store: 'apple' | 'google' | null }> {
    return Promise.resolve({ store: null })
  }

  storeProducts(): Promise<{ products: StoreProduct[] }> {
    return Promise.resolve({ products: [] })
  }

  storePurchase(): Promise<{ purchase: StorePurchase | null }> {
    return Promise.reject(this.unavailable('Purchases need the iOS or Android app.'))
  }

  storePending(): Promise<{ purchases: StorePurchase[] }> {
    return Promise.resolve({ purchases: [] })
  }

  storeRestore(): Promise<{ purchases: StorePurchase[] }> {
    return Promise.resolve({ purchases: [] })
  }

  storeFinish(): Promise<void> {
    return Promise.resolve()
  }

  storeManage(): Promise<void> {
    return Promise.resolve()
  }
}
