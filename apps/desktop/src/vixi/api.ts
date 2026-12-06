// The desktop side of `/api/vixi/*` (vixi/plugins/model_providers/vixi/routes.py): the Vixi account
// behind the `vixi` provider and the user's Vixi Cloud agent. The OIDC grant never leaves the backend;
// these calls only carry display data.
//
// Expected failures arrive as `{ ok: false, error }` with HTTP 200, so the transport's 401/403
// ("this window lost the gateway") and 502-504 ("the backend is down") readings stay true. A backend
// without the Vixi plugin answers 404, read as `unavailable`.
import { capabilityScoped, hermesApi, type ProfileScope } from '@/api/client'

export interface VixiError {
  code: string
  message: string
  retry_after?: null | number
}

export interface VixiModel {
  id: string
  label: string
  tier: '' | 'default' | 'fast' | 'premium' | 'pro'
}

export type VixiAllowance = Record<string, boolean | null | number | string>

export interface VixiLinks {
  account: string
  billing: string
  cloud: string
  sign_up: string
}

interface VixiAccountBase {
  account_url: string
  links: VixiLinks
  provider: string
}

export interface VixiSignedOut extends VixiAccountBase {
  signed_in: false
}

export interface VixiSignedIn extends VixiAccountBase {
  allowance?: null | VixiAllowance
  base_url?: null | string
  key_preview?: null | string
  models: VixiModel[]
  plan?: null | string
  signed_in: true
  updated_at?: null | string
  user: { email?: null | string; id?: null | string; name?: null | string }
}

export type VixiAccount = VixiSignedIn | VixiSignedOut

export type VixiAgentStatus = 'none' | 'provisioning' | 'running' | 'sleeping'

export interface VixiAgent {
  plan?: null | string
  /** Seconds before a wake is worth asking about again (only while it starts). */
  retry_after?: null | number
  status: VixiAgentStatus
  url: null | string
}

export type VixiResult<T> = ({ ok: true } & T) | { error: VixiError; ok: false }

/** Thrown when the connected backend has no Vixi routes (an upstream or older runtime). */
export class VixiUnavailableError extends Error {
  constructor() {
    super('This Vixi runtime has no account service.')
    this.name = 'VixiUnavailableError'
  }
}

function isNotFound(error: unknown): boolean {
  const status = Number((error as { statusCode?: unknown } | null)?.statusCode)

  return status === 404 || (Number.isNaN(status) && /^404\b/.test(String((error as Error | null)?.message ?? '')))
}

async function call<T>(
  path: string,
  scope: ProfileScope,
  method: 'DELETE' | 'GET' | 'POST' = 'GET',
  body: object = {},
  timeoutMs?: number
): Promise<VixiResult<T>> {
  try {
    return await hermesApi<VixiResult<T>>({
      ...capabilityScoped(scope),
      path: `/api/vixi${path}`,
      method,
      ...(method === 'POST' ? { body } : {}),
      ...(timeoutMs ? { timeoutMs } : {})
    })
  } catch (error) {
    if (isNotFound(error)) {
      throw new VixiUnavailableError()
    }

    throw error
  }
}

/** The signed-in account from the backend's store (no network on the backend side). */
export async function getVixiAccount(scope?: ProfileScope): Promise<VixiAccount> {
  const result = await call<VixiAccount>('/account', scope)

  if (!result.ok) {
    throw new VixiServiceError(result.error)
  }

  return stripOk(result)
}

/** Re-read plan, allowance and models from Vixi. */
export function refreshVixiAccount(scope?: ProfileScope): Promise<VixiResult<VixiAccount>> {
  return call<VixiAccount>('/account/refresh', scope, 'POST')
}

/** The user's cloud agent (`GET app.tavix.dev/api/me/agent` through the backend). */
export function getVixiAgent(scope?: ProfileScope): Promise<VixiResult<{ agent: VixiAgent }>> {
  return call<{ agent: VixiAgent }>('/agent', scope)
}

/** Wake a sleeping agent; `status: provisioning` with `retry_after` while it starts. */
export function wakeVixiAgent(scope?: ProfileScope): Promise<VixiResult<{ agent: VixiAgent }>> {
  return call<{ agent: VixiAgent }>('/agent/wake', scope, 'POST')
}

// ---- Sharing this computer with the cloud agent (vixi/relay, vixi/docs/computer-relay.md) ----------
// Always THIS machine's backend: the relay runs where the Chrome and the screen are, whichever
// connection the window is using (a cloud agent's own backend refuses with `not_here`).
const THIS_COMPUTER = { connectionId: 'local' } as const

export type RelayState =
  | 'connected'
  | 'connecting'
  | 'error'
  | 'off'
  | 'reconnecting'
  | 'starting'
  | 'stopped'
  | 'waiting'

export interface RelayActivity {
  at: number
  count?: number
  kind: 'browser' | 'computer'
  seq: number
  text: string
}

export interface RelayStatus {
  activity?: RelayActivity[]
  agent_url?: null | string
  browser?: boolean
  computer?: boolean
  computer_mode?: 'dry_run' | 'live' | null
  connected_at?: null | number
  error?: null | string
  error_code?: null | string
  state: RelayState
  stop_reason?: null | string
}

export interface RelayChoice {
  browser: boolean
  computer: boolean
  dry_run?: boolean
}

/** States in which the agent may be using (or about to use) this computer: the indicator shows. */
export const RELAY_ACTIVE: ReadonlySet<RelayState> = new Set([
  'connected',
  'connecting',
  'reconnecting',
  'starting',
  'waiting'
])

/** Sharing status. Reading it is the indicator's heartbeat: unread for two minutes, sharing stops. */
export function getRelay(): Promise<VixiResult<{ relay: RelayStatus }>> {
  return call<{ relay: RelayStatus }>('/relay', THIS_COMPUTER)
}

/** Start sharing what the owner chose, for this session only. */
export function startRelay(choice: RelayChoice): Promise<VixiResult<{ relay: RelayStatus }>> {
  return call<{ relay: RelayStatus }>('/relay/start', THIS_COMPUTER, 'POST', { ...choice })
}

/** The kill switch. */
export function stopRelay(): Promise<VixiResult<{ relay: RelayStatus }>> {
  return call<{ relay: RelayStatus }>('/relay/stop', THIS_COMPUTER, 'POST')
}

/** A public share link (`https://app.tavix.dev/s/<token>`, vixi/CONTRACT.md "Share links"). */
export interface VixiShare {
  createdAt: string
  expiresAt: null | string
  id: string
  kind: 'chat' | 'file'
  lastOpenedAt: null | string
  mime: string
  opens: number
  revokedAt: null | string
  sessionId: null | string
  size: number
  source: string
  state: 'active' | 'expired' | 'revoked'
  title: string
  url: string
}

/** An upload carries up to 25 MB to Vixi through the backend: give it longer than a read. */
const SHARE_UPLOAD_TIMEOUT_MS = 120_000

/** Days until a link stops working; null keeps it until it is revoked. */
export type VixiShareExpiry = 1 | 7 | 30 | null

/** The account's links (`sessionId`: one chat's), and the account page that lists them all. */
export function listVixiShares(
  scope: ProfileScope,
  sessionId?: string
): Promise<VixiResult<{ manage_url: string; shares: VixiShare[] }>> {
  const query = sessionId ? `?session_id=${encodeURIComponent(sessionId)}` : ''

  return call<{ manage_url: string; shares: VixiShare[] }>(`/shares${query}`, scope)
}

/** Snapshot a chat as it is now (the backend reads and redacts it) and publish it as a link. */
export function shareVixiChat(
  scope: ProfileScope,
  params: { expiresInDays: VixiShareExpiry; sessionId: string; title?: string }
): Promise<VixiResult<{ share: VixiShare }>> {
  return call<{ share: VixiShare }>(
    '/shares/chat',
    scope,
    'POST',
    {
      expires_in_days: params.expiresInDays,
      session_id: params.sessionId,
      ...(params.title ? { title: params.title } : {})
    },
    SHARE_UPLOAD_TIMEOUT_MS
  )
}

/** Publish one file, read beforehand through the owning gateway's file routes, as a link. */
export function shareVixiFile(
  scope: ProfileScope,
  params: { dataUrl: string; expiresInDays: VixiShareExpiry; name: string; sessionId?: string }
): Promise<VixiResult<{ share: VixiShare }>> {
  return call<{ share: VixiShare }>(
    '/shares/file',
    scope,
    'POST',
    {
      data_url: params.dataUrl,
      expires_in_days: params.expiresInDays,
      name: params.name,
      ...(params.sessionId ? { session_id: params.sessionId } : {})
    },
    SHARE_UPLOAD_TIMEOUT_MS
  )
}

/** Stop sharing: the link stops working at once. */
export function revokeVixiShare(scope: ProfileScope, id: string): Promise<VixiResult<{ revoked: string }>> {
  return call<{ revoked: string }>(`/shares/${encodeURIComponent(id)}`, scope, 'DELETE')
}

/** A Vixi refusal carried as an exception (query functions throw; callers read `code`). */
export class VixiServiceError extends Error {
  readonly code: string
  readonly retryAfter: null | number

  constructor(error: VixiError) {
    super(error.message)
    this.name = 'VixiServiceError'
    this.code = error.code
    this.retryAfter = error.retry_after ?? null
  }
}

function stripOk<T extends object>(result: { ok: true } & T): T {
  const { ok: _ok, ...rest } = result

  return rest as unknown as T
}

/** Phone approvals on this computer (`/api/vixi/phone-approvals`, vixi/CONTRACT.md "Phone approvals"). */
export interface VixiPhoneApprovals {
  /** How the last change was applied: `now` (plugins reloaded in place) or on the next chat. */
  applied?: 'next_chat' | 'now'
  available: boolean
  /** `unset` until the person chooses; a signed-in account then defaults to on. */
  choice: 'off' | 'on' | 'unset'
  enabled: boolean
  installed: boolean
}

/** Whether this computer's approval prompts and questions also go to the owner's phone. */
export function getVixiPhoneApprovals(scope?: ProfileScope): Promise<VixiResult<{ phone_approvals: VixiPhoneApprovals }>> {
  return call<{ phone_approvals: VixiPhoneApprovals }>('/phone-approvals', scope)
}

export function setVixiPhoneApprovals(
  scope: ProfileScope | undefined,
  enabled: boolean
): Promise<VixiResult<{ phone_approvals: VixiPhoneApprovals }>> {
  return call<{ phone_approvals: VixiPhoneApprovals }>('/phone-approvals', scope, 'POST', { enabled })
}
