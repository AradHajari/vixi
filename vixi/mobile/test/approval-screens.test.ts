// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HOLD_MS, parseApproval, type Approval } from '../src/core/approvals'
import { holdButton, renderApprovalReview, type ApprovalActions, type ApprovalReviewView } from '../src/ui/approvals'

const NOW = Date.parse('2026-12-06T10:00:00Z')
const approval = (over: Record<string, unknown> = {}) =>
  parseApproval({
    id: '0b6a4c1e-8f2d-4c3b-9a7e-1d2c3b4a5f60',
    kind: 'approval',
    title: 'Vixi needs your approval',
    body: 'rm -rf build/',
    detail: null,
    choices: null,
    risk: 'normal',
    complete: true,
    agent: { kind: 'cloud', label: 'Vixi Cloud' },
    url: null,
    status: 'pending',
    createdAt: '2026-12-06T09:59:00Z',
    expiresAt: '2026-12-06T10:09:00Z',
    ...over,
  }) as Approval

const review = (a: Approval, over: Partial<ApprovalReviewView> = {}): ApprovalReviewView => ({
  approval: a,
  loading: false,
  requirement: 'holdAndVerify',
  verifyLabel: 'Face ID',
  busy: false,
  message: null,
  error: null,
  now: NOW,
  ...over,
})

const actions = (): ApprovalActions => ({
  openApproval: vi.fn(),
  approve: vi.fn(),
  deny: vi.fn(),
  reply: vi.fn(),
  closeApprovals: vi.fn(),
})

const press = (el: Element, type: string) => el.dispatchEvent(new Event(type, { bubbles: true, cancelable: true }))
const buttons = (root: HTMLElement) => [...root.querySelectorAll('button')].map((b) => b.textContent)

describe('hold to approve', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('fires only after the full hold', () => {
    const held = vi.fn()
    const el = holdButton('Approve once', held)
    press(el, 'pointerdown')
    vi.advanceTimersByTime(HOLD_MS - 1)
    expect(held).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(held).toHaveBeenCalledOnce()
  })

  it('a tap or letting go early approves nothing', () => {
    const held = vi.fn()
    const el = holdButton('Approve once', held)
    press(el, 'pointerdown')
    vi.advanceTimersByTime(HOLD_MS / 2)
    press(el, 'pointerup')
    vi.advanceTimersByTime(HOLD_MS * 2)
    press(el, 'click')
    expect(held).not.toHaveBeenCalled()
  })
})

describe('review screen', () => {
  it('shows the whole command with hold-to-approve and deny', () => {
    const a = actions()
    const root = renderApprovalReview(review(approval()), a)
    expect(root.querySelector('pre')?.textContent).toBe('rm -rf build/')
    expect(buttons(root)).toEqual(['Approve once', 'Deny', 'Decide later'])
    ;(root.querySelector('.danger') as HTMLButtonElement).click()
    expect(a.deny).toHaveBeenCalledWith(approval().id)
  })

  it('offers only deny for a risky request on a phone without verification', () => {
    const root = renderApprovalReview(review(approval({ risk: 'high' }), { requirement: 'unavailable' }), actions())
    expect(buttons(root)).toEqual(['Deny', 'Decide later'])
    expect(root.textContent).toContain('Flagged as risky')
  })

  it('takes a typed or chosen reply for a question', () => {
    const a = actions()
    const q = approval({ kind: 'question', body: 'Which branch?', choices: ['main', 'staging'] })
    const root = renderApprovalReview(review(q), a)
    const reply = root.querySelector('textarea') as HTMLTextAreaElement
    reply.value = '  release  '
    ;[...root.querySelectorAll('button')].find((b) => b.textContent === 'Send answer')?.click()
    expect(a.reply).toHaveBeenCalledWith(q.id, 'release')
    ;[...root.querySelectorAll('button')].find((b) => b.textContent === 'staging')?.click()
    expect(a.reply).toHaveBeenCalledWith(q.id, 'staging')
  })

  it('shows the outcome instead of buttons once answered or expired', () => {
    const answered = renderApprovalReview(review(approval({ status: 'approved' }), { message: 'Approved. Vixi will go ahead.' }), actions())
    expect(buttons(answered)).toEqual(['Back'])
    const expired = renderApprovalReview(review(approval(), { now: Date.parse('2026-12-06T11:00:00Z') }), actions())
    expect(buttons(expired)).toEqual(['Back'])
  })

  it('renders text as text, never as markup', () => {
    const root = renderApprovalReview(review(approval({ body: '<img src=x onerror=alert(1)>' })), actions())
    expect(root.querySelector('img')).toBeNull()
  })
})
