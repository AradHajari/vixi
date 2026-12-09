// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type * as ClientModule from '@/api/client'

const client = vi.hoisted(() => ({ hermesApi: vi.fn() }))

vi.mock('@/api/client', async importOriginal => ({ ...(await importOriginal<typeof ClientModule>()), ...client }))

const { PairedComputers, seenAgo } = await import('./paired-computers')

function renderList() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })

  return render(
    <QueryClientProvider client={queryClient}>
      <PairedComputers connectionId="conn-vixi-cloud" />
    </QueryClientProvider>
  )
}

beforeEach(() => vi.clearAllMocks())
afterEach(cleanup)

describe('computers paired with the Vixi Cloud agent', () => {
  it('reads the list through the saved cloud connection and shows online and offline computers', async () => {
    client.hermesApi.mockResolvedValue({
      machines: [
        {
          device_id: 'mac00001',
          execution: 'ask',
          last_seen: new Date().toISOString(),
          name: 'owners-laptop',
          online: true,
          os_version: 'macOS 15.2'
        },
        {
          device_id: 'win00001',
          execution: 'always',
          last_seen: new Date(Date.now() - 3 * 3600_000).toISOString(),
          name: 'gaming-pc',
          online: false,
          os_version: 'Windows 11'
        }
      ]
    })
    const { container } = renderList()

    expect(await screen.findByText('owners-laptop')).toBeTruthy()
    expect(client.hermesApi).toHaveBeenCalledWith({
      connectionId: 'conn-vixi-cloud',
      path: '/api/plugins/vixi-cloud/machines'
    })
    expect(screen.getByText('Online')).toBeTruthy()
    expect(screen.getByText('Offline')).toBeTruthy()
    expect(screen.getByText('macOS 15.2 · Asks every time')).toBeTruthy()
    expect(screen.getByText('Last seen 3 h ago')).toBeTruthy()
    expect(container.querySelectorAll('[data-vixi-paired-computer="online"]')).toHaveLength(1)
  })

  it('says how to pair when there is none', async () => {
    client.hermesApi.mockResolvedValue({ machines: [] })
    renderList()

    expect(await screen.findByText(/Turn on "Execution on this computer"/)).toBeTruthy()
  })

  it('shows nothing when the agent has no list (an older image, or signed out of it)', async () => {
    client.hermesApi.mockRejectedValue(new Error('404 Not Found'))
    const { container } = renderList()

    await waitFor(() => expect(client.hermesApi).toHaveBeenCalled())
    await waitFor(() => expect(container.querySelector('[data-vixi-paired-computers]')).toBeNull())
  })
})

describe('seenAgo', () => {
  it('reads like a person would say it', () => {
    const now = Date.parse('2026-12-09T12:00:00Z')

    expect(seenAgo('2026-12-09T11:59:40Z', now)).toBe('Last seen just now')
    expect(seenAgo('2026-12-09T11:55:00Z', now)).toBe('Last seen 5 min ago')
    expect(seenAgo('2026-12-06T12:00:00Z', now)).toBe('Last seen 3 days ago')
    expect(seenAgo(null, now)).toBe('Not seen yet')
  })
})
