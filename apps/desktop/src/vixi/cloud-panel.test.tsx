// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { DesktopConnectionsRegistry, DesktopRegistryConnection } from '@/global'
import type * as ExternalLinkModule from '@/lib/external-link'
import type * as ConnectionsModule from '@/store/connections'
import type * as OnboardingModule from '@/store/onboarding'

import type * as ApiModule from './api'
import type { VixiAccount, VixiAgent, VixiResult } from './api'

const api = vi.hoisted(() => ({
  getRelay: vi.fn(async () => ({ ok: true as const, relay: { state: 'off' as const } })),
  getVixiAccount: vi.fn<() => Promise<VixiAccount>>(),
  getVixiAgent: vi.fn<() => Promise<VixiResult<{ agent: VixiAgent }>>>(),
  refreshVixiAccount: vi.fn(async () => ({ error: { code: 'offline', message: 'offline' }, ok: false as const })),
  wakeVixiAgent: vi.fn<() => Promise<VixiResult<{ agent: VixiAgent }>>>()
}))

const effects = vi.hoisted(() => ({
  openExternalLink: vi.fn(),
  refreshConnectionsRegistry: vi.fn(async () => null),
  selectConnection: vi.fn(async () => undefined),
  startManualProviderOAuth: vi.fn()
}))

vi.mock('./api', async importOriginal => ({ ...(await importOriginal<typeof ApiModule>()), ...api }))
vi.mock('@/lib/external-link', async importOriginal => ({
  ...(await importOriginal<typeof ExternalLinkModule>()),
  openExternalLink: effects.openExternalLink
}))
vi.mock('@/store/connections', async importOriginal => ({
  ...(await importOriginal<typeof ConnectionsModule>()),
  refreshConnectionsRegistry: effects.refreshConnectionsRegistry,
  selectConnection: effects.selectConnection
}))
vi.mock('@/store/onboarding', async importOriginal => ({
  ...(await importOriginal<typeof OnboardingModule>()),
  startManualProviderOAuth: effects.startManualProviderOAuth
}))

vi.mock('./paired-computers', () => ({
  PairedComputers: ({ connectionId }: { connectionId: string }) => <div data-paired-for={connectionId} />
}))

const { planConnection, VixiCloudPanel } = await import('./cloud-panel')
const { $connectionsRegistry } = await import('@/store/connections')

const links = {
  account: 'https://app.tavix.dev/account',
  billing: 'https://app.tavix.dev/billing',
  cloud: 'https://app.tavix.dev/agent',
  sign_up: 'https://app.tavix.dev/sign-up'
}

const signedIn = {
  account_url: 'https://app.tavix.dev',
  links,
  models: [],
  provider: 'vixi',
  signed_in: true,
  user: { email: 'ada@example.com' }
} as VixiAccount

const URL_ = 'https://ada.agents.tavix.dev'

const row = (over: Partial<DesktopRegistryConnection>): DesktopRegistryConnection => ({
  id: 'c1',
  kind: 'remote',
  label: 'Homelab',
  tokenPreview: null,
  tokenSet: false,
  ...over
})

const registry = (connections: DesktopRegistryConnection[]) =>
  ({ connections }) as unknown as DesktopConnectionsRegistry

const bridge = {
  list: vi.fn(async () => registry([])),
  login: vi.fn(async () => ({ baseUrl: URL_, connected: true, ok: true })),
  save: vi.fn(async (input: { label: string; url?: string }) => ({
    connection: row({ authMode: 'oauth', id: 'vixi-1', label: input.label, url: input.url }),
    ok: true,
    registry: registry([])
  }))
}

function renderPanel() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })

  return render(
    <QueryClientProvider client={client}>
      <VixiCloudPanel />
    </QueryClientProvider>
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  api.getVixiAccount.mockResolvedValue(signedIn)
  window.hermesDesktop = {
    ...window.hermesDesktop,
    connections: { list: bridge.list, save: bridge.save },
    oauthLoginConnectionConfig: bridge.login
  } as unknown as typeof window.hermesDesktop
})

afterEach(() => {
  cleanup()
  $connectionsRegistry.set(null)
})

describe('VixiCloudPanel', () => {
  it("lists the running agent's paired computers through its saved connection, and never for a sleeping one", async () => {
    $connectionsRegistry.set(registry([row({ id: 'vixi-1', label: 'Vixi Cloud', url: `${URL_}/` })]))
    api.getVixiAgent.mockResolvedValue({ agent: { status: 'running', url: URL_ }, ok: true })
    const { container, unmount } = renderPanel()

    await waitFor(() => expect(container.querySelector('[data-paired-for="vixi-1"]')).not.toBeNull())
    unmount()

    api.getVixiAgent.mockResolvedValue({ agent: { status: 'sleeping', url: URL_ }, ok: true })
    const sleeping = renderPanel()
    await screen.findByRole('button', { name: /Wake agent/ })
    expect(sleeping.container.querySelector('[data-paired-for]')).toBeNull()
  })

  it('connects a running agent as a remote oauth connection, signs in, then switches to it', async () => {
    api.getVixiAgent.mockResolvedValue({ agent: { status: 'running', url: URL_ }, ok: true })
    renderPanel()

    fireEvent.click(await screen.findByRole('button', { name: /Connect my Vixi agent/ }))

    await waitFor(() => expect(effects.selectConnection).toHaveBeenCalledWith('vixi-1', { preserveRoute: true }))
    expect(bridge.save).toHaveBeenCalledWith({ authMode: 'oauth', kind: 'remote', label: 'Vixi Cloud', url: URL_ })
    expect(bridge.login).toHaveBeenCalledWith(URL_, {
      authMode: 'oauth',
      connectionId: 'vixi-1',
      kind: 'remote',
      label: 'Vixi Cloud'
    })
    expect(bridge.save.mock.invocationCallOrder[0]).toBeLessThan(bridge.login.mock.invocationCallOrder[0])
  })

  it('does not switch when the agent sign-in did not finish', async () => {
    api.getVixiAgent.mockResolvedValue({ agent: { status: 'running', url: URL_ }, ok: true })
    bridge.login.mockResolvedValueOnce({ baseUrl: URL_, connected: false, ok: false })
    renderPanel()

    fireEvent.click(await screen.findByRole('button', { name: /Connect my Vixi agent/ }))

    await waitFor(() => expect(bridge.login).toHaveBeenCalled())
    expect(effects.selectConnection).not.toHaveBeenCalled()
  })

  it('wakes a sleeping agent, then reads it again', async () => {
    api.getVixiAgent
      .mockResolvedValueOnce({ agent: { status: 'sleeping', url: URL_ }, ok: true })
      .mockResolvedValue({ agent: { status: 'running', url: URL_ }, ok: true })
    api.wakeVixiAgent.mockResolvedValue({ agent: { retry_after: 5, status: 'provisioning', url: URL_ }, ok: true })
    renderPanel()

    fireEvent.click(await screen.findByRole('button', { name: /Wake agent/ }))

    expect(await screen.findByRole('button', { name: /Connect my Vixi agent/ })).toBeTruthy()
    expect(api.wakeVixiAgent).toHaveBeenCalledTimes(1)
  })

  it('offers to share this computer only once there is an agent', async () => {
    api.getVixiAgent.mockResolvedValue({ agent: { status: 'running', url: URL_ }, ok: true })
    renderPanel()

    expect(await screen.findByRole('button', { name: /Start sharing/ })).toBeTruthy()
    cleanup()

    api.getVixiAgent.mockResolvedValue({ agent: { status: 'none', url: null }, ok: true })
    renderPanel()

    await screen.findByRole('button', { name: /Start a cloud agent/ })
    expect(screen.queryByRole('button', { name: /Start sharing/ })).toBeNull()
  })

  it('says an agent is being set up while it provisions', async () => {
    api.getVixiAgent.mockResolvedValue({ agent: { retry_after: 30, status: 'provisioning', url: null }, ok: true })
    renderPanel()

    expect(await screen.findByText(/being set up/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Connect my Vixi agent/ })).toBeNull()
  })

  it('sends an account without an agent to the Vixi app to start one', async () => {
    api.getVixiAgent.mockResolvedValue({ agent: { status: 'none', url: null }, ok: true })
    renderPanel()

    fireEvent.click(await screen.findByRole('button', { name: /Start a cloud agent/ }))

    expect(effects.openExternalLink).toHaveBeenCalledWith(links.cloud)
  })

  it('asks a signed-out user to sign in to Vixi first', async () => {
    api.getVixiAccount.mockResolvedValue({
      account_url: 'https://app.tavix.dev',
      links,
      provider: 'vixi',
      signed_in: false
    })
    renderPanel()

    fireEvent.click(await screen.findByRole('button', { name: /Sign in to Vixi/ }))

    expect(effects.startManualProviderOAuth).toHaveBeenCalledWith('vixi', 'default')
    expect(api.getVixiAgent).not.toHaveBeenCalled()
  })
})

describe('planConnection', () => {
  it('reuses the row already pointing at the agent', () => {
    const existing = row({ id: 'old', label: 'My cloud', url: `${URL_}/` })

    expect(planConnection(registry([existing]), URL_)).toEqual({ existing, label: 'My cloud' })
  })

  it('picks a label no other connection uses', () => {
    const rows = [row({ label: 'Vixi Cloud', url: 'https://x.example' }), row({ id: 'c2', label: 'Vixi Cloud 2' })]

    expect(planConnection(registry(rows), URL_)).toEqual({ existing: undefined, label: 'Vixi Cloud 3' })
  })
})
