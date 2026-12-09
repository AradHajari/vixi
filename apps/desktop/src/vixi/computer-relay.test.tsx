// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type * as ApiModule from './api'
import type { RelayChoice, RelayStatus, VixiResult } from './api'

type RelayResult = VixiResult<{ relay: RelayStatus }>

const api = vi.hoisted(() => ({
  getRelay: vi.fn<() => Promise<RelayResult>>(),
  startRelay: vi.fn<(choice: RelayChoice) => Promise<RelayResult>>(),
  stopRelay: vi.fn<() => Promise<RelayResult>>()
}))

vi.mock('./api', async importOriginal => ({ ...(await importOriginal<typeof ApiModule>()), ...api }))

const { Butterbar } = await import('@/app/shell/butterbar')
const { $userDevice } = await import('@/store/user-device')
const { VixiUnavailableError } = await import('./api')
const { ComputerRelayIndicator, ComputerShareCard, relayLine } = await import('./computer-relay')

const connected: RelayStatus = {
  activity: [{ at: 1, kind: 'browser', seq: 1, text: 'Opening https://example.com/' }],
  browser: true,
  computer: false,
  state: 'connected'
}

function deviceState(mode: 'always' | 'ask' | 'off') {
  return { descriptor: { device_id: 'thisdevice01', os: 'macos' }, mode } as unknown as NonNullable<
    ReturnType<typeof $userDevice.get>
  >
}

function renderApp() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })

  return render(
    <QueryClientProvider client={client}>
      <ComputerShareCard agentReady />
      <ComputerRelayIndicator />
      <Butterbar />
    </QueryClientProvider>
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  api.getRelay.mockResolvedValue({ ok: true, relay: { state: 'off' } })
})

afterEach(cleanup)

describe('sharing this computer', () => {
  it('shares the signed-in Chrome, shows who is using it, and Stop ends it', async () => {
    api.startRelay.mockResolvedValue({ ok: true, relay: connected })
    api.stopRelay.mockResolvedValue({ ok: true, relay: { state: 'stopped', stop_reason: 'stopped_by_owner' } })
    renderApp()

    fireEvent.click(await screen.findByRole('switch', { name: 'Your Chrome' }))
    fireEvent.click(screen.getByRole('switch', { name: 'Your Chrome' }))
    fireEvent.click(screen.getByRole('button', { name: /Start sharing/ }))

    // The computer itself is upstream's "Execution on this computer", never the relay's.
    await waitFor(() => expect(api.startRelay).toHaveBeenCalledWith({ browser: true, computer: false }))

    const bar = await screen.findByRole('region')
    expect(bar.textContent).toContain('Your Vixi agent can use your Chrome')
    expect(bar.textContent).toContain('Opening https://example.com/')

    const stops = screen.getAllByRole('button', { name: /Stop/ })
    fireEvent.click(stops[stops.length - 1])

    await waitFor(() => expect(api.stopRelay).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(screen.queryByRole('region')).toBeNull())
    expect(await screen.findByRole('button', { name: /Start sharing/ })).toBeTruthy()
  })

  it('cannot start with nothing picked', async () => {
    renderApp()

    fireEvent.click(await screen.findByRole('switch', { name: 'Your Chrome' }))

    expect((screen.getByRole('button', { name: /Start sharing/ }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('reports a refused start and shares nothing', async () => {
    api.startRelay.mockResolvedValue({ error: { code: 'no_chrome', message: 'No Chrome to share' }, ok: false })
    renderApp()

    fireEvent.click(await screen.findByRole('button', { name: /Start sharing/ }))

    await waitFor(() => expect(api.startRelay).toHaveBeenCalled())
    expect(screen.queryByRole('region')).toBeNull()
  })

  it("names the paired-computer setting's mode for commands, files and the screen", async () => {
    $userDevice.set(deviceState('always'))
    renderApp()

    const row = await screen.findByText(/Execution on this computer/)
    expect(row.textContent).toContain('now Always allow')
    expect(screen.queryByRole('switch', { name: 'This computer' })).toBeNull()
    $userDevice.set(null)
  })

  it('shows the indicator for a session already running when the app opens', async () => {
    api.getRelay.mockResolvedValue({ ok: true, relay: { ...connected, browser: false, computer: true } })
    renderApp()

    expect((await screen.findByRole('region')).textContent).toContain('can use this computer')
  })

  it('offers nothing on a runtime without the relay', async () => {
    api.getRelay.mockRejectedValue(new VixiUnavailableError())
    const { container } = renderApp()

    await waitFor(() => expect(api.getRelay).toHaveBeenCalled())
    await waitFor(() => expect(container.querySelector('[data-vixi-relay-card]')).toBeNull())
    expect(screen.queryByRole('switch')).toBeNull()
  })
})

describe('relayLine', () => {
  it('says what is shared and marks a dry run', () => {
    expect(relayLine({ browser: true, computer: true, computer_mode: 'dry_run', state: 'connected' })).toBe(
      'Your Vixi agent can use your Chrome and this computer (dry run)'
    )
    expect(relayLine({ browser: true, computer: false, state: 'waiting' })).toContain('Waiting for your Vixi agent')
  })
})
