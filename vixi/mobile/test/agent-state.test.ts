import { describe, expect, it } from 'vitest'
import {
  INITIAL,
  effectFor,
  failureDelay,
  parseAgentInfo,
  parseRetryAfter,
  pollDelay,
  transition,
  type AgentInfo,
  type Event,
  type State,
} from '../src/core/agent-state'

const URL = 'https://arad.agents.tavix.dev/'
const agent = (status: AgentInfo['status'], url: string | null = URL): Event => ({
  type: 'AGENT',
  agent: { status, url, plan: 'pro' },
})

function run(events: Event[], from: State = INITIAL): State {
  return events.reduce(transition, from)
}

describe('launch', () => {
  it('goes to sign-in without a session', () => {
    expect(run([{ type: 'LAUNCHED', signedIn: false, lockEnabled: true }])).toEqual({ name: 'signedOut' })
  })

  it('locks first when the biometric lock is on', () => {
    const s = run([{ type: 'LAUNCHED', signedIn: true, lockEnabled: true }])
    expect(s).toEqual({ name: 'locked' })
    expect(effectFor(s)).toEqual({ type: 'unlock' })
    expect(transition(s, { type: 'AGENT', agent: { status: 'running', url: URL, plan: null } })).toBe(s)
    expect(transition(s, { type: 'UNLOCKED' })).toEqual({ name: 'checking', attempt: 0 })
  })

  it('checks the agent straight away otherwise', () => {
    const s = run([{ type: 'LAUNCHED', signedIn: true, lockEnabled: false }])
    expect(effectFor(s)).toEqual({ type: 'fetchAgent' })
  })
})

describe('sign-in', () => {
  const signedOut: State = { name: 'signedOut' }

  it('runs the native flow and then checks the agent', () => {
    const s = transition(signedOut, { type: 'SIGN_IN' })
    expect(effectFor(s)).toEqual({ type: 'signIn' })
    expect(transition(s, { type: 'SIGNED_IN' })).toEqual({ name: 'checking', attempt: 0 })
  })

  it('returns to the sign-in screen on cancel or failure', () => {
    const s = transition(signedOut, { type: 'SIGN_IN' })
    expect(transition(s, { type: 'SIGN_IN_CANCELLED' })).toEqual({ name: 'signedOut' })
    expect(transition(s, { type: 'SIGN_IN_FAILED', message: 'nope' })).toEqual({
      name: 'signedOut',
      reason: 'failed',
      message: 'nope',
    })
  })

  it('signs out from anywhere on 401', () => {
    expect(transition({ name: 'checking', attempt: 3 }, { type: 'UNAUTHORIZED' })).toEqual({
      name: 'signedOut',
      reason: 'expired',
    })
  })
})

describe('agent states', () => {
  const checking: State = { name: 'checking', attempt: 0 }

  it('loads a running agent', () => {
    const s = transition(checking, agent('running'))
    expect(s).toEqual({ name: 'ready', url: URL })
    expect(effectFor(s)).toEqual({ type: 'load', url: URL })
  })

  it('treats running without a url as still provisioning', () => {
    expect(transition(checking, agent('running', null)).name).toBe('provisioning')
  })

  it('wakes a sleeping agent, waits on 202 and polls again', () => {
    let s = transition(checking, agent('sleeping'))
    expect(s.name).toBe('waking')
    expect(effectFor(s)).toEqual({ type: 'wake' })
    s = transition(s, { type: 'WAKE_PENDING', retryAfterMs: 4000 })
    expect(effectFor(s)).toEqual({ type: 'wait', ms: 4000 })
    s = transition(s, { type: 'POLL' })
    expect(s).toEqual({ name: 'checking', attempt: 1 })
    s = transition(s, agent('sleeping'))
    expect(effectFor(s)).toEqual({ type: 'wake' })
    s = transition(s, { type: 'WAKE_PENDING', retryAfterMs: null })
    expect(effectFor(s)).toEqual({ type: 'wait', ms: 3000 })
    s = transition(transition(s, { type: 'POLL' }), agent('running'))
    expect(s).toEqual({ name: 'ready', url: URL })
  })

  it('never busy-loops on a 202 without Retry-After', () => {
    const s = transition(transition(checking, agent('sleeping')), { type: 'WAKE_PENDING', retryAfterMs: null })
    const effect = effectFor(s)
    expect(effect.type).toBe('wait')
    expect(effect.type === 'wait' && effect.ms).toBeGreaterThanOrEqual(1000)
  })

  it('polls while provisioning with growing delays', () => {
    let s = transition(checking, agent('provisioning'))
    const delays: number[] = []
    for (let i = 0; i < 7; i++) {
      const e = effectFor(s)
      if (e.type === 'wait') delays.push(e.ms)
      s = transition(transition(s, { type: 'POLL' }), agent('provisioning'))
    }
    expect(delays).toEqual([2000, 3000, 5000, 8000, 13000, 13000, 13000])
  })

  it('shows the no-agent screen and retries on request', () => {
    const s = transition(checking, agent('none'))
    expect(s).toEqual({ name: 'noAgent', plan: 'pro' })
    expect(effectFor(s)).toEqual({ type: 'none' })
    expect(transition(s, { type: 'RETRY' })).toEqual({ name: 'checking', attempt: 0 })
  })

  it('backs off after failures and retries', () => {
    let s = transition(checking, { type: 'FAILED', message: 'HTTP 502' })
    expect(s).toEqual({ name: 'failed', message: 'HTTP 502', attempt: 0 })
    expect(effectFor(s)).toEqual({ type: 'wait', ms: 2000 })
    s = transition(transition(s, { type: 'RETRY' }), { type: 'FAILED', message: 'x' })
    expect(effectFor(s)).toEqual({ type: 'wait', ms: 4000 })
  })
})

describe('connectivity', () => {
  it('pauses while offline and resumes when back', () => {
    const s = transition({ name: 'provisioning', attempt: 2, retryAfterMs: null }, { type: 'NETWORK_DOWN' })
    expect(s).toEqual({ name: 'offline', resume: 'checking' })
    expect(transition(s, { type: 'NETWORK_UP' })).toEqual({ name: 'checking', attempt: 0 })
  })

  it('leaves a loaded agent and the sign-in screen alone', () => {
    const ready: State = { name: 'ready', url: URL }
    expect(transition(ready, { type: 'NETWORK_DOWN' })).toBe(ready)
    const out: State = { name: 'signedOut' }
    expect(transition(out, { type: 'NETWORK_DOWN' })).toBe(out)
  })
})

describe('helpers', () => {
  it('pollDelay honours and clamps Retry-After', () => {
    expect(pollDelay(0, 5000)).toBe(5000)
    expect(pollDelay(0, 10)).toBe(1000)
    expect(pollDelay(0, 10 * 60_000)).toBe(60_000)
    expect(pollDelay(99, null)).toBe(13_000)
  })

  it('failureDelay caps at 30s', () => {
    expect([0, 1, 2, 3, 4, 10].map(failureDelay)).toEqual([2000, 4000, 8000, 16000, 30000, 30000])
  })

  it('parses Retry-After', () => {
    expect(parseRetryAfter('3')).toBe(3000)
    expect(parseRetryAfter(null)).toBeNull()
    expect(parseRetryAfter('soon')).toBeNull()
    const now = Date.parse('2026-12-05T10:00:00Z')
    expect(parseRetryAfter('Sat, 05 Dec 2026 10:00:05 GMT', now)).toBe(5000)
  })

  it('validates /api/me/agent bodies', () => {
    expect(parseAgentInfo({ url: URL, status: 'running', plan: 'pro' })).toEqual({ url: URL, status: 'running', plan: 'pro' })
    expect(parseAgentInfo({ url: '', status: 'none' })).toEqual({ url: null, status: 'none', plan: null })
    expect(parseAgentInfo({ status: 'exploded' })).toBeNull()
    expect(parseAgentInfo(null)).toBeNull()
  })
})
