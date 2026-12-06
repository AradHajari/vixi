import { URL_SCHEME, type VixiEnv } from '../config/env'
import { classifyUrl, isAllowedInApp } from './allowlist'
import { approvalFromPush, isApprovalId } from './approvals'
import { parseReminder, type ReminderRequest } from './reminder'

/**
 * Everything that can ask the app to go somewhere: custom-scheme links, universal / app links,
 * push notification payloads. All of them become one `Route`; anything invalid becomes `null`
 * and the app simply opens the agent home.
 *
 * Supported links (vixi/CONTRACT.md "Deep links"):
 *   vixi://open?url=<https agent or app url>      open that page
 *   vixi://share?text=..&url=..&title=..          start a new chat with shared content (Shortcuts,
 *                                                 other apps). The iOS share extension and Android's
 *                                                 share intent hand over files natively; their
 *                                                 `vixi://share?inbox=<id>` only wakes the app.
 *   vixi://new                                    a new chat
 *   vixi://ask?text=..                            a new chat that sends `text` (Siri "Ask Vixi")
 *   vixi://scan                                   scan a document into a new chat
 *   vixi://remind?title=..&place=..|lat=..&lon=.. confirm a location reminder (from the agent)
 *   vixi://settings                               the app's own settings screen
 *   vixi://approvals                              what is waiting for the user's answer
 *   vixi://approvals/<id>                         review one request (approve, deny, reply)
 *   vixi://auth/callback?...                      OIDC redirect, consumed by the sign-in flow
 *   https://app.tavix.dev/open/<path>?<query>     open <path> on the user's agent
 *   https://app.tavix.dev/open?url=<url>          same as vixi://open
 */

export type Route =
  | { kind: 'open'; url: string }
  | { kind: 'agentPath'; path: string }
  | { kind: 'share'; share: SharePayload }
  | { kind: 'scan' }
  | { kind: 'remind'; reminder: ReminderRequest }
  | { kind: 'settings' }
  | { kind: 'approvals'; id?: string }
  | { kind: 'authCallback'; url: string }

/** Content for a new chat. Every share opens a new chat; an empty one just opens it. */
export interface SharePayload {
  text?: string
  url?: string
  title?: string
  files?: SharedFile[]
  /** Send the message right away instead of leaving it in the composer for review. */
  send?: boolean
}

export interface SharedFile {
  name: string
  mimeType: string
  /** Base64 without a data: prefix. */
  data: string
}

const MAX_SHARED_TEXT = 20_000

function parseUrl(input: string): URL | null {
  try {
    return new URL(input)
  } catch {
    return null
  }
}

function clean(value: string | null | undefined, max = MAX_SHARED_TEXT): string | undefined {
  if (value == null) return undefined
  const trimmed = value.trim()
  return trimmed ? trimmed.slice(0, max) : undefined
}

/** A relative agent path from `/open/<rest>`; rejects anything that could change origin. */
function agentPathFrom(rest: string, search: string): string | null {
  const path = `/${rest.replace(/^\/+/, '')}`
  if (path.startsWith('//') || path.includes('\\')) return null
  return `${path}${search}`
}

function openTarget(target: string | null, env: VixiEnv): Route | null {
  if (!target) return null
  return isAllowedInApp(target, env) ? { kind: 'open', url: new URL(target).toString() } : null
}

export function parseDeepLink(input: string, env: VixiEnv): Route | null {
  const url = parseUrl(input)
  if (!url) return null
  if (url.protocol === `${URL_SCHEME}:`) return schemeRoute(url, env)
  if (classifyUrl(url, env) === 'app') return appLinkRoute(url, env)
  return null
}

/** A `vixi://<action>/…` link. */
function schemeRoute(url: URL, env: VixiEnv): Route | null {
  // vixi://open?url=… parses with host "open"; tolerate vixi:open?url=… and vixi:///open too.
  const action = (url.host || url.pathname.replace(/^\/+/, '').split('/')[0] || '').toLowerCase()
  const sub = url.host ? url.pathname.replace(/^\/+/, '') : url.pathname.replace(/^\/+/, '').split('/').slice(1).join('/')
  switch (action) {
    case 'open':
      return openTarget(url.searchParams.get('url'), env)
    case 'share':
      return shareRoute(url.searchParams)
    case 'new':
      return { kind: 'share', share: {} }
    case 'ask': {
      const text = clean(url.searchParams.get('text'))
      return text ? { kind: 'share', share: { text, send: true } } : { kind: 'share', share: {} }
    }
    case 'scan':
      return { kind: 'scan' }
    case 'remind': {
      const reminder = parseReminder(url.searchParams)
      return reminder ? { kind: 'remind', reminder } : null
    }
    case 'settings':
      return { kind: 'settings' }
    case 'approvals':
      if (!sub) return { kind: 'approvals' }
      return isApprovalId(sub) ? { kind: 'approvals', id: sub.toLowerCase() } : null
    case 'auth':
      return sub === 'callback' ? { kind: 'authCallback', url: url.toString() } : null
    default:
      return null
  }
}

/** `vixi://share?text=…&title=…&url=…`: needs text or an http(s) link. */
function shareRoute(params: URLSearchParams): Route | null {
  const share: SharePayload = {}
  const text = clean(params.get('text'))
  const title = clean(params.get('title'), 500)
  const link = clean(params.get('url'), 4000)
  if (text) share.text = text
  if (title) share.title = title
  if (link && /^https?:\/\//i.test(link)) share.url = link
  return share.text || share.url ? { kind: 'share', share } : null
}

/** An https link on the app's own host: `/open?url=…` or `/open/<agent path>`. */
function appLinkRoute(url: URL, env: VixiEnv): Route | null {
  if (url.pathname === '/open' || url.pathname === '/open/') {
    const target = url.searchParams.get('url')
    return target ? openTarget(target, env) : { kind: 'agentPath', path: '/' }
  }
  if (url.pathname.startsWith('/open/')) {
    const path = agentPathFrom(url.pathname.slice('/open/'.length), url.search)
    return path ? { kind: 'agentPath', path } : null
  }
  return null
}

/**
 * The route for a tapped push notification. The cloud sends `{ title, body, url?, category? }`
 * (`/api/internal/push`); `url` arrives as a custom APNs key or an FCM data field.
 */
export function routeFromPush(data: unknown, env: VixiEnv): Route | null {
  if (!data || typeof data !== 'object') return null
  const approval = approvalFromPush(data)
  if (approval) return { kind: 'approvals', id: approval.approvalId }
  const raw = (data as Record<string, unknown>).url
  if (typeof raw !== 'string' || !raw) return null
  if (raw.startsWith('/') && !raw.startsWith('//')) return { kind: 'agentPath', path: raw }
  return parseDeepLink(raw, env) ?? openTarget(raw, env)
}

/** Turn a route into the URL to load, given the user's agent URL. */
export function resolveRouteUrl(route: Route, agentUrl: string): string | null {
  if (route.kind === 'open') return route.url
  if (route.kind === 'agentPath') return new URL(route.path, agentUrl).toString()
  return null
}
