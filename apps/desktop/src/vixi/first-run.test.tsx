// First run offers the Vixi account first, then your own key: a plain Anthropic API key (the key form's
// first option, Anthropic's own API) and a Claude subscription (the `claude-code` row). Upstream's flow:
// apps/desktop/src/components/onboarding (vixi/UPSTREAM-EDITS.md).
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { ApiKeyForm, FEATURED_ID, Picker } from '@/components/onboarding'
import { $desktopOnboarding, type OnboardingContext } from '@/store/onboarding'
import { makeOAuthProvider } from '@/test/oauth-provider'

const idle = {
  configured: false,
  flow: { status: 'idle' },
  mode: 'oauth',
  reason: null,
  requested: false,
  firstRunSkipped: false,
  manual: false,
  localEndpoint: false,
  freeTierReady: false
} as const

const ctx: OnboardingContext = { requestGateway: async () => undefined as never }

afterEach(() => {
  cleanup()
  window.localStorage.clear()
  $desktopOnboarding.set({ ...idle, configured: null, providers: null })
})

describe('first-run choices', () => {
  it('features the Vixi account, with Anthropic key and Claude subscription one step away', async () => {
    expect(FEATURED_ID).toBe('vixi')
    $desktopOnboarding.set({
      ...idle,
      providers: [
        makeOAuthProvider('claude-code', 'Claude Code'),
        { ...makeOAuthProvider('anthropic', 'Anthropic'), flow: 'external' },
        makeOAuthProvider('vixi', 'Vixi')
      ]
    })
    render(<Picker ctx={ctx} />)

    const rows = screen.getAllByRole('button').map(button => button.textContent ?? '')
    expect(rows[0]).toContain('Vixi')

    fireEvent.click(screen.getByRole('button', { name: /Other providers/ }))
    expect(screen.getByText('Anthropic Account')).toBeTruthy()
    expect(screen.getByText(/Anthropic OAuth: .*Subscription/)).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'I have an API key' }))
    await waitFor(() => expect(screen.getByText('Direct access to Claude on the Anthropic API.')).toBeTruthy())
  })

  it('the key form leads with a plain Anthropic API key and saves it as ANTHROPIC_API_KEY', async () => {
    const onSave = vi.fn(async () => ({ ok: true }))
    render(<ApiKeyForm canGoBack={false} onBack={() => undefined} onSave={onSave} />)

    expect(screen.getByText('Direct access to Claude on the Anthropic API.')).toBeTruthy()
    fireEvent.change(screen.getByPlaceholderText('Paste API key'), { target: { value: 'sk-ant-test' } })
    fireEvent.click(screen.getByRole('button', { name: 'Connect' }))

    await waitFor(() => expect(onSave).toHaveBeenCalled())
    expect(onSave.mock.calls[0]).toEqual(expect.arrayContaining(['ANTHROPIC_API_KEY', 'sk-ant-test', 'Anthropic']))
  })
})
