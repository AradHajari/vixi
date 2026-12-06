// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type * as HermesModule from '@/hermes'
import type * as ExternalLinkModule from '@/lib/external-link'
import type * as OnboardingModule from '@/store/onboarding'

import type * as ApiModule from './api'
import type { VixiAccount, VixiResult } from './api'

const api = vi.hoisted(() => ({
  getVixiAccount: vi.fn<() => Promise<VixiAccount>>(),
  refreshVixiAccount: vi.fn<() => Promise<VixiResult<VixiAccount>>>()
}))

const effects = vi.hoisted(() => ({
  confirm: vi.fn(async () => true),
  disconnect: vi.fn(async () => ({ ok: true })),
  openExternalLink: vi.fn(),
  startManualProviderOAuth: vi.fn()
}))

vi.mock('./api', async importOriginal => ({ ...(await importOriginal<typeof ApiModule>()), ...api }))
vi.mock('@/lib/external-link', async importOriginal => ({
  ...(await importOriginal<typeof ExternalLinkModule>()),
  openExternalLink: effects.openExternalLink
}))
vi.mock('@/store/confirm', () => ({ confirm: effects.confirm }))
vi.mock('@/store/onboarding', async importOriginal => ({
  ...(await importOriginal<typeof OnboardingModule>()),
  startManualProviderOAuth: effects.startManualProviderOAuth
}))
vi.mock('@/hermes', async importOriginal => ({
  ...(await importOriginal<typeof HermesModule>()),
  disconnectOAuthProvider: effects.disconnect
}))

const { allowanceView, VixiAccountSettings } = await import('./account-settings')

const links = {
  account: 'https://app.tavix.dev/account',
  billing: 'https://app.tavix.dev/billing',
  cloud: 'https://app.tavix.dev/agent',
  sign_up: 'https://app.tavix.dev/sign-up'
}

const signedOut: VixiAccount = { account_url: 'https://app.tavix.dev', links, provider: 'vixi', signed_in: false }

const signedIn: VixiAccount = {
  account_url: 'https://app.tavix.dev',
  allowance: { limit: 50, period: 'month', unit: 'usd', used: 12.5 },
  key_preview: '…a1b2',
  links,
  models: [
    { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5', tier: 'default' },
    { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5', tier: 'fast' }
  ],
  plan: 'pro',
  provider: 'vixi',
  signed_in: true,
  user: { email: 'ada@example.com', id: 'u1', name: 'Ada' }
}

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })

  return render(
    <QueryClientProvider client={client}>
      <VixiAccountSettings />
    </QueryClientProvider>
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  api.refreshVixiAccount.mockResolvedValue({ error: { code: 'offline', message: 'offline' }, ok: false })
})

afterEach(cleanup)

describe('VixiAccountSettings', () => {
  it('signed out: offers Vixi sign-in through the provider flow', async () => {
    api.getVixiAccount.mockResolvedValue(signedOut)
    const { container } = renderPage()

    fireEvent.click(await screen.findByRole('button', { name: /Sign in to Vixi/ }))

    expect(effects.startManualProviderOAuth).toHaveBeenCalledWith('vixi', 'default')
    expect(api.refreshVixiAccount).not.toHaveBeenCalled()
    expect(container.textContent).not.toMatch(/Nous|Hermes/)
  })

  it('signed in: shows the account, plan and allowance, and links out to manage them', async () => {
    api.getVixiAccount.mockResolvedValue(signedIn)
    renderPage()

    expect(await screen.findByText('Ada')).toBeTruthy()
    expect(screen.getByText('ada@example.com')).toBeTruthy()
    expect(screen.getByText('Pro plan')).toBeTruthy()
    expect(screen.getByText(/\$12\.50 of \$50\.00 used this month/)).toBeTruthy()
    expect(screen.getByText('Claude Sonnet 5.5, Claude Haiku 5.5')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: /Manage plan/ }))
    expect(effects.openExternalLink).toHaveBeenCalledWith(links.billing)

    fireEvent.click(screen.getByRole('button', { name: /Manage account/ }))
    expect(effects.openExternalLink).toHaveBeenCalledWith(links.account)
  })

  it('prefers the live refresh over the stored view', async () => {
    api.getVixiAccount.mockResolvedValue(signedIn)
    api.refreshVixiAccount.mockResolvedValue({ ...signedIn, ok: true, plan: 'team' } as VixiResult<VixiAccount>)
    renderPage()

    expect(await screen.findByText('Team plan')).toBeTruthy()
  })

  it('signs out after confirming, then reads the account again', async () => {
    api.getVixiAccount.mockResolvedValueOnce(signedIn).mockResolvedValue(signedOut)
    renderPage()

    fireEvent.click(await screen.findByRole('button', { name: /^Sign out$/ }))

    await waitFor(() => expect(effects.disconnect).toHaveBeenCalledWith('vixi', 'default', { mode: 'disconnect' }))
    expect(await screen.findByRole('button', { name: /Sign in to Vixi/ })).toBeTruthy()
  })

  it('keeps the account when sign-out is cancelled', async () => {
    effects.confirm.mockResolvedValueOnce(false)
    api.getVixiAccount.mockResolvedValue(signedIn)
    renderPage()

    fireEvent.click(await screen.findByRole('button', { name: /^Sign out$/ }))

    await waitFor(() => expect(effects.confirm).toHaveBeenCalled())
    expect(effects.disconnect).not.toHaveBeenCalled()
  })

  it('names an older runtime without the account service instead of failing silently', async () => {
    const { VixiUnavailableError } = await import('./api')
    api.getVixiAccount.mockRejectedValue(new VixiUnavailableError())
    renderPage()

    expect(await screen.findByText('Vixi Account is not available here')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Try again/ })).toBeNull()
  })
})

describe('allowanceView', () => {
  it('formats money and other units, and refuses unusable numbers', () => {
    expect(allowanceView({ limit: 100, unit: 'requests', used: 25 })).toEqual({
      caption: '25 of 100 requests used',
      fraction: 0.25
    })
    expect(allowanceView({ limit: 0, used: 1 })).toBeNull()
    expect(allowanceView({ limit: 'x', used: 1 })).toBeNull()
    expect(allowanceView(null)).toBeNull()
  })
})
