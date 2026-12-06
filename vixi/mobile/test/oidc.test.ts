import { describe, expect, it } from 'vitest'
import {
  AuthError,
  buildAuthorizeRequest,
  codeChallenge,
  needsRefresh,
  parseCallback,
  parseDiscovery,
  parseTokenResponse,
} from '../src/core/oidc'

const ORIGIN = 'https://app.tavix.dev'
const discovery = parseDiscovery(
  {
    authorization_endpoint: `${ORIGIN}/api/auth/oauth2/authorize`,
    token_endpoint: `${ORIGIN}/api/auth/oauth2/token`,
    revocation_endpoint: 'https://evil.example/revoke',
  },
  ORIGIN,
)
const REDIRECT = 'vixi://auth/callback'

describe('discovery', () => {
  it('keeps only same-origin endpoints', () => {
    expect(discovery.token_endpoint).toBe(`${ORIGIN}/api/auth/oauth2/token`)
    expect(discovery.revocation_endpoint).toBeUndefined()
  })

  it('rejects configurations that point elsewhere', () => {
    expect(() =>
      parseDiscovery({ authorization_endpoint: 'https://evil.example/a', token_endpoint: `${ORIGIN}/t` }, ORIGIN),
    ).toThrow(/missing endpoints/)
    expect(() => parseDiscovery({ authorization_endpoint: 'nope', token_endpoint: 'nope' }, ORIGIN)).toThrow()
    expect(() => parseDiscovery(null, ORIGIN)).toThrow()
  })
})

describe('PKCE', () => {
  it('matches the RFC 7636 example', async () => {
    expect(await codeChallenge('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk')).toBe(
      'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
    )
  })

  it('builds an authorize URL with S256, state and the app redirect', async () => {
    const req = await buildAuthorizeRequest(discovery, 'vixi-mobile', REDIRECT, { prompt: 'login' })
    const url = new URL(req.url)
    expect(url.origin + url.pathname).toBe(`${ORIGIN}/api/auth/oauth2/authorize`)
    expect(url.searchParams.get('client_id')).toBe('vixi-mobile')
    expect(url.searchParams.get('redirect_uri')).toBe(REDIRECT)
    expect(url.searchParams.get('code_challenge_method')).toBe('S256')
    expect(url.searchParams.get('code_challenge')).toBe(await codeChallenge(req.verifier))
    expect(url.searchParams.get('state')).toBe(req.state)
    expect(url.searchParams.get('scope')).toContain('offline_access')
    expect(url.searchParams.get('prompt')).toBe('login')
    expect(req.verifier.length).toBeGreaterThanOrEqual(43)
  })
})

describe('callback', () => {
  it('returns the code when state matches', () => {
    expect(parseCallback(`${REDIRECT}?code=abc&state=s1`, REDIRECT, 's1')).toBe('abc')
  })

  it.each([
    ['vixi://auth/callback?code=abc&state=other', 'state_mismatch'],
    ['vixi://evil/callback?code=abc&state=s1', 'invalid_callback'],
    ['https://auth/callback?code=abc&state=s1', 'invalid_callback'],
    ['vixi://auth/callback?state=s1', 'invalid_callback'],
    ['vixi://auth/callback?error=access_denied&state=s1', 'access_denied'],
    ['::', 'invalid_callback'],
  ])('rejects %s', (url, code) => {
    try {
      parseCallback(url, REDIRECT, 's1')
      expect.unreachable()
    } catch (e) {
      expect(e).toBeInstanceOf(AuthError)
      expect((e as AuthError).code).toBe(code)
    }
  })
})

describe('tokens', () => {
  it('parses a token response', () => {
    const t = parseTokenResponse({ access_token: 'a', refresh_token: 'r', token_type: 'Bearer', expires_in: 600 }, 1000)
    expect(t).toEqual({ accessToken: 'a', refreshToken: 'r', idToken: null, expiresAt: 601_000 })
  })

  it('keeps the old refresh token when none is returned', () => {
    expect(parseTokenResponse({ access_token: 'a' }, 0, 'old').refreshToken).toBe('old')
  })

  it('surfaces OAuth errors', () => {
    expect(() => parseTokenResponse({ error: 'invalid_grant', error_description: 'expired' })).toThrow('expired')
    expect(() => parseTokenResponse({ access_token: 'a', token_type: 'mac' })).toThrow(/token type/)
  })

  it('refreshes a minute before expiry', () => {
    expect(needsRefresh({ accessToken: 'a', refreshToken: null, idToken: null, expiresAt: 100_000 }, 30_000)).toBe(false)
    expect(needsRefresh({ accessToken: 'a', refreshToken: null, idToken: null, expiresAt: 100_000 }, 50_000)).toBe(true)
  })
})
