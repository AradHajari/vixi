import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { DesktopConnectionsRegistry } from '@/global'
import { $connectionsRegistry } from '@/store/connection-registry-state'

const selectConnection = vi.fn(async (_id: string) => undefined)
const notify = vi.fn((_input: { kind?: string; message: string }) => 'id')

vi.mock('@/store/connections', () => ({
  refreshConnectionsRegistry: vi.fn(async () => null),
  selectConnection: (id: string) => selectConnection(id)
}))
vi.mock('@/store/notifications', () => ({ notify: (input: { kind?: string; message: string }) => notify(input) }))

const { openVixiAgentLink } = await import('./vixi-open-link')

const registry = {
  connections: [
    { id: 'local', kind: 'local', label: 'This computer', tokenSet: false, tokenPreview: null },
    {
      id: 'cloud-1',
      kind: 'cloud',
      label: 'Vixi Cloud',
      url: 'https://alice.agents.tavix.dev',
      tokenSet: false,
      tokenPreview: null
    }
  ]
} as unknown as DesktopConnectionsRegistry

describe('openVixiAgentLink', () => {
  beforeEach(() => {
    selectConnection.mockClear()
    notify.mockClear()
    $connectionsRegistry.set(registry)
  })

  it('switches to the saved connection, then shows the page', async () => {
    const navigate = vi.fn()
    await openVixiAgentLink('https://alice.agents.tavix.dev/#/settings?tab=vault', navigate)

    expect(selectConnection).toHaveBeenCalledWith('cloud-1')
    expect(navigate).toHaveBeenCalledWith('/settings?tab=vault')
    expect(notify).not.toHaveBeenCalled()
  })

  it('switches without navigating for the agent root', async () => {
    const navigate = vi.fn()
    await openVixiAgentLink('https://alice.agents.tavix.dev/', navigate)

    expect(selectConnection).toHaveBeenCalledWith('cloud-1')
    expect(navigate).not.toHaveBeenCalled()
  })

  it('refuses other hosts with an error toast and never switches or navigates', async () => {
    const navigate = vi.fn()
    await openVixiAgentLink('https://evil.example.com/#/settings', navigate)
    await openVixiAgentLink('%%%', navigate)

    expect(selectConnection).not.toHaveBeenCalled()
    expect(navigate).not.toHaveBeenCalled()
    expect(notify).toHaveBeenCalledTimes(2)
    expect(notify.mock.calls.every(([input]) => input.kind === 'error')).toBe(true)
  })

  it('reports a failed switch instead of navigating', async () => {
    selectConnection.mockRejectedValueOnce(new Error('dial failed'))
    const navigate = vi.fn()
    await openVixiAgentLink('https://alice.agents.tavix.dev/#/settings', navigate)

    expect(navigate).not.toHaveBeenCalled()
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ kind: 'error' }))
  })
})
