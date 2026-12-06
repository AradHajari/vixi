import { appOrigin, type VixiEnv } from '../config/env'
import { isAllowedInApp, normaliseAgentUrl } from '../core/allowlist'
import { parseAgentInfo, parseRetryAfter, type AgentInfo } from '../core/agent-state'
import { parseStoreState, type StorePurchase, type StoreState } from '../core/store'
import { SessionExpired, type Auth } from './auth'
import { HttpError, request, type Request, type Response } from './http'

/** The Vixi API on the accounts host (vixi/CONTRACT.md "Vixi API"). */
export class VixiApi {
  constructor(
    private readonly env: VixiEnv,
    private readonly auth: Auth,
  ) {}

  private async call(req: Omit<Request, 'url'> & { path: string }): Promise<Response> {
    const url = `${appOrigin(this.env)}${req.path}`
    const send = async (force: boolean) =>
      request({ ...req, url, headers: { ...req.headers, Authorization: `Bearer ${await this.auth.accessToken(force)}` } })
    try {
      return await send(false)
    } catch (e) {
      // One retry with a fresh token; a second 401 means the session is gone.
      if (e instanceof HttpError && e.status === 401) {
        try {
          return await send(true)
        } catch (again) {
          if (again instanceof HttpError && again.status === 401) throw new SessionExpired()
          throw again
        }
      }
      throw e
    }
  }

  async me(): Promise<{ id: string; email: string; name: string | null; plan: string | null }> {
    const res = await this.call({ method: 'GET', path: '/api/me' })
    const b = (res.data ?? {}) as Record<string, unknown>
    return {
      id: typeof b.id === 'string' ? b.id : '',
      email: typeof b.email === 'string' ? b.email : '',
      name: typeof b.name === 'string' ? b.name : null,
      plan: typeof b.plan === 'string' ? b.plan : null,
    }
  }

  /** GET /api/me/agent. An agent URL outside the allowlist is treated as not ready. */
  async agent(): Promise<AgentInfo> {
    const res = await this.call({ method: 'GET', path: '/api/me/agent' })
    const info = parseAgentInfo(res.data)
    if (!info) throw new Error('The server sent an unexpected answer.')
    if (info.url) {
      const url = normaliseAgentUrl(info.url, this.env)
      if (!url) throw new Error('The server sent an agent address this app does not trust.')
      return { ...info, url }
    }
    return info
  }

  /** POST /api/me/agent/wake: `ready` when it answered 2xx, else the Retry-After delay. */
  async wake(): Promise<{ ready: true } | { ready: false; retryAfterMs: number | null }> {
    const res = await this.call({ method: 'POST', path: '/api/me/agent/wake', data: {}, timeoutMs: 60_000 })
    if (res.status === 202) return { ready: false, retryAfterMs: parseRetryAfter(res.headers['retry-after']) }
    return { ready: true }
  }

  /**
   * POST /api/me/web-session: a one-time URL that gives the WebView a browser session on the
   * accounts host and then redirects to `next`. With it, the agent's OIDC sign-in completes
   * without asking again. Returns null when the server does not offer it.
   */
  async webSession(next: string): Promise<string | null> {
    try {
      const res = await this.call({ method: 'POST', path: '/api/me/web-session', data: { next } })
      const url = (res.data as Record<string, unknown> | null)?.url
      return typeof url === 'string' && isAllowedInApp(url, this.env) ? url : null
    } catch (e) {
      if (e instanceof HttpError && (e.status === 404 || e.status === 405)) return null
      throw e
    }
  }

  async registerPush(body: { platform: 'ios' | 'android'; token: string; deviceName: string }): Promise<string> {
    const res = await this.call({ method: 'POST', path: '/api/push/register', data: body })
    const id = (res.data as Record<string, unknown> | null)?.id
    if (typeof id !== 'string') throw new Error('Push registration returned no id')
    return id
  }

  async unregisterPush(id: string): Promise<void> {
    await this.call({ method: 'DELETE', path: `/api/push/register/${encodeURIComponent(id)}`, timeoutMs: 5000 })
  }

  /** GET /api/me/store; null when the server has no in-app purchases (404). */
  async store(): Promise<StoreState | null> {
    try {
      const res = await this.call({ method: 'GET', path: '/api/me/store' })
      return parseStoreState(res.data)
    } catch (e) {
      if (e instanceof HttpError && (e.status === 404 || e.status === 405)) return null
      throw e
    }
  }

  /** Hand a store purchase to the server, which verifies it with the store and applies the plan. */
  async confirmPurchase(purchase: StorePurchase): Promise<{ plan: string }> {
    const res =
      purchase.store === 'apple'
        ? await this.call({ method: 'POST', path: '/api/billing/apple/transactions', data: { signedTransaction: purchase.signedTransaction } })
        : await this.call({
            method: 'POST',
            path: '/api/billing/google/purchases',
            data: { productId: purchase.productId, purchaseToken: purchase.purchaseToken },
          })
    const plan = (res.data as Record<string, unknown> | null)?.plan
    return { plan: typeof plan === 'string' ? plan : 'free' }
  }
}
