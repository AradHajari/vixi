/**
 * Vixi: `vixi://open?url=<agent url>` (vixi/CONTRACT.md, "Deep links").
 *
 * The link names a page on one of the user's agents. It is opened only when its origin is a
 * connection the user already saved (their Vixi cloud agent at `<name>.agents.tavix.dev`, or any
 * other remote gateway); then the app switches to that connection and shows the page. Every other
 * URL is refused: the link never navigates anywhere the user has not connected to.
 */

import { resolveHermesOpenPath } from './hermes-open-target'

/** Longest `url` value accepted; a real agent link is far shorter. */
export const VIXI_OPEN_URL_MAX_LENGTH = 4096

/** Vixi cloud agent hosts; `.agents.localhost` is the local cloud stack (dev only). */
const CLOUD_AGENT_HOST_SUFFIXES = ['.agents.tavix.dev']
const DEV_CLOUD_AGENT_HOST_SUFFIXES = ['.agents.localhost']

export interface VixiOpenConnection {
  id: string
  kind: string
  url?: string
}

export type VixiOpenRefusal = 'malformed' | 'not-allowed' | 'not-connected'

export type VixiOpenResolution =
  | { type: 'open'; connectionId: string; path: string }
  | { type: 'refused'; reason: VixiOpenRefusal }

export interface VixiOpenOptions {
  /** Also treat `*.agents.localhost` as a Vixi cloud agent host. */
  dev?: boolean
}

/** A parsed `vixi://open?url=…` payload (main sends `{ kind: 'open', name: '', params }`). */
export function isVixiOpenLink(payload: { kind?: string; name?: string; params?: Record<string, string> }): boolean {
  return payload.kind === 'open' && !payload.name && payload.params?.url !== undefined
}

export function isVixiCloudAgentHost(host: string, { dev = false }: VixiOpenOptions = {}): boolean {
  const lower = host.toLowerCase()
  const suffixes = dev ? [...CLOUD_AGENT_HOST_SUFFIXES, ...DEV_CLOUD_AGENT_HOST_SUFFIXES] : CLOUD_AGENT_HOST_SUFFIXES

  return suffixes.some(suffix => lower.endsWith(suffix) && lower.length > suffix.length)
}

function parse(raw: string): URL | null {
  try {
    return new URL(raw)
  } catch {
    return null
  }
}

/** The in-app route a page URL names: the hash route (`/#/settings`), else the path below the base. */
function appPath(target: URL, base: URL): string | null {
  if (target.hash.startsWith('#/')) {
    return target.hash.slice(1)
  }

  const basePath = base.pathname.replace(/\/+$/, '')
  let path = target.pathname

  if (basePath && (path === basePath || path.startsWith(`${basePath}/`))) {
    path = path.slice(basePath.length)
  }

  return `${path || '/'}${target.search}`
}

export function resolveVixiOpenLink(
  raw: string | undefined,
  connections: readonly VixiOpenConnection[],
  options: VixiOpenOptions = {}
): VixiOpenResolution {
  const value = (raw ?? '').trim()

  if (!value || value.length > VIXI_OPEN_URL_MAX_LENGTH) {
    return { type: 'refused', reason: 'malformed' }
  }

  const target = parse(value)

  if (!target || (target.protocol !== 'https:' && target.protocol !== 'http:') || !target.hostname) {
    return { type: 'refused', reason: 'malformed' }
  }

  // Credentials in a link are never forwarded to a gateway.
  if (target.username || target.password) {
    return { type: 'refused', reason: 'not-allowed' }
  }

  for (const connection of connections) {
    if ((connection.kind !== 'cloud' && connection.kind !== 'remote') || !connection.url) {
      continue
    }

    const base = parse(connection.url)

    // Same origin as the saved connection: scheme, host and port. A plain-http link only ever
    // matches a gateway the user saved as plain http.
    if (!base || base.origin !== target.origin) {
      continue
    }

    const path = appPath(target, base)
    const safe = path === null ? null : resolveHermesOpenPath(path)

    return safe ? { type: 'open', connectionId: connection.id, path: safe } : { type: 'refused', reason: 'malformed' }
  }

  return {
    type: 'refused',
    reason:
      target.protocol === 'https:' && isVixiCloudAgentHost(target.hostname, options) ? 'not-connected' : 'not-allowed'
  }
}
