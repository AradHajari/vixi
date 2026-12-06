import { describe, expect, it } from 'vitest'
import { resolveEnv } from '../src/config/env'
import { parseDeepLink, resolveRouteUrl, routeFromPush } from '../src/core/deeplink'

const prod = resolveEnv({ env: 'production' })
const dev = resolveEnv({ env: 'dev' })
const enc = encodeURIComponent

describe('parseDeepLink', () => {
  it('opens allowed URLs from vixi://open', () => {
    expect(parseDeepLink(`vixi://open?url=${enc('https://arad.agents.tavix.dev/sessions/9')}`, prod)).toEqual({
      kind: 'open',
      url: 'https://arad.agents.tavix.dev/sessions/9',
    })
    expect(parseDeepLink(`vixi:open?url=${enc('https://app.tavix.dev/account')}`, prod)).toEqual({
      kind: 'open',
      url: 'https://app.tavix.dev/account',
    })
    expect(parseDeepLink(`vixi:///open?url=${enc('https://app.tavix.dev/')}`, prod)?.kind).toBe('open')
  })

  it('rejects vixi://open to anything outside the allowlist', () => {
    expect(parseDeepLink(`vixi://open?url=${enc('https://evil.example/')}`, prod)).toBeNull()
    expect(parseDeepLink(`vixi://open?url=${enc('javascript:alert(1)')}`, prod)).toBeNull()
    expect(parseDeepLink('vixi://open', prod)).toBeNull()
    expect(parseDeepLink(`vixi://open?url=${enc('http://arad.agents.tavix.dev/')}`, prod)).toBeNull()
  })

  it('parses share links and drops non-http URLs', () => {
    expect(parseDeepLink(`vixi://share?text=${enc(' hello ')}&url=${enc('https://example.com/a')}&title=T`, prod)).toEqual({
      kind: 'share',
      share: { text: 'hello', url: 'https://example.com/a', title: 'T' },
    })
    expect(parseDeepLink(`vixi://share?url=${enc('javascript:alert(1)')}`, prod)).toBeNull()
    expect(parseDeepLink('vixi://share', prod)).toBeNull()
    const long = 'x'.repeat(30_000)
    const parsed = parseDeepLink(`vixi://share?text=${long}`, prod)
    expect(parsed?.kind === 'share' && parsed.share.text?.length).toBe(20_000)
  })

  it('recognises settings and the auth callback', () => {
    expect(parseDeepLink('vixi://settings', prod)).toEqual({ kind: 'settings' })
    expect(parseDeepLink('vixi://auth/callback?code=1&state=2', prod)).toEqual({
      kind: 'authCallback',
      url: 'vixi://auth/callback?code=1&state=2',
    })
    expect(parseDeepLink('vixi://auth/other', prod)).toBeNull()
    expect(parseDeepLink('vixi://unknown', prod)).toBeNull()
  })

  it('maps universal links on the app host to agent paths', () => {
    expect(parseDeepLink('https://app.tavix.dev/open/sessions/42?tab=files', prod)).toEqual({
      kind: 'agentPath',
      path: '/sessions/42?tab=files',
    })
    expect(parseDeepLink('https://app.tavix.dev/open', prod)).toEqual({ kind: 'agentPath', path: '/' })
    expect(parseDeepLink(`https://app.tavix.dev/open?url=${enc('https://arad.agents.tavix.dev/x')}`, prod)).toEqual({
      kind: 'open',
      url: 'https://arad.agents.tavix.dev/x',
    })
    expect(parseDeepLink('https://app.tavix.dev/billing', prod)).toBeNull()
    expect(parseDeepLink('https://example.com/open/x', prod)).toBeNull()
  })

  it('cannot escape the agent origin through /open paths', () => {
    expect(parseDeepLink('https://app.tavix.dev/open//evil.example/x', prod)).toEqual({ kind: 'agentPath', path: '/evil.example/x' })
    const route = parseDeepLink('https://app.tavix.dev/open//evil.example/x', prod)
    expect(route && resolveRouteUrl(route, 'https://arad.agents.tavix.dev/')).toBe('https://arad.agents.tavix.dev/evil.example/x')
    expect(parseDeepLink('https://app.tavix.dev/open/%5C%5Cevil.example', prod)).not.toBeNull()
  })

  it('handles garbage', () => {
    expect(parseDeepLink('', prod)).toBeNull()
    expect(parseDeepLink('::::', prod)).toBeNull()
  })
})

describe('routeFromPush', () => {
  it('uses the url field', () => {
    expect(routeFromPush({ url: 'https://arad.agents.tavix.dev/sessions/1' }, prod)).toEqual({
      kind: 'open',
      url: 'https://arad.agents.tavix.dev/sessions/1',
    })
    expect(routeFromPush({ url: '/sessions/1' }, prod)).toEqual({ kind: 'agentPath', path: '/sessions/1' })
    expect(routeFromPush({ url: 'https://app.tavix.dev/open/inbox' }, prod)).toEqual({ kind: 'agentPath', path: '/inbox' })
    expect(routeFromPush({ url: 'vixi://settings' }, prod)).toEqual({ kind: 'settings' })
  })

  it('ignores missing or unsafe urls', () => {
    expect(routeFromPush(undefined, prod)).toBeNull()
    expect(routeFromPush({}, prod)).toBeNull()
    expect(routeFromPush({ url: 'https://evil.example/' }, prod)).toBeNull()
    expect(routeFromPush({ url: '//evil.example/' }, prod)).toBeNull()
    expect(routeFromPush({ url: 7 }, prod)).toBeNull()
  })

  it('works with dev hosts', () => {
    expect(routeFromPush({ url: 'http://demo.agents.localhost:8787/x' }, dev)).toEqual({
      kind: 'open',
      url: 'http://demo.agents.localhost:8787/x',
    })
  })
})

describe('resolveRouteUrl', () => {
  it('joins agent paths with the agent URL', () => {
    expect(resolveRouteUrl({ kind: 'agentPath', path: '/a?b=1' }, 'https://arad.agents.tavix.dev/')).toBe(
      'https://arad.agents.tavix.dev/a?b=1',
    )
    expect(resolveRouteUrl({ kind: 'settings' }, 'https://arad.agents.tavix.dev/')).toBeNull()
  })
})
