import { appOrigin, URL_SCHEME, type VixiEnv } from '../config/env'
import {
  AuthError,
  buildAuthorizeRequest,
  needsRefresh,
  parseCallback,
  parseDiscovery,
  parseTokenResponse,
  type Discovery,
  type TokenSet,
} from '../core/oidc'
import { VixiShell } from '../native/vixi-shell'
import { HttpError, request } from './http'

const TOKENS_KEY = 'session'

/** Thrown when the user closed the sign-in sheet. */
export class SignInCancelled extends Error {
  constructor() {
    super('Sign-in was cancelled')
    this.name = 'SignInCancelled'
  }
}

/** Thrown when the session cannot be renewed and the user has to sign in again. */
export class SessionExpired extends Error {
  constructor() {
    super('Your session has ended')
    this.name = 'SessionExpired'
  }
}

export class Auth {
  private discovery: Discovery | null = null
  private tokens: TokenSet | null = null
  private refreshing: Promise<TokenSet> | null = null

  constructor(private readonly env: VixiEnv) {}

  private async getDiscovery(): Promise<Discovery> {
    if (this.discovery) return this.discovery
    const origin = appOrigin(this.env)
    const res = await request({ method: 'GET', url: `${origin}/.well-known/openid-configuration` })
    this.discovery = parseDiscovery(res.data, origin)
    return this.discovery
  }

  async load(): Promise<boolean> {
    const { value } = await VixiShell.secureGet({ key: TOKENS_KEY })
    if (!value) return false
    try {
      const parsed = JSON.parse(value) as TokenSet
      if (typeof parsed.accessToken !== 'string') return false
      this.tokens = parsed
      return true
    } catch {
      return false
    }
  }

  get signedIn(): boolean {
    return this.tokens !== null
  }

  private async save(tokens: TokenSet): Promise<void> {
    this.tokens = tokens
    await VixiShell.secureSet({ key: TOKENS_KEY, value: JSON.stringify(tokens) })
  }

  /** Sign in (or create an account) in a system browser session. */
  async signIn(options: { create?: boolean } = {}): Promise<void> {
    const discovery = await this.getDiscovery()
    const prompt = options.create ? { prompt: 'create' } : {}
    const req = await buildAuthorizeRequest(discovery, this.env.oidcClientId, this.env.redirectUri, prompt)
    let callback: string
    try {
      callback = (await VixiShell.authenticate({ url: req.url, callbackScheme: URL_SCHEME })).url
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e)
      if (/cancel/i.test(message)) throw new SignInCancelled()
      throw new AuthError(message, 'browser_failed')
    }
    const code = parseCallback(callback, this.env.redirectUri, req.state)
    const res = await request({
      method: 'POST',
      url: discovery.token_endpoint,
      form: {
        grant_type: 'authorization_code',
        code,
        redirect_uri: this.env.redirectUri,
        client_id: this.env.oidcClientId,
        code_verifier: req.verifier,
      },
    }).catch((e: unknown) => {
      if (e instanceof HttpError) parseTokenResponse(e.body)
      throw e
    })
    await this.save(parseTokenResponse(res.data))
  }

  private async refresh(): Promise<TokenSet> {
    const current = this.tokens
    if (!current?.refreshToken) throw new SessionExpired()
    const discovery = await this.getDiscovery()
    try {
      const res = await request({
        method: 'POST',
        url: discovery.token_endpoint,
        form: { grant_type: 'refresh_token', refresh_token: current.refreshToken, client_id: this.env.oidcClientId },
      })
      const next = parseTokenResponse(res.data, Date.now(), current.refreshToken)
      await this.save(next)
      return next
    } catch (e) {
      if (e instanceof HttpError && (e.status === 400 || e.status === 401)) {
        await this.clear()
        throw new SessionExpired()
      }
      throw e
    }
  }

  /** A valid access token, refreshing first when it is about to expire. */
  async accessToken(force = false): Promise<string> {
    if (!this.tokens) throw new SessionExpired()
    if (force || needsRefresh(this.tokens)) {
      this.refreshing ??= this.refresh().finally(() => {
        this.refreshing = null
      })
      return (await this.refreshing).accessToken
    }
    return this.tokens.accessToken
  }

  async clear(): Promise<void> {
    this.tokens = null
    await VixiShell.secureRemove({ key: TOKENS_KEY })
  }

  /** Revoke the refresh token (best effort) and forget the session. */
  async signOut(): Promise<void> {
    const refreshToken = this.tokens?.refreshToken
    try {
      const discovery = await this.getDiscovery()
      if (refreshToken && discovery.revocation_endpoint) {
        await request({
          method: 'POST',
          url: discovery.revocation_endpoint,
          form: { token: refreshToken, token_type_hint: 'refresh_token', client_id: this.env.oidcClientId },
          timeoutMs: 5000,
        })
      }
    } catch {
      // Signing out locally must always work, even offline.
    }
    await this.clear()
  }
}
