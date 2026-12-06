/**
 * Which Vixi cloud the app talks to. Hosts follow vixi/CONTRACT.md:
 *
 * - production: `app.tavix.dev` and `<slug>.agents.tavix.dev`
 * - staging: the first label gets a `staging-` prefix, so `staging-app.tavix.dev` and
 *   `staging-<slug>.agents.tavix.dev`
 * - dev: `app.<base>` and `<slug>.agents.<base>`, where `<base>` defaults to `localhost:8787`
 *   (the mock server) and can be a LAN name such as `192.168.1.20.nip.io:8080`.
 *
 * The environment is chosen at build time (`VIXI_ENV`, `VIXI_BASE_DOMAIN`, `VIXI_DEV_SCHEME`).
 * capacitor.config.ts reads the same function, so the WebView's native navigation allowlist and
 * the TypeScript allowlist always agree.
 */

export type EnvName = 'production' | 'staging' | 'dev'

export interface VixiEnv {
  readonly name: EnvName
  /** `https:` everywhere except dev, where it may be `http:`. */
  readonly scheme: 'https' | 'http'
  /** Host of the accounts service, e.g. `app.tavix.dev`. */
  readonly appHost: string
  /** Agent hosts are `<agentPrefix><slug><agentSuffix>`. */
  readonly agentPrefix: string
  readonly agentSuffix: string
  /** Port shared by every Vixi host, or '' for the scheme default. */
  readonly port: string
  /** Public OIDC client for this app (PKCE, no secret). */
  readonly oidcClientId: string
  /** Where the identity provider sends the user back after sign-in. */
  readonly redirectUri: string
}

export const URL_SCHEME = 'vixi'
export const OIDC_CLIENT_ID = 'vixi-mobile'
export const REDIRECT_URI = `${URL_SCHEME}://auth/callback`
const PROD_DOMAIN = 'tavix.dev'
/** The marketing site: terms, privacy, docs (vixi/CONTRACT.md "Paths the products link to"). */
export const SITE_ORIGIN = `https://${PROD_DOMAIN}`

export interface EnvInput {
  env?: string | undefined
  baseDomain?: string | undefined
  devScheme?: string | undefined
}

function splitHostPort(value: string): { host: string; port: string } {
  const trimmed = value.trim().toLowerCase().replace(/^[a-z]+:\/\//, '').replace(/\/.*$/, '')
  const match = /^([^:]+)(?::(\d{1,5}))?$/.exec(trimmed)
  if (!match?.[1]) throw new Error(`Invalid VIXI_BASE_DOMAIN: ${value}`)
  return { host: match[1], port: match[2] ?? '' }
}

export function resolveEnv(input: EnvInput = {}): VixiEnv {
  const name = (input.env ?? 'production').trim() || 'production'
  const common = { oidcClientId: OIDC_CLIENT_ID, redirectUri: REDIRECT_URI }
  if (name === 'production' || name === 'staging') {
    const prefix = name === 'staging' ? 'staging-' : ''
    return {
      name,
      scheme: 'https',
      appHost: `${prefix}app.${PROD_DOMAIN}`,
      agentPrefix: prefix,
      agentSuffix: `.agents.${PROD_DOMAIN}`,
      port: '',
      ...common,
    }
  }
  if (name !== 'dev') throw new Error(`Unknown VIXI_ENV: ${name}`)
  const { host, port } = splitHostPort(input.baseDomain || 'localhost:8787')
  const scheme = input.devScheme === 'https' ? 'https' : 'http'
  return { name, scheme, appHost: `app.${host}`, agentPrefix: '', agentSuffix: `.agents.${host}`, port, ...common }
}

export function appOrigin(env: VixiEnv): string {
  return `${env.scheme}://${env.appHost}${env.port ? `:${env.port}` : ''}`
}

/**
 * Entries for Capacitor's `server.allowNavigation`. Plain host masks drive the navigation policy
 * on both platforms; on Android, full origins are also added for dev over http, because Capacitor
 * turns a bare host into an `https://` origin rule for its JS bridge.
 */
export function allowNavigationEntries(env: VixiEnv): string[] {
  // Native masks match whole labels only, so staging's `staging-<slug>` is covered by `*`; the
  // stricter prefix check lives in allowlist.ts.
  const agentMask = `*${env.agentSuffix}`
  const hosts = [env.appHost, agentMask]
  if (env.scheme === 'https' && !env.port) return hosts
  const port = env.port ? `:${env.port}` : ''
  return [...hosts, `${env.scheme}://${env.appHost}${port}`, `${env.scheme}://${agentMask}${port}`]
}
