// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type * as ApiModule from './scoped-memory-api'
import type { ScopedMemoryState } from './scoped-memory-api'

const api = vi.hoisted(() => ({
  addScopedFact: vi.fn(async () => ({})),
  getScopedMemory: vi.fn<() => Promise<ScopedMemoryState>>(),
  resolveScopedProposal: vi.fn(async () => ({})),
  updateScopedFact: vi.fn(async () => ({}))
}))

const effects = vi.hoisted(() => ({ confirm: vi.fn(async () => true) }))

vi.mock('./scoped-memory-api', async importOriginal => ({ ...(await importOriginal<typeof ApiModule>()), ...api }))
vi.mock('@/store/confirm', () => ({ confirm: effects.confirm }))

const { ScopedMemoryPanel, ScopedMemorySlot } = await import('./scoped-memory')

const counts = { active: 2, archived: 1, expired: 0 }
const match = { paths: [], platforms: [], remotes: ['github.com/acme/rocket'], tools: [] }

const state: ScopedMemoryState = {
  facts: [
    {
      created: '2026-11-01T00:00:00+00:00',
      hits: 3,
      id: 'f_build',
      kind: 'instruction',
      last_hit: null,
      pinned: false,
      scope: 'repo:github.com/acme/rocket',
      sensitivity: 'normal',
      status: 'active',
      text: 'Build with make ship',
      until: null,
      updated: '2026-11-01T00:00:00+00:00'
    },
    {
      created: '2026-11-02T00:00:00+00:00',
      hits: 0,
      id: 'f_key',
      kind: 'fact',
      last_hit: null,
      pinned: true,
      scope: 'repo:github.com/acme/rocket',
      sensitivity: 'sensitive',
      status: 'active',
      text: 'Staging lives on the old cluster',
      until: '2027-01-31T00:00:00+00:00',
      updated: '2026-11-02T00:00:00+00:00'
    },
    {
      created: '2026-10-01T00:00:00+00:00',
      hits: 0,
      id: 'f_old',
      kind: 'fact',
      last_hit: null,
      pinned: false,
      scope: 'repo:github.com/acme/rocket',
      sensitivity: 'normal',
      status: 'archived',
      text: 'Use yarn',
      until: null,
      updated: '2026-10-01T00:00:00+00:00'
    }
  ],
  proposals: [
    {
      action: 'move',
      builtin_entry: 'Sam wants agendas a day ahead',
      created: '2026-11-03T00:00:00+00:00',
      id: 'p_1',
      origin: 'memory_tool',
      scope: 'person:sam',
      sensitivity: 'normal',
      text: 'Sam wants agendas a day ahead'
    }
  ],
  provider_active: true,
  scopes: [
    {
      aliases: ['rocket app', 'website'],
      archived: false,
      broad_names: ['website'],
      counts,
      id: 'repo:github.com/acme/rocket',
      kind: 'repo',
      last_active: '2026-11-04T00:00:00+00:00',
      match,
      name: 'rocket',
      note: { text: 'Goal: ship login. Next: e2e test.', updated: '2026-11-04T00:00:00+00:00' },
      updated: '2026-11-04T00:00:00+00:00'
    }
  ],
  settings: {
    auto_move_builtin: false,
    embeddings: false,
    extract_on_session_end: true,
    inject_budget_tokens: 700,
    max_facts_per_scope: 40,
    review_writes: false
  }
}

function renderPanel() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })

  return render(
    <QueryClientProvider client={client}>
      <ScopedMemoryPanel />
    </QueryClientProvider>
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  api.getScopedMemory.mockResolvedValue(state)
})

afterEach(cleanup)

describe('ScopedMemoryPanel', () => {
  it('lists scopes with counts and the left-off note, and approves a queued fact', async () => {
    renderPanel()

    expect(await screen.findByText('rocket')).toBeTruthy()
    expect(screen.getByText(/2 facts · 1 archived · Left off: Goal: ship login/)).toBeTruthy()
    expect(screen.getByText('Sam wants agendas a day ahead')).toBeTruthy()
    // "website" is too common to load the scope alone: the row says so.
    expect(screen.getByText('Common name')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: /Approve/ }))

    await waitFor(() => expect(api.resolveScopedProposal).toHaveBeenCalledWith(undefined, 'p_1', true))
    await waitFor(() => expect(api.getScopedMemory).toHaveBeenCalledTimes(2))
  })

  it('opens a scope: facts with their state, pin, archive view and add', async () => {
    renderPanel()

    fireEvent.click(await screen.findByRole('button', { name: 'Open' }))

    expect(screen.getByText('Build with make ship')).toBeTruthy()
    expect(screen.getByText('Private')).toBeTruthy()
    expect(screen.getByText('Used 3 times')).toBeTruthy()
    expect(screen.queryByText('Use yarn')).toBeNull()

    fireEvent.click(screen.getAllByRole('button', { name: 'Pin' })[0])
    await waitFor(() => expect(api.updateScopedFact).toHaveBeenCalledWith(undefined, 'f_build', { pinned: true }))

    fireEvent.change(screen.getByRole('textbox', { name: /Add a fact/ }), { target: { value: 'Deploys on Fridays' } })
    fireEvent.click(screen.getByRole('button', { name: /^Add$/ }))
    await waitFor(() =>
      expect(api.addScopedFact).toHaveBeenCalledWith(undefined, {
        scope: 'repo:github.com/acme/rocket',
        text: 'Deploys on Fridays'
      })
    )

    fireEvent.click(screen.getByRole('button', { name: 'Archived and expired' }))
    expect(screen.getByText('Use yarn')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Restore' }))
    await waitFor(() =>
      expect(api.updateScopedFact).toHaveBeenCalledWith(undefined, 'f_old', { status: 'active', until: null })
    )
  })

  it('says when scoped memory is stored but not the active provider', async () => {
    api.getScopedMemory.mockResolvedValue({ ...state, provider_active: false })
    renderPanel()

    expect(await screen.findByText('Scoped memory is not the active memory provider')).toBeTruthy()
  })

  it('names an agent without scoped memory instead of failing silently', async () => {
    const { ScopedMemoryUnavailableError } = await import('./scoped-memory-api')
    api.getScopedMemory.mockRejectedValue(new ScopedMemoryUnavailableError())
    renderPanel()

    expect(await screen.findByText('This agent runs a version without scoped memory.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Try again/ })).toBeNull()
  })
})

describe('scoped memory strings', () => {
  it('every locale carries every key, and a locale switch changes the words', async () => {
    const { SCOPED_MEMORY_LOCALES } = await import('./scoped-memory-i18n')
    const { translatePlugin } = await import('@/i18n')
    const keys = (tree: object, prefix = ''): string[] =>
      Object.entries(tree).flatMap(([key, value]) =>
        typeof value === 'object' && value ? keys(value, `${prefix}${key}.`) : [`${prefix}${key}`]
      )
    const english = keys(SCOPED_MEMORY_LOCALES.en ?? {}).sort()

    for (const [locale, bundle] of Object.entries(SCOPED_MEMORY_LOCALES)) {
      expect([locale, keys(bundle ?? {}).sort()]).toEqual([locale, english])
    }

    expect(translatePlugin('vixi_scoped', 'en', 'counts', [3, 1], 'classic')).toBe('3 facts · 1 archived')
    expect(translatePlugin('vixi_scoped', 'ru', 'counts', [3, 0], 'classic')).toBe('3 факта')
    expect(translatePlugin('vixi_scoped', 'ja', 'kinds.repo', [], 'classic')).toBe('リポジトリ')
  })
})

describe('ScopedMemorySlot', () => {
  it('renders only on the persistent-memory page with vixi_scoped selected', () => {
    const client = new QueryClient()

    const { container } = render(
      <QueryClientProvider client={client}>
        <ScopedMemorySlot provider="honcho" sectionId="memory" />
        <ScopedMemorySlot provider="vixi_scoped" sectionId="model" />
        <ScopedMemorySlot provider="vixi_scoped" sectionId="memory" subpage="context" />
      </QueryClientProvider>
    )

    expect(container.innerHTML).toBe('')
    expect(api.getScopedMemory).not.toHaveBeenCalled()
  })
})
