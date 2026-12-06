import markDark from '../../../brand/logo/vixi-mark-color-dark.svg'
import markLight from '../../../brand/logo/vixi-mark-color.svg'
import wordmarkDark from '../../../brand/logo/vixi-wordmark-color-dark.svg'
import wordmarkLight from '../../../brand/logo/vixi-wordmark-color.svg'
import tokens from '../../../brand/tokens.json'
import { isClock, quietHoursSummary, type QuietHours } from '../core/approvals'
import { describeReminder, type StoredReminder } from '../core/reminder'
import { planName, type PlanView } from '../core/store'
import { renderApprovalReview, renderApprovalsList, type ApprovalActions, type ApprovalReviewView, type ApprovalsListView } from './approvals'
import { h, img } from './dom'
import { isDark } from './theme'

/** What the bootstrap can show. app.ts maps the state machine (plus onboarding/settings) to one. */
export type View =
  | { kind: 'blank' }
  | { kind: 'signIn'; busy: boolean; message?: string | undefined; expired?: boolean }
  | { kind: 'waiting'; title: string; body: string }
  | { kind: 'noAgent' }
  | { kind: 'offline' }
  | { kind: 'failed'; message: string }
  | { kind: 'locked'; label: string; failed: boolean }
  | { kind: 'onboardPush' }
  | { kind: 'onboardLock'; label: string }
  | { kind: 'settings'; settings: SettingsView }
  | { kind: 'approvals'; list: ApprovalsListView }
  | { kind: 'approval'; review: ApprovalReviewView }

export interface SettingsView {
  email: string | null
  pushEnabled: boolean
  pushBlocked: boolean
  /** This build cannot receive notifications (Android without Firebase config). */
  pushUnavailable: boolean
  lockAvailable: boolean
  lockEnabled: boolean
  lockLabel: string
  /** Quiet hours from the account (shared by all the user's devices); null when not loaded. */
  quietHours: QuietHours | null
  /** Requests waiting for an answer; null when not loaded. */
  needsYou: number | null
  version: string
  envLabel: string | null
  /** Null until loaded, or when the server has no plan information for the app. */
  plan: PlanView | null
  /** Which store this device buys through, for the wording of the terms. */
  store: 'apple' | 'google' | null
  /** The plan section is working (a purchase or restore in progress). */
  planBusy: boolean
  planMessage: { kind: 'info' | 'error'; text: string } | null
  reminders: StoredReminder[]
}

export interface Actions extends ApprovalActions {
  signIn: (create: boolean) => void
  retry: () => void
  openAccount: () => void
  signOut: () => void
  unlock: () => void
  enablePush: () => void
  skipPush: () => void
  enableLock: () => void
  skipLock: () => void
  togglePush: (on: boolean) => void
  toggleLock: (on: boolean) => void
  closeSettings: () => void
  openPlans: () => void
  buyPlan: (productId: string) => void
  restorePurchases: () => void
  manageSubscription: () => void
  openLegal: (page: 'terms' | 'privacy') => void
  removeReminder: (id: string) => void
  openApprovals: () => void
  setQuietHours: (q: QuietHours) => void
}

const mark = (pulse = false) =>
  img(isDark() ? markDark : markLight, tokens.name.product, `mark${pulse ? ' mark--pulse' : ''}`)

type Item = Node | null

function screen(body: Item[], actions: Item[] = [], top?: Node): HTMLElement {
  return h(
    'section',
    { class: 'screen' },
    top ? h('div', { class: 'screen__top' }, top) : null,
    h('div', { class: 'screen__body' }, ...body),
    actions.length ? h('div', { class: 'screen__actions' }, ...actions) : null,
  )
}

const button = (label: string, kind: 'primary' | 'secondary' | 'link', onClick: () => void, disabled = false) =>
  h('button', { class: kind, type: 'button', onclick: onClick, disabled }, label)

function toggle(label: string, hint: string | null, on: boolean, disabled: boolean, onChange: (on: boolean) => void) {
  const sw = h('button', {
    class: 'switch',
    type: 'button',
    role: 'switch',
    'aria-checked': String(on),
    'aria-label': label,
    disabled,
    onclick: () => onChange(!on),
  })
  return h(
    'div',
    { class: 'row' },
    h('div', { class: 'row__label' }, h('span', {}, label), hint ? h('span', { class: 'row__hint' }, hint) : null),
    sw,
  )
}

const chip = (label: string, onClick: () => void, disabled = false, aria?: string) =>
  h('button', { class: 'chip', type: 'button', onclick: onClick, disabled, 'aria-label': aria }, label)

function row(label: string, hint: string | null, action: Node | null = null): HTMLElement {
  return h(
    'div',
    { class: 'row' },
    h('div', { class: 'row__label' }, h('span', {}, label), hint ? h('span', { class: 'row__hint' }, hint) : null),
    action,
  )
}

function shortDate(iso: string): string {
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' })
}

/** The plan section. Never links to or mentions buying anywhere but this device's store. */
function planSection(s: SettingsView, a: Actions): Item[] {
  const p = s.plan
  if (!p) return []
  const rows: HTMLElement[] = []
  const busy = s.planBusy
  if (p.kind === 'plan') {
    rows.push(row(`Vixi ${planName(p.plan)}`, p.note))
  } else if (p.kind === 'managed') {
    const hint =
      p.status === 'past_due'
        ? 'Your last payment did not go through. Update it in your subscriptions.'
        : p.renews
          ? `Renews ${shortDate(p.renews)}`
          : null
    rows.push(row(`Vixi ${planName(p.plan)}`, hint, chip('Manage', a.manageSubscription, busy)))
  } else {
    rows.push(row(`Vixi ${planName(p.plan)}`, 'Your current plan'))
    for (const o of p.offers) {
      rows.push(
        row(
          `${planName(o.plan)} · ${o.interval === 'month' ? 'monthly' : 'yearly'}`,
          `${o.price} per ${o.interval}`,
          chip('Subscribe', () => a.buyPlan(o.productId), busy, `Subscribe to ${planName(o.plan)}, ${o.price} per ${o.interval}`),
        ),
      )
    }
  }
  const items: Item[] = [h('div', { class: 'section-title' }, 'Plan'), h('div', { class: 'list' }, ...rows)]
  if (s.planMessage) {
    items.push(h('p', { class: s.planMessage.kind === 'error' ? 'error-text' : 'small', role: 'status' }, s.planMessage.text))
  }
  if (p.kind !== 'plan') {
    const account = s.store === 'google' ? 'Google account' : 'Apple Account'
    items.push(
      p.kind === 'offer'
        ? h(
            'p',
            { class: 'small fine' },
            `Payment is charged to your ${account}. A subscription renews automatically at the same price unless you cancel it at least 24 hours before the period ends. Manage or cancel it in your ${account} subscriptions.`,
          )
        : null,
      h(
        'div',
        { class: 'inline-actions' },
        button(busy ? 'Working…' : 'Restore purchases', 'link', a.restorePurchases, busy),
        button('Terms', 'link', () => a.openLegal('terms')),
        button('Privacy', 'link', () => a.openLegal('privacy')),
      ),
    )
  }
  return items
}

function reminderSection(s: SettingsView, a: Actions): Item[] {
  if (!s.reminders.length) return []
  return [
    h('div', { class: 'section-title' }, 'Location reminders'),
    h(
      'div',
      { class: 'list' },
      ...s.reminders.map((r) =>
        row(r.title, describeReminder(r), chip('Remove', () => a.removeReminder(r.id), false, `Remove the reminder ${r.title}`)),
      ),
    ),
    h('p', { class: 'small' }, 'Kept on this phone only. Each one goes off once.'),
  ]
}

/** "From 22:00 to 07:00" as two time fields; a change saves the whole setting. */
function quietHoursRows(q: QuietHours, onChange: (q: QuietHours) => void): Node[] {
  const time = (label: string, value: string, set: (v: string) => QuietHours) =>
    h(
      'label',
      { class: 'row' },
      h('span', { class: 'row__label' }, label),
      h('input', {
        class: 'time',
        type: 'time',
        value,
        onchange: (e: Event) => {
          const v = (e.target as HTMLInputElement).value
          if (isClock(v)) onChange(set(v))
        },
      }),
    )
  const rows: Node[] = [
    toggle('Quiet hours', quietHoursSummary(q), q.enabled, false, (on) => onChange({ ...q, enabled: on })),
  ]
  if (q.enabled) {
    rows.push(
      time('From', q.start, (start) => ({ ...q, start })),
      time('Until', q.end, (end) => ({ ...q, end })),
      toggle(
        'Approvals silent too',
        'Otherwise approvals and questions still come through, so Vixi is not left waiting',
        q.includeApprovals,
        false,
        (on) => onChange({ ...q, includeApprovals: on }),
      ),
    )
  }
  return rows
}

function renderApprovals(view: Extract<View, { kind: 'approvals' }>, a: Actions): HTMLElement {
  return renderApprovalsList(view.list, a)
}

function renderApproval(view: Extract<View, { kind: 'approval' }>, a: Actions): HTMLElement {
  return renderApprovalReview(view.review, a)
}

function renderBlank(): HTMLElement {
  return h('section', { class: 'screen' })
}

function renderSignIn(view: Extract<View, { kind: 'signIn' }>, a: Actions): HTMLElement {
  return screen(
    [
      img(isDark() ? wordmarkDark : wordmarkLight, tokens.name.product, 'wordmark'),
      h('h1', {}, view.expired ? 'Sign in again' : tokens.name.tagline),
      h(
        'p',
        { class: 'lead' },
        view.expired
          ? 'Your session ended. Sign in to pick up where you left off.'
          : 'Sign in with your Vixi AI account. The sign-in page opens in a secure browser window, and Vixi opens as soon as you are done.',
      ),
      view.message ? h('p', { class: 'error-text', role: 'alert' }, view.message) : null,
    ],
    [
      button(view.busy ? 'Opening…' : 'Sign in', 'primary', () => a.signIn(false), view.busy),
      button('Create an account', 'link', () => a.signIn(true), view.busy),
    ],
  )
}

function renderWaiting(view: Extract<View, { kind: 'waiting' }>): HTMLElement {
  return screen([
    mark(true),
    h('h1', {}, view.title),
    h('p', { class: 'lead' }, view.body),
    h('div', { class: 'progress', role: 'progressbar', 'aria-label': view.title }),
  ])
}

function renderNoAgent(_view: Extract<View, { kind: 'noAgent' }>, a: Actions): HTMLElement {
  return screen(
    [
      mark(),
      h('h1', {}, 'Choose a plan to start'),
      h(
        'p',
        { class: 'lead' },
        'Your account does not have a Vixi yet. As soon as your plan includes one, Vixi is set up and this screen moves on by itself.',
      ),
    ],
    [
      button('Plans', 'primary', a.openPlans),
      button('Open my account', 'secondary', a.openAccount),
      button('Check again', 'secondary', a.retry),
      button('Sign out', 'link', a.signOut),
    ],
  )
}

function renderOffline(_view: Extract<View, { kind: 'offline' }>, a: Actions): HTMLElement {
  return screen(
    [
      mark(),
      h('h1', {}, 'You are offline'),
      h('p', { class: 'lead' }, 'Vixi needs an internet connection. It reconnects as soon as you are back online.'),
    ],
    [button('Try again', 'secondary', a.retry)],
  )
}

function renderFailed(view: Extract<View, { kind: 'failed' }>, a: Actions): HTMLElement {
  return screen(
    [
      mark(),
      h('h1', {}, 'Vixi is not responding'),
      h('p', { class: 'lead' }, 'The app keeps trying in the background. You can also try again now.'),
      h('p', { class: 'small' }, view.message),
    ],
    [button('Try again', 'primary', a.retry), button('Sign out', 'link', a.signOut)],
  )
}

function renderLocked(view: Extract<View, { kind: 'locked' }>, a: Actions): HTMLElement {
  return screen(
    [
      mark(),
      h('h1', {}, 'Vixi is locked'),
      h('p', { class: 'lead' }, `Use ${view.label} to open Vixi.`),
      view.failed ? h('p', { class: 'error-text', role: 'alert' }, 'That did not work. Try again.') : null,
    ],
    [button(`Unlock with ${view.label}`, 'primary', a.unlock)],
  )
}

function renderOnboardPush(_view: Extract<View, { kind: 'onboardPush' }>, a: Actions): HTMLElement {
  return screen(
    [
      mark(),
      h('h1', {}, 'Get a notification when Vixi needs you'),
      h(
        'p',
        { class: 'lead' },
        'Vixi notifies you when it needs your approval, when it has a question, and when a task you gave it is done. Tap a notification to go straight to that chat.',
      ),
    ],
    [button('Turn on notifications', 'primary', a.enablePush), button('Not now', 'link', a.skipPush)],
  )
}

function renderOnboardLock(view: Extract<View, { kind: 'onboardLock' }>, a: Actions): HTMLElement {
  return screen(
    [
      mark(),
      h('h1', {}, `Lock Vixi with ${view.label}`),
      h(
        'p',
        { class: 'lead' },
        `Vixi can read your email and act for you. With the lock on, opening the app asks for ${view.label} first, and the app switcher hides your chats.`,
      ),
    ],
    [button(`Use ${view.label}`, 'primary', a.enableLock), button('Not now', 'link', a.skipLock)],
  )
}

function renderSettings(view: Extract<View, { kind: 'settings' }>, a: Actions): HTMLElement {
  const s = view.settings
  return screen(
    [
      h('h1', {}, 'App settings'),
      s.email ? h('p', { class: 'lead' }, `Signed in as ${s.email}`) : null,
      h('div', { class: 'section-title' }, 'On this device'),
      h(
        'div',
        { class: 'list' },
        toggle(
          'Notifications',
          s.pushUnavailable
            ? 'Not available in this build'
            : s.pushBlocked
              ? 'Turned off in system settings'
              : 'Approvals, questions and finished tasks',
          s.pushEnabled,
          s.pushBlocked,
          a.togglePush,
        ),
        toggle(
          `Lock with ${s.lockLabel}`,
          s.lockAvailable ? 'Asked when you open Vixi' : 'Not set up on this device',
          s.lockEnabled,
          !s.lockAvailable,
          a.toggleLock,
        ),
      ),
      s.needsYou !== null
        ? h(
            'div',
            { class: 'list' },
            h(
              'button',
              { class: 'row row--button', type: 'button', onclick: a.openApprovals },
              h('div', { class: 'row__label' }, h('span', {}, 'Needs you'), h('span', { class: 'row__hint' }, 'Approvals and questions waiting for your answer')),
              h('span', { class: s.needsYou ? 'badge' : 'row__hint' }, String(s.needsYou)),
            ),
          )
        : null,
      s.quietHours
        ? h('div', { class: 'section-title' }, 'Quiet hours · all your devices')
        : null,
      s.quietHours ? h('div', { class: 'list' }, ...quietHoursRows(s.quietHours, a.setQuietHours)) : null,
      ...planSection(s, a),
      ...reminderSection(s, a),
      h('p', { class: 'small' }, `Vixi ${s.version}${s.envLabel ? ` · ${s.envLabel}` : ''}`),
    ],
    [button('Back to Vixi', 'primary', a.closeSettings), button('Sign out', 'link', a.signOut)],
  )
}

type Renderers = { [K in View['kind']]: (view: Extract<View, { kind: K }>, a: Actions) => HTMLElement }

const RENDERERS: Renderers = {
  approvals: renderApprovals,
  approval: renderApproval,
  blank: renderBlank,
  signIn: renderSignIn,
  waiting: renderWaiting,
  noAgent: renderNoAgent,
  offline: renderOffline,
  failed: renderFailed,
  locked: renderLocked,
  onboardPush: renderOnboardPush,
  onboardLock: renderOnboardLock,
  settings: renderSettings,
}

export function render(view: View, a: Actions): HTMLElement {
  return (RENDERERS[view.kind] as (view: View, a: Actions) => HTMLElement)(view, a)
}
