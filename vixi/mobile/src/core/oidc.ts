/**
 * OAuth 2.0 authorization code + PKCE for a native app (RFC 7636, RFC 8252), against the Vixi
 * accounts service (`app.tavix.dev`, a Better Auth OIDC provider). Pure helpers only; the
 * network and the system browser session live in services/auth.ts.
 */

export interface Discovery {
  authorization_endpoint: string
  token_endpoint: string
  revocation_endpoint?: string
  end_session_endpoint?: string
}

export interface TokenSet {
  accessToken: string
  refreshToken: string | null
  idToken: string | null
  /** Epoch milliseconds. */
  expiresAt: number
}

export interface PkceRequest {
  verifier: string
  state: string
  url: string
}

export const SCOPES = 'openid profile email offline_access'

function base64Url(bytes: Uint8Array): string {
  let binary = ''
  for (const b of bytes) binary += String.fromCharCode(b)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export function randomToken(byteLength = 32, cryptoImpl: Crypto = crypto): string {
  const bytes = new Uint8Array(byteLength)
  cryptoImpl.getRandomValues(bytes)
  return base64Url(bytes)
}

export async function codeChallenge(verifier: string, cryptoImpl: Crypto = crypto): Promise<string> {
  const digest = await cryptoImpl.subtle.digest('SHA-256', new TextEncoder().encode(verifier))
  return base64Url(new Uint8Array(digest))
}

export function parseDiscovery(body: unknown, expectedOrigin: string): Discovery {
  if (!body || typeof body !== 'object') throw new Error('Invalid OpenID configuration')
  const b = body as Record<string, unknown>
  const pick = (key: string): string | undefined => {
    const value = b[key]
    if (typeof value !== 'string') return undefined
    // Endpoints must stay on the issuer's origin: we never send codes or tokens elsewhere.
    try {
      return new URL(value).origin === expectedOrigin ? value : undefined
    } catch {
      return undefined
    }
  }
  const authorization = pick('authorization_endpoint')
  const token = pick('token_endpoint')
  if (!authorization || !token) throw new Error('OpenID configuration is missing endpoints')
  const discovery: Discovery = { authorization_endpoint: authorization, token_endpoint: token }
  const revocation = pick('revocation_endpoint')
  const endSession = pick('end_session_endpoint')
  if (revocation) discovery.revocation_endpoint = revocation
  if (endSession) discovery.end_session_endpoint = endSession
  return discovery
}

export async function buildAuthorizeRequest(
  discovery: Discovery,
  clientId: string,
  redirectUri: string,
  options: { prompt?: string; loginHint?: string } = {},
  cryptoImpl: Crypto = crypto,
): Promise<PkceRequest> {
  const verifier = randomToken(48, cryptoImpl)
  const state = randomToken(16, cryptoImpl)
  const url = new URL(discovery.authorization_endpoint)
  url.searchParams.set('response_type', 'code')
  url.searchParams.set('client_id', clientId)
  url.searchParams.set('redirect_uri', redirectUri)
  url.searchParams.set('scope', SCOPES)
  url.searchParams.set('state', state)
  url.searchParams.set('code_challenge', await codeChallenge(verifier, cryptoImpl))
  url.searchParams.set('code_challenge_method', 'S256')
  if (options.prompt) url.searchParams.set('prompt', options.prompt)
  if (options.loginHint) url.searchParams.set('login_hint', options.loginHint)
  return { verifier, state, url: url.toString() }
}

export class AuthError extends Error {
  constructor(
    message: string,
    readonly code: string,
  ) {
    super(message)
    this.name = 'AuthError'
  }
}

/** Validate the redirect back to the app and return the authorization code. */
export function parseCallback(callbackUrl: string, redirectUri: string, expectedState: string): string {
  let url: URL
  try {
    url = new URL(callbackUrl)
  } catch {
    throw new AuthError('The sign-in response could not be read.', 'invalid_callback')
  }
  const expected = new URL(redirectUri)
  if (url.protocol !== expected.protocol || url.host !== expected.host || url.pathname !== expected.pathname) {
    throw new AuthError('The sign-in response came back to the wrong address.', 'invalid_callback')
  }
  const params = url.searchParams
  if (params.get('state') !== expectedState) {
    throw new AuthError('The sign-in response did not match this request. Try again.', 'state_mismatch')
  }
  const error = params.get('error')
  if (error) {
    const description = params.get('error_description')
    throw new AuthError(description || `Sign-in failed (${error}).`, error)
  }
  const code = params.get('code')
  if (!code) throw new AuthError('The sign-in response had no code.', 'invalid_callback')
  return code
}


export function parseTokenResponse(body: unknown, now = Date.now(), previousRefresh: string | null = null): TokenSet {
  if (!body || typeof body !== 'object') throw new AuthError('Invalid token response.', 'invalid_token_response')
  const b = body as Record<string, unknown>
  if (typeof b.access_token !== 'string' || !b.access_token) {
    const error = typeof b.error === 'string' ? b.error : 'invalid_token_response'
    throw new AuthError(typeof b.error_description === 'string' ? b.error_description : 'Sign-in failed.', error)
  }
  if (typeof b.token_type === 'string' && b.token_type.toLowerCase() !== 'bearer') {
    throw new AuthError('Unsupported token type.', 'invalid_token_response')
  }
  const expiresIn = typeof b.expires_in === 'number' && b.expires_in > 0 ? b.expires_in : 3600
  return {
    accessToken: b.access_token,
    // Refresh tokens may rotate; keep the old one when the server does not send a new one.
    refreshToken: typeof b.refresh_token === 'string' && b.refresh_token ? b.refresh_token : previousRefresh,
    idToken: typeof b.id_token === 'string' ? b.id_token : null,
    expiresAt: now + expiresIn * 1000,
  }
}

/** Refresh a minute early so a request never goes out with a token that expires in flight. */
export function needsRefresh(tokens: TokenSet, now = Date.now()): boolean {
  return tokens.expiresAt - now < 60_000
}
