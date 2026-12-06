import { Capacitor } from '@capacitor/core'
import { Device } from '@capacitor/device'
import { PushNotifications } from '@capacitor/push-notifications'
import { VixiShell } from '../native/vixi-shell'
import type { VixiApi } from './api'
import { loadSettings, updateSettings } from './settings'

export type PushPermission = 'granted' | 'denied' | 'prompt' | 'unavailable'

let supported: Promise<boolean> | undefined

/** Whether this build can receive push at all (Android needs Firebase config). */
function pushSupported(): Promise<boolean> {
  supported ??= Capacitor.isNativePlatform()
    ? VixiShell.pushSupported().then((r) => r.supported, () => false)
    : Promise.resolve(false)
  return supported
}

export async function pushPermission(): Promise<PushPermission> {
  if (!(await pushSupported())) return 'unavailable'
  try {
    const { receive } = await PushNotifications.checkPermissions()
    return receive === 'granted' ? 'granted' : receive === 'denied' ? 'denied' : 'prompt'
  } catch {
    return 'unavailable'
  }
}

export async function requestPushPermission(): Promise<PushPermission> {
  if (!(await pushSupported())) return 'unavailable'
  const { receive } = await PushNotifications.requestPermissions()
  return receive === 'granted' ? 'granted' : 'denied'
}

/** The APNs (iOS) or FCM (Android) token, or null when the OS gives none in time. */
function deviceToken(timeoutMs: number): Promise<string | null> {
  return new Promise((resolve) => {
    const handles: Promise<{ remove: () => Promise<void> }>[] = []
    let settled = false
    const done = (value: string | null) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      for (const h of handles) void h.then((x) => x.remove())
      resolve(value)
    }
    const timer = setTimeout(() => done(null), timeoutMs)
    handles.push(PushNotifications.addListener('registration', (t) => done(t.value)))
    handles.push(PushNotifications.addListener('registrationError', () => done(null)))
    PushNotifications.register().catch(() => done(null))
  })
}

/**
 * Register this device with POST /api/push/register when notifications are allowed. Re-registers
 * only when the token changed. Never throws: notifications are an extra, not a reason to block.
 */
export async function syncPushRegistration(api: VixiApi, timeoutMs = 4000): Promise<void> {
  try {
    if ((await pushPermission()) !== 'granted') return
    const token = await deviceToken(timeoutMs)
    if (!token) return
    const settings = await loadSettings()
    if (settings.pushDeviceId && settings.pushToken === token) return
    const info = await Device.getInfo()
    const id = await api.registerPush({
      platform: Capacitor.getPlatform() === 'ios' ? 'ios' : 'android',
      token,
      deviceName: info.name ?? info.model,
    })
    if (settings.pushDeviceId && settings.pushDeviceId !== id) {
      await api.unregisterPush(settings.pushDeviceId).catch(() => undefined)
    }
    await updateSettings({ pushDeviceId: id, pushToken: token })
  } catch (e) {
    console.warn('[vixi] push registration skipped', e)
  }
}

export async function unregisterPush(api: VixiApi): Promise<void> {
  const settings = await loadSettings()
  if (settings.pushDeviceId) await api.unregisterPush(settings.pushDeviceId).catch(() => undefined)
  await updateSettings({ pushDeviceId: null, pushToken: null })
  if (await pushSupported()) await PushNotifications.unregister().catch(() => undefined)
}
