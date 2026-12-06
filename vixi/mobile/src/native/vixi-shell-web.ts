import { WebPlugin } from '@capacitor/core'
import type { SharePayload } from '../core/deeplink'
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

  setChrome(): Promise<void> {
    return Promise.resolve()
  }

  setPrivacyScreen(): Promise<void> {
    return Promise.resolve()
  }
}
