import { App } from '@capacitor/app'
import { Browser } from '@capacitor/browser'
import { CapacitorCookies } from '@capacitor/core'
import { Network } from '@capacitor/network'
import { Preferences } from '@capacitor/preferences'
import { PushNotifications } from '@capacitor/push-notifications'
import { SplashScreen } from '@capacitor/splash-screen'
import { StatusBar, Style } from '@capacitor/status-bar'
import { BUILD, ENV } from './config/build'
import { appOrigin, SITE_ORIGIN } from './config/env'
import { INITIAL, effectFor, transition, type Event, type State } from './core/agent-state'
import { approveRequirement, isApprovalId, outcomeMessage, type Approval, type Decision, type QuietHours } from './core/approvals'
import { isAllowedInApp } from './core/allowlist'
import { parseDeepLink, resolveRouteUrl, routeFromPush, type Route } from './core/deeplink'
import { AuthError } from './core/oidc'
import type { StoredReminder } from './core/reminder'
import { planView, type StoreName, type StoreProduct, type StoreState } from './core/store'
import { VixiShell } from './native/vixi-shell'
import { ApprovalRefused, VixiApi } from './services/api'
import { Auth, SessionExpired, SignInCancelled } from './services/auth'
import { NetworkError } from './services/http'
import { biometricInfo, verifyUser } from './services/lock'
import { pushPermission, requestPushPermission, syncPushRegistration, unregisterPush } from './services/push'
import { addReminder, scanIntoNewChat } from './services/routes'
import { buy, restore, syncPendingPurchases } from './services/store'
import { loadSettings, resetAccountSettings, updateSettings } from './services/settings'
import type { ApprovalReviewView, ApprovalsListView } from './ui/approvals'
import { render, type Actions, type SettingsView, type View } from './ui/screens'
import { isDark, paperColor } from './ui/theme'

type Overlay =
  | { kind: 'onboardPush' }
  | { kind: 'onboardLock'; label: string }
  | { kind: 'settings'; view: SettingsView }
  | { kind: 'approvals'; list: ApprovalsListView }
  | { kind: 'approval'; review: ApprovalReviewView }

/** States in which the approvals screens may show: signed in and past the app lock. */
const APPROVALS_STATES = new Set<State['name']>(['checking', 'waking', 'provisioning', 'ready', 'noAgent', 'offline', 'failed'])

const LOAD_ERRORS_KEY = 'vixi.loadErrors'

/**
 * The bootstrap: runs the state machine in core/agent-state.ts, renders the matching screen and
 * performs each state's effect. When the agent is ready it hands the WebView over to the agent's
 * web app (a full navigation; this script ends there). The agent page gets its native features
 * from the shell script (src/shell), which native code injects into allowlisted pages.
 */
export class Bootstrap {
  private readonly auth = new Auth(ENV)
  private readonly api = new VixiApi(ENV, this.auth)
  private state: State = INITIAL
  private overlay: Overlay | null = null
  private pendingRoute: Route | null = null
  /** A vixi://approvals link or approval notification, shown once signed in and unlocked. */
  private pendingApprovals: { id?: string } | null = null
  private deferredLoad: string | null = null
  private generation = 0
  private createAccount = false
  private unlockFailed = false
  private splashHidden = false
  private lockLabel = 'Face ID'
  // Plan section of the settings screen.
  private storeState: StoreState | null = null
  private storeDevice: StoreName | null = null
  private storeProducts: StoreProduct[] = []
  private planBusy = false
  private planMessage: SettingsView['planMessage'] = null

  constructor(private readonly root: HTMLElement) {}

  async start(): Promise<void> {
    this.syncChrome()
    window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
      this.syncChrome()
      this.render()
    })

    // Register listeners before anything awaits, so retained native events reach us.
    void App.addListener('appUrlOpen', ({ url }) => void this.handleRoute(parseDeepLink(url, ENV)))
    void PushNotifications.addListener('pushNotificationActionPerformed', (action) =>
      void this.handleRoute(routeFromPush(action.notification.data, ENV)),
    )
    void Network.addListener('networkStatusChange', (s) => this.dispatch({ type: s.connected ? 'NETWORK_UP' : 'NETWORK_DOWN' }))
    void Browser.addListener('browserFinished', () => {
      if (this.state.name === 'noAgent') this.dispatch({ type: 'RETRY' })
    })
    void VixiShell.addListener('storePurchase', () => {
      if (this.auth.signedIn) void syncPendingPurchases(this.api).then(() => this.refreshPlan())
    })

    const params = new URLSearchParams(location.search)
    const launch = await App.getLaunchUrl().catch(() => undefined)
    if (launch?.url) await this.handleRoute(parseDeepLink(launch.url, ENV))
    const next = params.get('next')
    if (next && isAllowedInApp(next, ENV)) this.pendingRoute = { kind: 'open', url: next }
    // From the agent page's shell script: ?approvals=1 (the list) or ?approvals=<id>.
    const approvals = params.get('approvals')
    if (approvals) this.pendingApprovals = isApprovalId(approvals) ? { id: approvals } : {}

    const [signedIn, settings, bio] = await Promise.all([this.auth.load(), loadSettings(), biometricInfo()])
    if (bio.available) this.lockLabel = bio.label
    await VixiShell.setPrivacyScreen({ enabled: settings.lockEnabled }).catch(() => undefined)
    if (params.has('settings')) await this.openSettings()

    const loadErrors = params.get('from') === 'load-error' ? await this.countLoadError() : 0
    this.dispatch({ type: 'LAUNCHED', signedIn, lockEnabled: settings.lockEnabled })
    if (loadErrors > 0 && this.state.name === 'checking') {
      // The agent page itself failed to load. Back off before trying again so a broken page
      // does not reload in a tight loop.
      const online = (await Network.getStatus()).connected
      this.state = online
        ? { name: 'failed', message: 'Your Vixi page did not load.', attempt: loadErrors - 1 }
        : { name: 'offline', resume: 'checking' }
      this.render()
      this.runEffect()
    }
  }

  // ---- state machine -------------------------------------------------------------------------

  private dispatch(event: Event): void {
    const next = transition(this.state, event)
    if (next === this.state) return
    this.state = next
    this.render()
    this.runEffect()
    this.maybeShowApprovals()
  }

  private runEffect(): void {
    const gen = ++this.generation
    const stale = () => gen !== this.generation
    const effect = effectFor(this.state)
    const fail = (e: unknown) => {
      if (!stale()) void this.onError(e)
    }

    switch (effect.type) {
      case 'none':
        return
      case 'unlock':
        void this.unlock()
        return
      case 'signIn':
        this.signIn().catch(fail)
        return
      case 'fetchAgent':
        this.api
          .agent()
          .then((agent) => {
            if (!stale()) this.dispatch({ type: 'AGENT', agent })
          })
          .catch(fail)
        return
      case 'wake':
        this.api
          .wake()
          .then((r) => {
            if (stale()) return
            this.dispatch(r.ready ? { type: 'POLL' } : { type: 'WAKE_PENDING', retryAfterMs: r.retryAfterMs })
          })
          .catch(fail)
        return
      case 'wait':
        setTimeout(() => {
          if (stale()) return
          this.dispatch(this.state.name === 'failed' ? { type: 'RETRY' } : { type: 'POLL' })
        }, effect.ms)
        return
      case 'load':
        this.load(effect.url).catch(fail)
        return
    }
  }

  private async onError(e: unknown): Promise<void> {
    if (e instanceof SessionExpired) {
      this.dispatch({ type: 'UNAUTHORIZED' })
      return
    }
    if (e instanceof NetworkError) {
      const { connected } = await Network.getStatus()
      if (!connected) {
        this.dispatch({ type: 'NETWORK_DOWN' })
        return
      }
    }
    const message = e instanceof Error ? e.message : String(e)
    if (this.state.name === 'signingIn') this.dispatch({ type: 'SIGN_IN_FAILED', message })
    else this.dispatch({ type: 'FAILED', message })
  }

  // ---- effects -------------------------------------------------------------------------------

  private async unlock(): Promise<void> {
    const ok = await verifyUser('Unlock Vixi')
    if (ok) {
      this.unlockFailed = false
      this.dispatch({ type: 'UNLOCKED' })
    } else {
      this.unlockFailed = true
      this.render()
    }
  }

  private async signIn(): Promise<void> {
    try {
      await this.auth.signIn({ create: this.createAccount })
    } catch (e) {
      if (e instanceof SignInCancelled) {
        this.dispatch({ type: 'SIGN_IN_CANCELLED' })
        return
      }
      const message = e instanceof AuthError ? e.message : e instanceof NetworkError ? 'Check your connection and try again.' : String(e)
      this.dispatch({ type: 'SIGN_IN_FAILED', message })
      return
    }
    // A different account starts fresh: onboarding again, no old push registration. Signing
    // back in to the same account (an expired session) keeps both.
    const me = await this.api.me().catch(() => null)
    const previous = await loadSettings()
    if (!me || me.email !== previous.email) await resetAccountSettings()
    if (me) await updateSettings({ email: me.email || null })
    this.dispatch({ type: 'SIGNED_IN' })
  }

  private async load(agentUrl: string): Promise<void> {
    const settings = await updateSettings({ agentUrl })
    if (!this.overlay && !settings.onboarded) {
      this.overlay = { kind: 'onboardPush' }
      if ((await pushPermission()) !== 'prompt') await this.afterPushOnboarding()
    }
    if (this.overlay) {
      this.deferredLoad = agentUrl
      this.render()
      return
    }
    await syncPushRegistration(this.api)
    // Purchases the server has not confirmed yet (a renewal, an interrupted purchase). Usually
    // there are none and this returns at once; never hold the app up for long.
    await Promise.race([syncPendingPurchases(this.api), new Promise((r) => setTimeout(r, 4000))])
    const target = (this.pendingRoute && resolveRouteUrl(this.pendingRoute, agentUrl)) ?? agentUrl
    const handoff = await this.api.webSession(target)
    await Preferences.remove({ key: LOAD_ERRORS_KEY })
    location.replace(handoff ?? target)
  }

  private resumeLoad(): void {
    const url = this.deferredLoad
    this.deferredLoad = null
    this.render()
    if (url && this.state.name === 'ready') this.load(url).catch((e: unknown) => void this.onError(e))
  }

  private async countLoadError(): Promise<number> {
    const { value } = await Preferences.get({ key: LOAD_ERRORS_KEY })
    const [count = 0, at = 0] = (value ?? '').split(':').map(Number)
    const next = Date.now() - at < 120_000 ? count + 1 : 1
    await Preferences.set({ key: LOAD_ERRORS_KEY, value: `${next}:${Date.now()}` })
    return next
  }

  // ---- routes --------------------------------------------------------------------------------

  private async handleRoute(route: Route | null): Promise<void> {
    if (!route || route.kind === 'authCallback') return
    if (route.kind === 'settings') {
      await this.openSettings()
      return
    }
    if (route.kind === 'share') {
      // Held natively; the agent page's shell script puts it into the composer.
      await VixiShell.setPendingShare({ share: route.share })
      return
    }
    if (route.kind === 'scan') {
      await scanIntoNewChat()
      return
    }
    if (route.kind === 'remind') {
      await addReminder(route.reminder)
      if (this.overlay?.kind === 'settings') await this.refreshSettings()
      return
    }
    if (route.kind === 'approvals') {
      this.pendingApprovals = route.id ? { id: route.id } : {}
      this.maybeShowApprovals()
      return
    }
    this.pendingRoute = route
  }

  // ---- phone approvals -----------------------------------------------------------------------

  /** The overlay now (after an await, when it may have changed since it was set). */
  private currentOverlay(): Overlay | null {
    return this.overlay
  }

  private maybeShowApprovals(): void {
    const target = this.pendingApprovals
    if (!target || !this.auth.signedIn || !APPROVALS_STATES.has(this.state.name)) return
    this.pendingApprovals = null
    if (target.id) void this.showApproval(target.id)
    else void this.showApprovals()
  }

  private async showApprovals(): Promise<void> {
    this.overlay = { kind: 'approvals', list: { items: [], loading: true, error: null, now: Date.now() } }
    this.render()
    try {
      const { approvals, needsYou } = await this.api.approvals()
      void VixiShell.setBadge({ count: needsYou }).catch(() => undefined)
      if (this.currentOverlay()?.kind !== 'approvals') return
      this.overlay = { kind: 'approvals', list: { items: approvals, loading: false, error: null, now: Date.now() } }
    } catch (e) {
      if (e instanceof SessionExpired) return this.dispatch({ type: 'UNAUTHORIZED' })
      if (this.currentOverlay()?.kind !== 'approvals') return
      this.overlay = { kind: 'approvals', list: { items: [], loading: false, error: outcomeMessage('error'), now: Date.now() } }
    }
    this.render()
  }

  private async reviewFor(approval: Approval | null, patch: Partial<ApprovalReviewView> = {}): Promise<ApprovalReviewView> {
    const bio = await biometricInfo()
    return {
      approval,
      loading: false,
      requirement: approveRequirement(approval?.risk ?? 'normal', bio.available),
      verifyLabel: bio.available ? bio.label : this.lockLabel,
      busy: false,
      message: approval && approval.status !== 'pending' ? outcomeMessage(approval.status) : null,
      error: null,
      now: Date.now(),
      ...patch,
    }
  }

  private async showApproval(id: string): Promise<void> {
    this.overlay = { kind: 'approval', review: await this.reviewFor(null, { loading: true }) }
    this.render()
    let review: ApprovalReviewView
    try {
      review = await this.reviewFor(await this.api.approval(id))
    } catch (e) {
      if (e instanceof SessionExpired) return this.dispatch({ type: 'UNAUTHORIZED' })
      review = await this.reviewFor(null, { error: outcomeMessage('error') })
    }
    if (this.currentOverlay()?.kind !== 'approval') return
    this.overlay = { kind: 'approval', review }
    this.render()
  }

  private setReview(patch: Partial<ApprovalReviewView>): void {
    if (this.overlay?.kind !== 'approval') return
    this.overlay = { kind: 'approval', review: { ...this.overlay.review, ...patch, now: Date.now() } }
    this.render()
  }

  /** Answer from the review screen. Approve has already been held; it is verified here when it can be. */
  private async answer(id: string, decision: Decision, text?: string): Promise<void> {
    if (this.overlay?.kind !== 'approval' || this.overlay.review.busy) return
    let confirmed = false
    if (decision === 'approve') {
      const { requirement } = this.overlay.review
      if (requirement === 'unavailable') return
      if (requirement === 'holdAndVerify') {
        confirmed = await verifyUser('Approve this request')
        if (!confirmed) return this.setReview({ error: 'Not confirmed. Nothing was approved.' })
      }
    }
    this.setReview({ busy: true, error: null })
    try {
      const view = await this.api.resolveApproval(id, { decision, ...(text ? { text } : {}), ...(confirmed ? { confirmed } : {}) })
      this.setReview({ busy: false, approval: view, message: outcomeMessage(view.status) })
    } catch (e) {
      if (e instanceof SessionExpired) return this.dispatch({ type: 'UNAUTHORIZED' })
      if (e instanceof ApprovalRefused) {
        const closed = e.code === 'already_resolved' || e.code === 'expired'
        const message = e.code === 'expired' ? outcomeMessage('expired_error') : e.code === 'already_resolved' ? outcomeMessage('already_resolved') : null
        this.setReview({ busy: false, ...(closed ? { message } : { error: message ?? 'Vixi did not accept that answer.' }) })
      } else {
        this.setReview({ busy: false, error: outcomeMessage('error') })
      }
    }
    // The icon badge; the server's background push also withdraws the notification.
    void this.api
      .approvals()
      .then(({ needsYou }) => VixiShell.setBadge({ count: needsYou }))
      .catch(() => undefined)
  }

  private async saveQuietHours(q: QuietHours): Promise<void> {
    if (this.overlay?.kind !== 'settings') return
    // Show the change right away; the saved value replaces it.
    this.overlay = { kind: 'settings', view: { ...this.overlay.view, quietHours: q } }
    this.render()
    try {
      const saved = await this.api.setQuietHours(q)
      const current = this.currentOverlay()
      if (current?.kind === 'settings') this.overlay = { kind: 'settings', view: { ...current.view, quietHours: saved } }
    } catch {
      await this.refreshSettings()
      return
    }
    this.render()
  }

  // ---- onboarding and settings ---------------------------------------------------------------

  private async afterPushOnboarding(): Promise<void> {
    const bio = await biometricInfo()
    const settings = await loadSettings()
    if (bio.available && !settings.lockEnabled) {
      this.overlay = { kind: 'onboardLock', label: bio.label }
    } else {
      this.overlay = null
      await updateSettings({ onboarded: true })
    }
  }

  private async settingsView(): Promise<SettingsView> {
    const signedIn = this.auth.signedIn
    const [settings, permission, bio, reminders, quietHours, waiting] = await Promise.all([
      loadSettings(),
      pushPermission(),
      biometricInfo(),
      VixiShell.listLocationReminders()
        .then((r) => r.reminders)
        .catch((): StoredReminder[] => []),
      signedIn ? this.api.quietHours().catch(() => null) : Promise.resolve(null),
      signedIn ? this.api.approvals().catch(() => null) : Promise.resolve(null),
    ])
    if (waiting) void VixiShell.setBadge({ count: waiting.needsYou }).catch(() => undefined)
    return {
      quietHours,
      needsYou: waiting?.needsYou ?? null,
      email: settings.email,
      pushEnabled: permission === 'granted' && !!settings.pushDeviceId,
      pushBlocked: permission === 'denied' || permission === 'unavailable',
      pushUnavailable: permission === 'unavailable',
      lockAvailable: bio.available,
      lockEnabled: settings.lockEnabled,
      lockLabel: bio.available ? bio.label : 'Face ID or fingerprint',
      version: BUILD.version,
      envLabel: ENV.name === 'production' ? null : `${ENV.name} · ${appOrigin(ENV)}`,
      plan: this.storeState ? planView(this.storeState, this.storeDevice, this.storeProducts) : null,
      store: this.storeDevice,
      planBusy: this.planBusy,
      planMessage: this.planMessage,
      reminders,
    }
  }

  private async openSettings(): Promise<void> {
    this.planMessage = null
    this.overlay = { kind: 'settings', view: await this.settingsView() }
    this.render()
    void this.refreshPlan()
  }

  /** Load the plan section: the server's view, then this store's localised products. */
  private async refreshPlan(): Promise<void> {
    if (!this.auth.signedIn || this.overlay?.kind !== 'settings') return
    try {
      const [state, device] = await Promise.all([
        this.api.store(),
        VixiShell.storeAvailable()
          .then((r) => r.store)
          .catch(() => null),
      ])
      this.storeState = state
      this.storeDevice = device
      if (state && device && state[device] && state.billedBy === 'none') {
        const ids = state.products.map((p) => p.id)
        this.storeProducts = await VixiShell.storeProducts({ ids })
          .then((r) => r.products)
          .catch((): StoreProduct[] => [])
      } else {
        this.storeProducts = []
      }
    } catch {
      // Offline or the server is busy: keep what we had; the section is hidden without it.
    }
    await this.refreshSettings()
  }

  private async planAction(work: () => Promise<SettingsView['planMessage']>): Promise<void> {
    if (this.planBusy) return
    this.planBusy = true
    this.planMessage = null
    await this.refreshSettings()
    try {
      this.planMessage = await work()
    } catch (e) {
      this.planMessage = { kind: 'error', text: e instanceof Error ? e.message : String(e) }
    }
    this.planBusy = false
    await this.refreshPlan()
  }

  /** Redraw the open settings screen. It must not load the plan again: refreshPlan ends here. */
  private async refreshSettings(): Promise<void> {
    const open = (): boolean => this.overlay?.kind === 'settings'
    if (!open()) return
    const view = await this.settingsView()
    if (!open()) return // closed while loading
    this.overlay = { kind: 'settings', view }
    this.render()
  }

  private readonly actions: Actions = {
    signIn: (create) => {
      this.createAccount = create
      this.dispatch({ type: 'SIGN_IN' })
    },
    retry: () => this.dispatch({ type: 'RETRY' }),
    // `client=vixi-app` tells the accounts pages they are inside the app, so they offer no
    // purchase outside the app store (vixi/CONTRACT.md "In-app purchases").
    openAccount: () => void Browser.open({ url: `${appOrigin(ENV)}/account?client=vixi-app`, presentationStyle: 'popover' }),
    openPlans: () => void this.openSettings(),
    buyPlan: (productId) =>
      void this.planAction(async () => {
        const token = this.storeState?.accountToken
        if (!token) return { kind: 'error', text: 'Plans are not available right now.' }
        const outcome = await buy(this.api, productId, token)
        switch (outcome.kind) {
          case 'done':
            return { kind: 'info', text: 'Thank you. Your plan is active, and Vixi picks up the change in a moment.' }
          case 'pending':
            return { kind: 'info', text: 'Your purchase is waiting for approval. Vixi applies it as soon as it goes through.' }
          case 'cancelled':
            return null
          case 'failed':
            return { kind: 'error', text: outcome.message }
        }
      }),
    restorePurchases: () =>
      void this.planAction(async () => {
        const { restored } = await restore(this.api)
        return { kind: 'info', text: restored ? 'Your purchases are restored.' : 'There was nothing to restore.' }
      }),
    manageSubscription: () => void VixiShell.storeManage().catch(() => undefined),
    openLegal: (page) => void Browser.open({ url: `${SITE_ORIGIN}/${page}`, presentationStyle: 'popover' }),
    removeReminder: (id) =>
      void (async () => {
        await VixiShell.removeLocationReminder({ id }).catch(() => undefined)
        await this.refreshSettings()
      })(),
    signOut: () => void this.signOut(),
    unlock: () => void this.unlock(),
    enablePush: () =>
      void (async () => {
        if ((await requestPushPermission()) === 'granted') await updateSettings({ pushDeclined: false })
        else await updateSettings({ pushDeclined: true })
        await this.afterPushOnboarding()
        if (!this.overlay) this.resumeLoad()
        else this.render()
      })(),
    skipPush: () =>
      void (async () => {
        await updateSettings({ pushDeclined: true })
        await this.afterPushOnboarding()
        if (!this.overlay) this.resumeLoad()
        else this.render()
      })(),
    enableLock: () =>
      void (async () => {
        if (await verifyUser('Turn on the app lock')) {
          await updateSettings({ lockEnabled: true })
          await VixiShell.setPrivacyScreen({ enabled: true }).catch(() => undefined)
        }
        await updateSettings({ onboarded: true })
        this.overlay = null
        this.resumeLoad()
      })(),
    skipLock: () =>
      void (async () => {
        await updateSettings({ onboarded: true })
        this.overlay = null
        this.resumeLoad()
      })(),
    togglePush: (on) =>
      void (async () => {
        if (on) {
          if ((await requestPushPermission()) === 'granted') await syncPushRegistration(this.api)
        } else {
          await unregisterPush(this.api)
        }
        await this.refreshSettings()
      })(),
    toggleLock: (on) =>
      void (async () => {
        if (await verifyUser(on ? 'Turn on the app lock' : 'Turn off the app lock')) {
          await updateSettings({ lockEnabled: on })
          await VixiShell.setPrivacyScreen({ enabled: on }).catch(() => undefined)
        }
        await this.refreshSettings()
      })(),
    closeSettings: () => {
      this.overlay = null
      this.resumeLoad()
    },
    openApprovals: () => void this.showApprovals(),
    openApproval: (id) => void this.showApproval(id),
    approve: (id) => void this.answer(id, 'approve'),
    deny: (id) => void this.answer(id, 'deny'),
    reply: (id, text) => void this.answer(id, 'reply', text),
    closeApprovals: () => {
      this.overlay = null
      this.resumeLoad()
    },
    setQuietHours: (q) => void this.saveQuietHours(q),
  }

  private async signOut(): Promise<void> {
    if (this.auth.signedIn) await unregisterPush(this.api).catch(() => undefined)
    await this.auth.signOut()
    // Drop the WebView's browser sessions for the accounts host and the agent.
    await CapacitorCookies.clearAllCookies().catch(() => undefined)
    await resetAccountSettings()
    this.overlay = null
    this.deferredLoad = null
    this.pendingRoute = null
    this.pendingApprovals = null
    await VixiShell.setBadge({ count: 0 }).catch(() => undefined)
    this.dispatch({ type: 'SIGN_OUT' })
    this.render()
  }

  // ---- rendering -----------------------------------------------------------------------------

  private view(): View {
    if (this.overlay?.kind === 'settings') return { kind: 'settings', settings: this.overlay.view }
    if (this.overlay?.kind === 'approvals') return { kind: 'approvals', list: this.overlay.list }
    if (this.overlay?.kind === 'approval') return { kind: 'approval', review: this.overlay.review }
    if (this.overlay?.kind === 'onboardPush') return { kind: 'onboardPush' }
    if (this.overlay?.kind === 'onboardLock') return { kind: 'onboardLock', label: this.overlay.label }
    const s = this.state
    switch (s.name) {
      case 'launching':
        return { kind: 'blank' }
      case 'locked':
        return { kind: 'locked', label: this.lockLabel, failed: this.unlockFailed }
      case 'signedOut':
        return { kind: 'signIn', busy: false, message: s.message, expired: s.reason === 'expired' }
      case 'signingIn':
        return { kind: 'signIn', busy: true }
      case 'waking':
        return {
          kind: 'waiting',
          title: 'Waking up Vixi',
          body: 'Vixi rests when you have not used it for a while. It is starting again and is usually ready in a few seconds.',
        }
      case 'provisioning':
        return {
          kind: 'waiting',
          title: 'Setting up your Vixi',
          body: 'Vixi is being prepared for you. The first start can take a minute or two. You can leave the app; it picks up where it left off.',
        }
      case 'checking':
        if (this.lastWaiting && s.attempt > 0) return this.lastWaiting
        return { kind: 'waiting', title: 'Opening Vixi', body: 'Connecting to your Vixi.' }
      case 'ready':
        return { kind: 'waiting', title: 'Opening Vixi', body: 'Connecting to your Vixi.' }
      case 'noAgent':
        return { kind: 'noAgent' }
      case 'offline':
        return { kind: 'offline' }
      case 'failed':
        return { kind: 'failed', message: s.message }
    }
  }

  private lastWaiting: View | null = null
  private lastKey = ''

  private render(): void {
    const view = this.view()
    if (view.kind === 'waiting') this.lastWaiting = view
    // Avoid re-animating an identical screen on every poll.
    const key = JSON.stringify(view)
    if (key !== this.lastKey) {
      this.lastKey = key
      this.root.replaceChildren(render(view, this.actions))
    }
    if (!this.splashHidden && view.kind !== 'blank') {
      this.splashHidden = true
      void SplashScreen.hide().catch(() => undefined)
    }
  }

  private syncChrome(): void {
    void VixiShell.setChrome({ color: paperColor(), dark: isDark() }).catch(() => undefined)
    void StatusBar.setStyle({ style: isDark() ? Style.Dark : Style.Light }).catch(() => undefined)
  }
}
