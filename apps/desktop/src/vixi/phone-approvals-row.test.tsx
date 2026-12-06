// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type * as NotificationsModule from '@/store/notifications'

import type * as ApiModule from './api'
import type { VixiAccount, VixiPhoneApprovals, VixiResult } from './api'

type Result = VixiResult<{ phone_approvals: VixiPhoneApprovals }>

const api = vi.hoisted(() => ({
  getVixiAccount: vi.fn<() => Promise<VixiAccount>>(),
  getVixiPhoneApprovals: vi.fn<() => Promise<Result>>(),
  setVixiPhoneApprovals: vi.fn<(scope: unknown, enabled: boolean) => Promise<Result>>()
}))

const notify = vi.hoisted(() => vi.fn())

vi.mock('./api', async importOriginal => ({ ...(await importOriginal<typeof ApiModule>()), ...api }))
vi.mock('@/store/notifications', async importOriginal => ({
  ...(await importOriginal<typeof NotificationsModule>()),
  notify
}))

const { PhoneApprovalsRow } = await import('./phone-approvals-row')

const links = { account: '', billing: '', cloud: '', sign_up: '' }
const signedIn: VixiAccount = { account_url: '', links, models: [], provider: 'vixi', signed_in: true, user: {} }
const signedOut: VixiAccount = { account_url: '', links, provider: 'vixi', signed_in: false }
const state = (over: Partial<VixiPhoneApprovals> = {}): Result => ({
  ok: true,
  phone_approvals: { available: true, choice: 'on', enabled: true, installed: true, ...over }
})

function mount() {
  return render(<PhoneApprovalsRow />)
}

const toggle = () => screen.getByRole('switch', { name: /approve from your phone/i })

beforeEach(() => {
  vi.clearAllMocks()
})

afterEach(cleanup)

describe('Approve from your phone', () => {
  it('shows the default-on state for a signed-in account', async () => {
    api.getVixiAccount.mockResolvedValue(signedIn)
    api.getVixiPhoneApprovals.mockResolvedValue(state())
    mount()
    await waitFor(() => expect(toggle().getAttribute('aria-checked')).toBe('true'))
    expect(toggle().hasAttribute('disabled')).toBe(false)
  })

  it('turns it off and says when it applies', async () => {
    api.getVixiAccount.mockResolvedValue(signedIn)
    api.getVixiPhoneApprovals.mockResolvedValue(state())
    api.setVixiPhoneApprovals.mockResolvedValue(state({ applied: 'now', choice: 'off', enabled: false }))
    mount()
    await waitFor(() => expect(toggle().getAttribute('aria-checked')).toBe('true'))
    fireEvent.click(toggle())
    await waitFor(() => expect(api.setVixiPhoneApprovals).toHaveBeenCalled())
    expect(api.setVixiPhoneApprovals.mock.calls[0]?.[1]).toBe(false)
    await waitFor(() => expect(toggle().getAttribute('aria-checked')).toBe('false'))
    expect(notify).toHaveBeenCalledWith({ kind: 'info', message: 'Saved. It applies now.' })
  })

  it('says so when the backend has no phone approvals', async () => {
    api.getVixiAccount.mockRejectedValue(new Error('404'))
    mount()
    await screen.findByText(/without phone approvals/i)
    expect(toggle().hasAttribute('disabled')).toBe(true)
  })

  it('is off and explains itself when signed out', async () => {
    api.getVixiAccount.mockResolvedValue(signedOut)
    api.getVixiPhoneApprovals.mockResolvedValue(state({ choice: 'unset', enabled: false, installed: false }))
    mount()
    await screen.findByText(/sign in to your vixi account/i)
    expect(toggle().getAttribute('aria-checked')).toBe('false')
    expect(toggle().hasAttribute('disabled')).toBe(true)
  })
})
