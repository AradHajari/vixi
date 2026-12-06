import { App } from '@capacitor/app'
import { Capacitor } from '@capacitor/core'
import { Haptics, ImpactStyle, NotificationType } from '@capacitor/haptics'
import { PushNotifications } from '@capacitor/push-notifications'
import { StatusBar, Style } from '@capacitor/status-bar'
import { ENV } from '../config/build'
import { classifyUrl } from '../core/allowlist'
import { parseDeepLink, resolveRouteUrl, routeFromPush, type Route } from '../core/deeplink'
import { VixiShell } from '../native/vixi-shell'
import { LOCK_GRACE_MS, verifyUser } from '../services/lock'
import { addReminder, scanIntoNewChat } from '../services/routes'
import { loadSettings } from '../services/settings'
import { putInComposer } from './composer'
import { showLock } from './lock-overlay'

/**
 * Runs inside the agent's web app (and pages on the accounts host) in the app's WebView. Native
 * code injects it at document start, after Capacitor's own bridge script, on allowlisted origins
 * only (iOS: VixiBridgeViewController; Android: MainActivity). It adds what the browser cannot:
 * notification taps and links while the app is open, shared content, the app lock, haptics and
 * native chrome colours. It never sees the session tokens.
 */

declare global {
  interface Window {
    __vixiShell?: boolean
    /** Small API for the web app (or a Vixi web plugin) to call native features. */
    VixiNative?: {
      version: string
      platform: string
      haptic(kind?: 'light' | 'medium' | 'success' | 'warning' | 'error'): void
      confirm(reason: string): Promise<boolean>
      openSettings(): void
      /** Scan a document with the camera and attach it to a new chat. */
      scanDocument(): void
    }
  }
}

/** Paths on the accounts host that ask for credentials. The app signs in natively instead. */
const SIGN_IN_PATHS = /^\/(sign-?in|sign-?up|login|register)(\/|$)/i

function bootstrapUrl(query: string): string {
  const origin = Capacitor.getPlatform() === 'ios' ? 'capacitor://localhost' : 'https://localhost'
  return `${origin}/index.html${query}`
}

function navigate(url: string): void {
  if (url !== location.href) location.assign(url)
}

async function openRoute(route: Route | null): Promise<void> {
  if (!route || route.kind === 'authCallback') return
  if (route.kind === 'settings') {
    location.assign(bootstrapUrl(`?settings=1&next=${encodeURIComponent(location.href)}`))
    return
  }
  if (route.kind === 'share') {
    await VixiShell.setPendingShare({ share: route.share })
    return
  }
  if (route.kind === 'scan') {
    await scanIntoNewChat()
    return
  }
  if (route.kind === 'remind') {
    // The same reminder can arrive twice: shown in the foreground, then its banner tapped.
    const key = `vixi.reminder.${JSON.stringify(route.reminder)}`
    if (sessionStorage.getItem(key)) return
    sessionStorage.setItem(key, '1')
    await addReminder(route.reminder)
    return
  }
  if (route.kind === 'approvals') {
    // Answering needs the session, which only the bundled bootstrap holds.
    location.assign(bootstrapUrl(`?approvals=${encodeURIComponent(route.id ?? '1')}&next=${encodeURIComponent(location.href)}`))
    return
  }
  const settings = await loadSettings()
  const agentUrl = settings.agentUrl ?? (classifyUrl(location.href, ENV) === 'agent' ? location.origin : null)
  const url = agentUrl ? resolveRouteUrl(route, agentUrl) : route.kind === 'open' ? route.url : null
  if (url) navigate(url)
}

async function takeShare(): Promise<void> {
  const { share } = await VixiShell.takePendingShare()
  if (!share) return
  if (classifyUrl(location.href, ENV) !== 'agent') {
    // Not on the agent yet (e.g. the accounts host): put it back for the agent page.
    await VixiShell.setPendingShare({ share })
    return
  }
  if (await putInComposer(share)) void Haptics.impact({ style: ImpactStyle.Light }).catch(() => undefined)
}

/** Match the native bar areas to the page background so the app looks edge to edge. */
function syncChrome(): void {
  const parse = (value: string) => /rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?/.exec(value)
  const pick = () => {
    for (const el of [document.body, document.documentElement]) {
      const m = parse(getComputedStyle(el).backgroundColor)
      if (m && (m[4] === undefined || Number(m[4]) > 0)) return m
    }
    return null
  }
  let last = ''
  const apply = () => {
    const m = pick()
    if (!m) return
    const [r, g, b] = [Number(m[1]), Number(m[2]), Number(m[3])]
    const color = `#${[r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')}`
    if (color === last) return
    last = color
    const dark = 0.2126 * r + 0.7152 * g + 0.0722 * b < 128
    void VixiShell.setChrome({ color, dark }).catch(() => undefined)
    void StatusBar.setStyle({ style: dark ? Style.Dark : Style.Light }).catch(() => undefined)
  }
  apply()
  let queued = false
  const schedule = () => {
    if (queued) return
    queued = true
    requestAnimationFrame(() => {
      queued = false
      apply()
    })
  }
  new MutationObserver(schedule).observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['class', 'style', 'data-theme'],
  })
  new MutationObserver(schedule).observe(document.body, { attributes: true, attributeFilter: ['class', 'style'] })
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', schedule)
}

/** Lock again after the app sat in the background longer than the grace period. */
function setupLock(): void {
  let hiddenAt: number | null = null
  let locking = false
  void App.addListener('appStateChange', ({ isActive }) => {
    if (!isActive) {
      hiddenAt = Date.now()
      return
    }
    const away = hiddenAt === null ? 0 : Date.now() - hiddenAt
    hiddenAt = null
    if (locking || away < LOCK_GRACE_MS) return
    void loadSettings().then(async (s) => {
      if (!s.lockEnabled || locking) return
      locking = true
      await showLock(() => verifyUser('Unlock Vixi'))
      locking = false
    })
  })
}

/** Two-finger long press opens the app's own settings (notifications, lock, sign out). */
function setupSettingsGesture(): void {
  let timer: ReturnType<typeof setTimeout> | null = null
  const cancel = () => {
    if (timer) clearTimeout(timer)
    timer = null
  }
  document.addEventListener(
    'touchstart',
    (e) => {
      cancel()
      if (e.touches.length !== 2) return
      timer = setTimeout(() => {
        void Haptics.impact({ style: ImpactStyle.Medium }).catch(() => undefined)
        void openRoute({ kind: 'settings' })
      }, 900)
    },
    { passive: true },
  )
  for (const type of ['touchend', 'touchcancel', 'touchmove']) document.addEventListener(type, cancel, { passive: true })
}

function exposeApi(): void {
  window.VixiNative = {
    version: '1',
    platform: Capacitor.getPlatform(),
    haptic(kind = 'light') {
      const p =
        kind === 'light' || kind === 'medium'
          ? Haptics.impact({ style: kind === 'light' ? ImpactStyle.Light : ImpactStyle.Medium })
          : Haptics.notification({
              type: kind === 'success' ? NotificationType.Success : kind === 'warning' ? NotificationType.Warning : NotificationType.Error,
            })
      void p.catch(() => undefined)
    },
    confirm: (reason) => verifyUser(reason),
    openSettings: () => void openRoute({ kind: 'settings' }),
    scanDocument: () => void openRoute({ kind: 'scan' }),
  }
}

function main(): void {
  if (window.__vixiShell || !Capacitor.isNativePlatform()) return
  const kind = classifyUrl(location.href, ENV)
  if (kind === 'other') return
  window.__vixiShell = true

  // Credentials are never typed into the WebView: a sign-in page on the accounts host means the
  // browser session ended, so go back to the bootstrap, which signs in natively and returns here.
  if (kind === 'app' && SIGN_IN_PATHS.test(location.pathname)) {
    location.replace(bootstrapUrl('?reauth=1'))
    return
  }

  void App.addListener('appUrlOpen', ({ url }) => void openRoute(parseDeepLink(url, ENV)))
  void PushNotifications.addListener('pushNotificationActionPerformed', (action) =>
    void openRoute(routeFromPush(action.notification.data, ENV)),
  )
  void PushNotifications.addListener('pushNotificationReceived', (notification) => {
    void Haptics.notification({ type: NotificationType.Success }).catch(() => undefined)
    // A reminder the agent just set up while the owner is in the app: ask now, not after a tap.
    const route = routeFromPush(notification.data, ENV)
    if (route?.kind === 'remind') void openRoute(route)
  })
  void VixiShell.addListener('share', () => void takeShare())
  setupLock()
  exposeApi()

  const ready = () => {
    syncChrome()
    setupSettingsGesture()
    void takeShare()
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', ready, { once: true })
  else ready()
}

main()
