import { expiryLabel, HOLD_MS, isOpen, REPLY_MAX, type Approval } from '../core/approvals'
import { h } from './dom'

/** The list of requests waiting for the user (vixi://approvals). */
export interface ApprovalsListView {
  items: Approval[]
  loading: boolean
  error: string | null
  now: number
}

/** One request to review (vixi://approvals/<id>, or a tapped approval notification). */
export interface ApprovalReviewView {
  approval: Approval | null
  loading: boolean
  /** What Approve takes here: see core/approvals.ts approveRequirement. */
  requirement: 'hold' | 'holdAndVerify' | 'unavailable'
  verifyLabel: string
  busy: boolean
  /** The outcome once answered (or why it cannot be), shown instead of the buttons. */
  message: string | null
  error: string | null
  now: number
}

export interface ApprovalActions {
  openApproval: (id: string) => void
  approve: (id: string) => void
  deny: (id: string) => void
  reply: (id: string, text: string) => void
  closeApprovals: () => void
}

const button = (label: string, kind: 'primary' | 'secondary' | 'link' | 'danger', onClick: () => void, disabled = false) =>
  h('button', { class: kind, type: 'button', onclick: onClick, disabled }, label)

function shell(title: string, body: (Node | null)[], actions: (Node | null)[]): HTMLElement {
  return h(
    'section',
    { class: 'screen screen--top' },
    h('div', { class: 'screen__body' }, h('h1', {}, title), ...body),
    h('div', { class: 'screen__actions' }, ...actions),
  )
}

/**
 * Approve by holding: the action fires only after the press lasts HOLD_MS, so a stray tap never
 * approves. The fill shows the progress; letting go early cancels.
 */
export function holdButton(label: string, onHeld: () => void, disabled = false): HTMLElement {
  let timer: ReturnType<typeof setTimeout> | null = null
  const el = h('button', { class: 'primary hold', type: 'button', disabled, 'aria-label': `${label}: press and hold` }, h('span', { class: 'hold__label' }, label))
  el.style.setProperty('--hold-ms', `${HOLD_MS}ms`)
  const cancel = () => {
    if (timer) clearTimeout(timer)
    timer = null
    el.classList.remove('hold--active')
  }
  const start = (e: Event) => {
    e.preventDefault()
    if (timer || (el as HTMLButtonElement).disabled) return
    el.classList.add('hold--active')
    timer = setTimeout(() => {
      timer = null
      el.classList.remove('hold--active')
      onHeld()
    }, HOLD_MS)
  }
  el.addEventListener('pointerdown', start)
  for (const type of ['pointerup', 'pointerleave', 'pointercancel']) el.addEventListener(type, cancel)
  el.addEventListener('keydown', (e) => {
    if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) start(e)
  })
  el.addEventListener('keyup', cancel)
  el.addEventListener('contextmenu', (e) => e.preventDefault())
  return el
}

function agentLine(a: Approval, now: number): string {
  return `${a.agent.label} · ${expiryLabel(a, now)}`
}

export function renderApprovalsList(v: ApprovalsListView, a: ApprovalActions): HTMLElement {
  const body: (Node | null)[] = []
  if (v.loading) body.push(h('div', { class: 'progress', role: 'progressbar', 'aria-label': 'Loading' }))
  else if (v.error) body.push(h('p', { class: 'error-text', role: 'alert' }, v.error))
  else if (!v.items.length) body.push(h('p', { class: 'lead' }, 'Nothing is waiting for you. When Vixi needs your approval or an answer, it shows up here and as a notification.'))
  else {
    body.push(
      h(
        'div',
        { class: 'list' },
        ...v.items.map((item) =>
          h(
            'button',
            { class: 'row row--button', type: 'button', onclick: () => a.openApproval(item.id) },
            h(
              'div',
              { class: 'row__label' },
              h('span', { class: 'row__title' }, item.kind === 'question' ? item.body : item.title),
              h('span', { class: 'row__hint' }, item.kind === 'question' ? agentLine(item, v.now) : `${item.body.slice(0, 80)} · ${agentLine(item, v.now)}`),
            ),
            item.risk === 'high' ? h('span', { class: 'badge badge--risk' }, 'Risky') : null,
          ),
        ),
      ),
    )
  }
  const title = v.items.length ? `Needs you (${v.items.length})` : 'Needs you'
  return shell(title, body, [button('Back to Vixi', 'primary', a.closeApprovals)])
}

function renderMissingApproval(v: ApprovalReviewView, a: ApprovalActions): HTMLElement {
  return shell(
    v.loading ? 'Loading…' : 'Request not found',
    [
      v.loading ? h('div', { class: 'progress', role: 'progressbar', 'aria-label': 'Loading' }) : null,
      v.error ? h('p', { class: 'error-text', role: 'alert' }, v.error) : null,
      !v.loading && !v.error ? h('p', { class: 'lead' }, 'It may have been answered already, or it belongs to another account.') : null,
    ],
    [button('Back to Vixi', 'primary', a.closeApprovals)],
  )
}

function reviewBody(item: Approval, v: ApprovalReviewView, question: boolean): (Node | null)[] {
  return [
    h('p', { class: 'small' }, agentLine(item, v.now)),
    item.risk === 'high' ? h('p', { class: 'badge badge--risk' }, 'Flagged as risky by the safety check') : null,
    question ? h('p', { class: 'lead question' }, item.body) : h('pre', { class: 'command', 'aria-label': 'The command' }, item.body),
    item.detail ? h('p', { class: 'small' }, item.detail) : null,
    !item.complete && !question ? h('p', { class: 'small' }, 'This command is longer than the phone can show in full.') : null,
    v.message ? h('p', { class: 'lead outcome', role: 'status' }, v.message) : null,
    v.error ? h('p', { class: 'error-text', role: 'alert' }, v.error) : null,
  ]
}

function questionControls(
  item: Approval,
  v: ApprovalReviewView,
  a: ApprovalActions,
  body: (Node | null)[],
  actions: (Node | null)[],
): void {
  const input = h('textarea', {
    class: 'reply',
    rows: '3',
    maxlength: String(REPLY_MAX),
    placeholder: 'Your answer',
    'aria-label': 'Your answer',
    disabled: v.busy,
  }) as HTMLTextAreaElement
  if (item.choices?.length) {
    body.push(
      h(
        'div',
        { class: 'choices' },
        ...item.choices.map((c) => button(c, 'secondary', () => a.reply(item.id, c), v.busy)),
      ),
    )
  }
  body.push(input)
  actions.push(
    button(v.busy ? 'Sending…' : 'Send answer', 'primary', () => {
      const text = input.value.trim()
      if (text) a.reply(item.id, text)
      else input.focus()
    }, v.busy),
    button('Skip this question', 'link', () => a.deny(item.id), v.busy),
  )
}

function approvalControls(
  item: Approval,
  v: ApprovalReviewView,
  a: ApprovalActions,
  body: (Node | null)[],
  actions: (Node | null)[],
): void {
  if (v.requirement === 'unavailable') {
    body.push(h('p', { class: 'small' }, 'Approving a risky request needs Face ID, fingerprint or a passcode on this phone. You can still deny it, or approve it on your computer.'))
  } else {
    body.push(
      h(
        'p',
        { class: 'small' },
        v.requirement === 'holdAndVerify' ? `Hold Approve for a second, then confirm with ${v.verifyLabel}.` : 'Hold Approve for a second to confirm.',
      ),
    )
    actions.push(holdButton(v.busy ? 'Sending…' : 'Approve once', () => a.approve(item.id), v.busy))
  }
  actions.push(button('Deny', 'danger', () => a.deny(item.id), v.busy))
}

export function renderApprovalReview(v: ApprovalReviewView, a: ApprovalActions): HTMLElement {
  const item = v.approval
  if (!item) return renderMissingApproval(v, a)

  const open = isOpen(item, v.now) && !v.message
  const question = item.kind === 'question'
  const body = reviewBody(item, v, question)
  const actions: (Node | null)[] = []
  if (open) (question ? questionControls : approvalControls)(item, v, a, body, actions)
  actions.push(button(open ? 'Decide later' : 'Back', 'link', a.closeApprovals, v.busy))
  return shell(question ? 'Vixi has a question' : item.title, body, actions)
}
