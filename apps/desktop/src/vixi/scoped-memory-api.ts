// The desktop side of `/api/plugins/vixi_scoped/*` (vixi/plugins/memory/vixi_scoped/dashboard/plugin_api.py):
// Vixi scoped memory's scopes, facts, left-off notes and approval queue. A refused write arrives as
// `{ ok: false, error }` with HTTP 200 and is thrown here as a ScopedMemoryError; a backend without the
// plugin answers 404, read as `ScopedMemoryUnavailableError`.
import { capabilityScoped, hermesApi, type ProfileScope } from '@/api/client'

export type ScopeKind = 'app' | 'person' | 'project' | 'repo' | 'topic'
export type FactStatus = 'active' | 'archived' | 'expired'

export interface ScopedNote {
  session?: string
  text: string
  updated: string
}

export interface ScopedScope {
  aliases: string[]
  archived: boolean
  /** Name and aliases too common to load the scope alone (absent from older backends). */
  broad_names?: string[]
  counts: Record<FactStatus, number>
  id: string
  kind: ScopeKind
  last_active: null | string
  match: { paths: string[]; platforms: string[]; remotes: string[]; tools: string[] }
  name: string
  note: null | ScopedNote
  updated: string
}

export interface ScopedFact {
  created: string
  hits: number
  id: string
  kind: string
  last_hit: null | string
  origin?: string
  pinned: boolean
  scope: string
  sensitivity: 'normal' | 'sensitive'
  status: FactStatus
  text: string
  until: null | string
  updated: string
}

export interface ScopedProposal {
  action: 'add' | 'move'
  builtin_entry?: null | string
  created: string
  id: string
  origin: string
  scope: string
  sensitivity: 'normal' | 'sensitive'
  text: string
}

export interface ScopedSettings {
  auto_move_builtin: boolean
  embeddings: boolean
  extract_on_session_end: boolean
  inject_budget_tokens: number
  max_facts_per_scope: number
  review_writes: boolean
}

export interface ScopedMemoryState {
  facts: ScopedFact[]
  proposals: ScopedProposal[]
  provider_active: boolean
  scopes: ScopedScope[]
  settings: ScopedSettings
}

export class ScopedMemoryUnavailableError extends Error {
  constructor() {
    super('This agent has no scoped memory service.')
    this.name = 'ScopedMemoryUnavailableError'
  }
}

export class ScopedMemoryError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ScopedMemoryError'
  }
}

type Result<T> = ({ ok: true } & T) | { error: string; ok: false }

function isNotFound(error: unknown): boolean {
  const status = Number((error as { statusCode?: unknown } | null)?.statusCode)

  return status === 404 || (Number.isNaN(status) && /^404\b/.test(String((error as Error | null)?.message ?? '')))
}

async function call<T>(path: string, scope: ProfileScope, body?: Record<string, unknown>): Promise<T> {
  let result: Result<T>

  try {
    result = await hermesApi<Result<T>>({
      ...capabilityScoped(scope),
      path: `/api/plugins/vixi_scoped${path}`,
      method: body ? 'POST' : 'GET',
      ...(body ? { body } : {})
    })
  } catch (error) {
    if (isNotFound(error)) {
      throw new ScopedMemoryUnavailableError()
    }

    throw error
  }

  if (!result.ok) {
    throw new ScopedMemoryError(result.error)
  }

  const { ok: _ok, ...rest } = result

  return rest as unknown as T
}

export const getScopedMemory = (scope?: ProfileScope) => call<ScopedMemoryState>('/state', scope)

export const addScopedFact = (
  scope: ProfileScope,
  fact: { pinned?: boolean; scope: string; sensitive?: boolean; text: string; until?: null | string }
) => call<{ fact: ScopedFact }>('/facts/add', scope, fact)

export const updateScopedFact = (
  scope: ProfileScope,
  id: string,
  changes: Partial<Pick<ScopedFact, 'pinned' | 'scope' | 'sensitivity' | 'status' | 'text' | 'until'>>
) => call<{ fact: ScopedFact }>('/facts/update', scope, { id, ...changes })

export const deleteScopedFact = (scope: ProfileScope, id: string) => call<object>('/facts/delete', scope, { id })

export const updateScope = (
  scope: ProfileScope,
  id: string,
  changes: { aliases?: string[]; archived?: boolean; name?: string }
) => call<{ scope: ScopedScope }>('/scopes/update', scope, { id, ...changes })

export const setScopedNote = (scope: ProfileScope, scopeId: string, text: string) =>
  call<object>('/notes/set', scope, { scope: scopeId, text })

export const clearScopedNote = (scope: ProfileScope, scopeId: string) =>
  call<object>('/notes/clear', scope, { scope: scopeId })

export const resolveScopedProposal = (scope: ProfileScope, id: string, approve: boolean) =>
  call<object>('/proposals/resolve', scope, { approve, id })

export const exportScopedMemory = (scope?: ProfileScope) => call<{ export: unknown }>('/export', scope)

export const saveScopedSettings = (scope: ProfileScope, settings: Partial<ScopedSettings>) =>
  call<{ settings: ScopedSettings }>('/settings', scope, settings)
