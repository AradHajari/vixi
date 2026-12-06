import markDark from '../../../brand/logo/vixi-mark-color-dark.svg'
import markLight from '../../../brand/logo/vixi-mark-color.svg'
import wordmarkDark from '../../../brand/logo/vixi-wordmark-color-dark.svg'
import wordmarkLight from '../../../brand/logo/vixi-wordmark-color.svg'
import tokens from '../../../brand/tokens.json'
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

export interface SettingsView {
  email: string | null
  pushEnabled: boolean
  pushBlocked: boolean
  /** This build cannot receive notifications (Android without Firebase config). */
  pushUnavailable: boolean
  lockAvailable: boolean
  lockEnabled: boolean
  lockLabel: string
  version: string
  envLabel: string | null
}

export interface Actions {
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

export function render(view: View, a: Actions): HTMLElement {
  switch (view.kind) {
    case 'blank':
      return h('section', { class: 'screen' })

    case 'signIn':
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

    case 'waiting':
      return screen([
        mark(true),
        h('h1', {}, view.title),
        h('p', { class: 'lead' }, view.body),
        h('div', { class: 'progress', role: 'progressbar', 'aria-label': view.title }),
      ])

    case 'noAgent':
      return screen(
        [
          mark(),
          h('h1', {}, 'Choose a plan to start'),
          h(
            'p',
            { class: 'lead' },
            'Your account does not have a Vixi yet. Pick a plan on your account page. Vixi is set up right after, and this screen moves on by itself.',
          ),
        ],
        [
          button('Open my account', 'primary', a.openAccount),
          button('Check again', 'secondary', a.retry),
          button('Sign out', 'link', a.signOut),
        ],
      )

    case 'offline':
      return screen(
        [
          mark(),
          h('h1', {}, 'You are offline'),
          h('p', { class: 'lead' }, 'Vixi needs an internet connection. It reconnects as soon as you are back online.'),
        ],
        [button('Try again', 'secondary', a.retry)],
      )

    case 'failed':
      return screen(
        [
          mark(),
          h('h1', {}, 'Vixi is not responding'),
          h('p', { class: 'lead' }, 'The app keeps trying in the background. You can also try again now.'),
          h('p', { class: 'small' }, view.message),
        ],
        [button('Try again', 'primary', a.retry), button('Sign out', 'link', a.signOut)],
      )

    case 'locked':
      return screen(
        [
          mark(),
          h('h1', {}, 'Vixi is locked'),
          h('p', { class: 'lead' }, `Use ${view.label} to open Vixi.`),
          view.failed ? h('p', { class: 'error-text', role: 'alert' }, 'That did not work. Try again.') : null,
        ],
        [button(`Unlock with ${view.label}`, 'primary', a.unlock)],
      )

    case 'onboardPush':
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

    case 'onboardLock':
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

    case 'settings': {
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
          h('p', { class: 'small' }, `Vixi ${s.version}${s.envLabel ? ` · ${s.envLabel}` : ''}`),
        ],
        [button('Back to Vixi', 'primary', a.closeSettings), button('Sign out', 'link', a.signOut)],
      )
    }
  }
}
