import type { VixiEnv } from '../config/env'

/**
 * Which URLs the main WebView may show. Everything else opens outside the app (system browser,
 * mail, phone...). Native code enforces the same rule through Capacitor's `allowNavigation`
 * (generated from the same env); this copy validates URLs that come from outside the WebView:
 * deep links, push payloads, shared links and API responses.
 */

const SLUG = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/

export type HostKind = 'app' | 'agent' | 'other'

function parse(input: string | URL): URL | null {
  try {
    return input instanceof URL ? input : new URL(input)
  } catch {
    return null
  }
}

function sameSchemeAndPort(url: URL, env: VixiEnv): boolean {
  if (url.protocol !== `${env.scheme}:`) return false
  // URL normalises the default port to ''.
  const defaultPort = env.scheme === 'https' ? '443' : '80'
  const expected = env.port === defaultPort ? '' : env.port
  return url.port === expected
}

/** The agent slug of `host`, or null when it is not an agent host for this env. */
export function agentSlug(host: string, env: VixiEnv): string | null {
  const h = host.toLowerCase()
  if (!h.endsWith(env.agentSuffix)) return null
  const label = h.slice(0, h.length - env.agentSuffix.length)
  if (!label.startsWith(env.agentPrefix)) return null
  const slug = label.slice(env.agentPrefix.length)
  // Production must not treat staging agents as its own.
  if (env.name === 'production' && slug.startsWith('staging-')) return null
  return SLUG.test(slug) ? slug : null
}

export function classifyUrl(input: string | URL, env: VixiEnv): HostKind {
  const url = parse(input)
  if (!url || url.username || url.password) return 'other'
  if (!sameSchemeAndPort(url, env)) return 'other'
  const host = url.hostname.toLowerCase()
  if (host === env.appHost) return 'app'
  if (agentSlug(host, env) !== null) return 'agent'
  return 'other'
}

/** Whether the WebView may load `input` in place (versus opening it externally). */
export function isAllowedInApp(input: string | URL, env: VixiEnv): boolean {
  return classifyUrl(input, env) !== 'other'
}

/** Whether `input` is on the same agent host as `agentUrl` (the signed-in user's agent). */
export function isOwnAgentUrl(input: string | URL, agentUrl: string, env: VixiEnv): boolean {
  const url = parse(input)
  const agent = parse(agentUrl)
  if (!url || !agent || classifyUrl(url, env) !== 'agent') return false
  return url.origin === agent.origin
}

/** Validate an agent URL returned by the API; returns its normalised form or null. */
export function normaliseAgentUrl(input: unknown, env: VixiEnv): string | null {
  if (typeof input !== 'string') return null
  const url = parse(input)
  if (!url || classifyUrl(url, env) !== 'agent') return null
  url.hash = ''
  return url.toString()
}
