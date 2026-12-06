/**
 * The bootstrap's state machine: from launch to "the agent's web app is loaded".
 *
 *   launching ─► locked ─► (unlock) ─► checking
 *   launching ─► signedOut ─► signingIn ─► checking
 *   checking ─► ready | waking | provisioning | noAgent | offline | failed | signedOut
 *   waking / provisioning ─(poll)─► checking
 *
 * `transition` is pure; `effectFor` says what the runner must do in each state. The runner
 * (app.ts) performs the effect and feeds the result back as an event.
 */

export type AgentStatus = 'running' | 'sleeping' | 'provisioning' | 'none'

export interface AgentInfo {
  url: string | null
  status: AgentStatus
  plan: string | null
}

export type State =
  | { name: 'launching' }
  | { name: 'locked' }
  | { name: 'signedOut'; reason?: 'expired' | 'signedOut' | 'failed'; message?: string }
  | { name: 'signingIn' }
  | { name: 'checking'; attempt: number }
  | { name: 'waking'; attempt: number; requested: boolean; retryAfterMs: number | null }
  | { name: 'provisioning'; attempt: number; retryAfterMs: number | null }
  | { name: 'noAgent'; plan: string | null }
  | { name: 'ready'; url: string }
  | { name: 'offline'; resume: 'checking' }
  | { name: 'failed'; message: string; attempt: number }

export type Event =
  | { type: 'LAUNCHED'; signedIn: boolean; lockEnabled: boolean }
  | { type: 'UNLOCKED' }
  | { type: 'SIGN_IN' }
  | { type: 'SIGNED_IN' }
  | { type: 'SIGN_IN_FAILED'; message: string }
  | { type: 'SIGN_IN_CANCELLED' }
  | { type: 'AGENT'; agent: AgentInfo }
  | { type: 'WAKE_PENDING'; retryAfterMs: number | null }
  | { type: 'POLL' }
  | { type: 'UNAUTHORIZED' }
  | { type: 'NETWORK_DOWN' }
  | { type: 'NETWORK_UP' }
  | { type: 'FAILED'; message: string }
  | { type: 'RETRY' }
  | { type: 'SIGN_OUT' }

export type Effect =
  | { type: 'none' }
  | { type: 'unlock' }
  | { type: 'signIn' }
  | { type: 'fetchAgent' }
  | { type: 'wake' }
  | { type: 'wait'; ms: number }
  | { type: 'load'; url: string }

export const INITIAL: State = { name: 'launching' }

/** Polling backoff: honour Retry-After when given, else 2s, 3s, 5s… capped at 15s. */
export function pollDelay(attempt: number, retryAfterMs: number | null): number {
  if (retryAfterMs != null && Number.isFinite(retryAfterMs) && retryAfterMs >= 0) {
    return Math.min(Math.max(retryAfterMs, 1000), 60_000)
  }
  const steps = [2000, 3000, 5000, 8000, 13_000]
  return steps[Math.min(attempt, steps.length - 1)] ?? 15_000
}

/** Retry delay for unexpected failures: 2s, 4s, 8s… capped at 30s. */
export function failureDelay(attempt: number): number {
  return Math.min(2000 * 2 ** Math.max(0, attempt), 30_000)
}

function onAgent(state: State, agent: AgentInfo): State {
  const attempt = 'attempt' in state ? state.attempt : 0
  switch (agent.status) {
    case 'running':
      return agent.url ? { name: 'ready', url: agent.url } : { name: 'provisioning', attempt, retryAfterMs: null }
    case 'sleeping':
      // Ask the cloud to wake it; the wake call itself is the poll (it is idempotent).
      return { name: 'waking', attempt, requested: false, retryAfterMs: null }
    case 'provisioning':
      return { name: 'provisioning', attempt, retryAfterMs: null }
    case 'none':
      return { name: 'noAgent', plan: agent.plan }
  }
}

export function transition(state: State, event: Event): State {
  // Global events first.
  switch (event.type) {
    case 'SIGN_OUT':
      return { name: 'signedOut', reason: 'signedOut' }
    case 'UNAUTHORIZED':
      return { name: 'signedOut', reason: 'expired' }
    case 'NETWORK_DOWN':
      // A loaded agent page handles its own connectivity; the bootstrap only pauses its work.
      if (state.name === 'ready' || state.name === 'signedOut' || state.name === 'locked') return state
      return { name: 'offline', resume: 'checking' }
  }

  switch (state.name) {
    case 'launching':
      if (event.type !== 'LAUNCHED') return state
      if (!event.signedIn) return { name: 'signedOut' }
      return event.lockEnabled ? { name: 'locked' } : { name: 'checking', attempt: 0 }

    case 'locked':
      return event.type === 'UNLOCKED' ? { name: 'checking', attempt: 0 } : state

    case 'signedOut':
      return event.type === 'SIGN_IN' ? { name: 'signingIn' } : state

    case 'signingIn':
      if (event.type === 'SIGNED_IN') return { name: 'checking', attempt: 0 }
      if (event.type === 'SIGN_IN_CANCELLED') return { name: 'signedOut' }
      if (event.type === 'SIGN_IN_FAILED') return { name: 'signedOut', reason: 'failed', message: event.message }
      return state

    case 'checking':
      if (event.type === 'AGENT') return onAgent(state, event.agent)
      if (event.type === 'FAILED') return { name: 'failed', message: event.message, attempt: state.attempt }
      return state

    case 'waking':
      if (event.type === 'AGENT') return onAgent(state, event.agent)
      if (event.type === 'WAKE_PENDING') return { ...state, requested: true, retryAfterMs: event.retryAfterMs }
      if (event.type === 'POLL') return { name: 'checking', attempt: state.attempt + 1 }
      if (event.type === 'FAILED') return { name: 'failed', message: event.message, attempt: state.attempt }
      return state

    case 'provisioning':
      if (event.type === 'POLL') return { name: 'checking', attempt: state.attempt + 1 }
      return state

    case 'noAgent':
      return event.type === 'RETRY' ? { name: 'checking', attempt: 0 } : state

    case 'offline':
      return event.type === 'NETWORK_UP' || event.type === 'RETRY' ? { name: 'checking', attempt: 0 } : state

    case 'failed':
      return event.type === 'RETRY' ? { name: 'checking', attempt: state.attempt + 1 } : state

    case 'ready':
      return event.type === 'RETRY' ? { name: 'checking', attempt: 0 } : state
  }
}

export function effectFor(state: State): Effect {
  switch (state.name) {
    case 'locked':
      return { type: 'unlock' }
    case 'signingIn':
      return { type: 'signIn' }
    case 'checking':
      return { type: 'fetchAgent' }
    case 'waking':
      // Send the wake request; after a 202 wait (Retry-After or backoff) and check again.
      return state.requested ? { type: 'wait', ms: pollDelay(state.attempt, state.retryAfterMs) } : { type: 'wake' }
    case 'provisioning':
      return { type: 'wait', ms: pollDelay(state.attempt, state.retryAfterMs) }
    case 'failed':
      return { type: 'wait', ms: failureDelay(state.attempt) }
    case 'ready':
      return { type: 'load', url: state.url }
    default:
      return { type: 'none' }
  }
}

export function parseAgentInfo(body: unknown): AgentInfo | null {
  if (!body || typeof body !== 'object') return null
  const b = body as Record<string, unknown>
  const statuses: AgentStatus[] = ['running', 'sleeping', 'provisioning', 'none']
  if (typeof b.status !== 'string' || !statuses.includes(b.status as AgentStatus)) return null
  return {
    url: typeof b.url === 'string' && b.url ? b.url : null,
    status: b.status as AgentStatus,
    plan: typeof b.plan === 'string' ? b.plan : null,
  }
}

/** Parse a Retry-After header (seconds or HTTP date) into milliseconds. */
export function parseRetryAfter(value: string | null | undefined, now = Date.now()): number | null {
  if (!value) return null
  const trimmed = value.trim()
  if (/^\d+$/.test(trimmed)) return Number(trimmed) * 1000
  const date = Date.parse(trimmed)
  return Number.isNaN(date) ? null : Math.max(0, date - now)
}
