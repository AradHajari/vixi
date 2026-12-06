// Vixi hosts and brand switches for the desktop app and webapp: the one place a Vixi URL is written.
//
// Read by the renderer (`@vixi/services`, aliased in apps/desktop/vite.config.ts and tsconfig.json) and by
// the build-time brand transform (vixi/desktop/brand-transform.mjs), which rewrites the upstream docs,
// legal and install links that remain as plain literals in Electron's main process and the renderer.
// Its Python counterpart is vixi/plugins/model_providers/vixi/services.py; services.test.mjs keeps the
// two in step. Hosts are from vixi/CONTRACT.md.
//
// Dependency-free and erasable TypeScript only: Node runs this file directly (type stripping) when the
// brand transform loads it.

/** Production hosts (vixi/CONTRACT.md "Hosts"). */
export const VIXI_HOSTS = Object.freeze({
  /** Accounts, billing, OIDC issuer, Vixi API. */
  account: 'https://app.tavix.dev',
  /** Marketing site, docs and legal. */
  site: 'https://tavix.dev',
  /** Public OpenAI-compatible model proxy (LiteLLM). */
  models: 'https://models.tavix.dev',
  /** Parent domain of every user's cloud agent: `https://<slug>.agents.tavix.dev`. */
  agentsDomain: 'agents.tavix.dev'
})

/** Every link the app opens for Vixi. */
export const VIXI_LINKS = Object.freeze({
  account: `${VIXI_HOSTS.account}/account`,
  billing: `${VIXI_HOSTS.account}/billing`,
  /** Where a user without a cloud agent starts one. */
  cloud: `${VIXI_HOSTS.account}/agent`,
  signUp: `${VIXI_HOSTS.account}/sign-up`,
  docs: `${VIXI_HOSTS.site}/docs`,
  desktopDocs: `${VIXI_HOSTS.site}/docs/desktop`,
  terms: `${VIXI_HOSTS.site}/terms`,
  privacy: `${VIXI_HOSTS.site}/privacy`,
  support: `${VIXI_HOSTS.site}/support`,
  status: `${VIXI_HOSTS.site}/status`,
  /** The POSIX installer remote-machine setup pipes to `sh`. The site must serve it. */
  installScript: `${VIXI_HOSTS.site}/install.sh`,
  /** The Windows installer (`irm … | iex`), and its cmd.exe wrapper. The site serves both. */
  installPowerShell: `${VIXI_HOSTS.site}/install.ps1`,
  installCmd: `${VIXI_HOSTS.site}/install.cmd`,
  downloads: `${VIXI_HOSTS.site}/downloads`
})

/** Vixi's source repository: issues, releases and the code (the fork of upstream's repo). */
export const VIXI_REPO = Object.freeze({
  url: 'https://github.com/AradHajari/vixi',
  git: 'https://github.com/AradHajari/vixi.git',
  issues: 'https://github.com/AradHajari/vixi/issues',
  releases: 'https://github.com/AradHajari/vixi/releases',
  /** Raw files at a ref (`<raw>/<ref>/scripts/install.sh`): the desktop's first-run bootstrap fetches the installer here. */
  raw: 'https://raw.githubusercontent.com/AradHajari/vixi'
})

/** The id of the Vixi model-provider plugin (vixi/plugins/model_providers/vixi). */
export const VIXI_PROVIDER_ID = 'vixi'

/** Display name of the Vixi account and provider. */
export const VIXI_PROVIDER_NAME = 'Vixi'

/**
 * Upstream Nous surfaces Vixi turns off or serves itself. Each is checked where the surface renders: `false`
 * keeps it off, `'vixi'` shows upstream's surface backed by Vixi's own service (same client, Vixi's endpoint and
 * copy), `true` restores upstream's Nous service, so a switch can be changed in one place. The backend reads the
 * same names from vixi/backend/switches.py (services.test.mjs keeps the two equal).
 */
export type VixiSwitch = boolean | 'vixi'

const switches = <K extends string>(values: Record<K, VixiSwitch>): Readonly<Record<K, VixiSwitch>> => Object.freeze(values)

export const VIXI_SWITCHES = switches({
  /** Nous's billing page in Settings (replaced by the Vixi Account page). */
  nousBilling: false,
  /** Hermes Cloud discovery through Nous Portal cookies (replaced by Vixi Cloud). */
  nousCloud: false,
  /** Nous's free tier, its terms bar and its sign-in nudges. */
  nousFreeTier: false,
  /**
   * Nous-hosted connectors (managed OAuth apps) in Capabilities → Connectors. Off: the same page and agent
   * tools run against Vixi's own broker on the account host (vixi/backend/connectors.py).
   */
  nousConnectors: false,
  /**
   * "Send diagnostics" and `hermes debug share --nous`: the redacted bundle goes to Vixi's private diagnostics
   * storage (staff-only, 30 days; vixi/backend/diagnostics.py), not Nous's.
   */
  nousDiagnosticsUpload: 'vixi',
  /** Opt-in shared metrics: sent to Vixi's ingest (app.tavix.dev/v1/telemetry), not Nous's. */
  nousTelemetry: 'vixi',
  /**
   * Telegram "Create with QR": Vixi's pairing service (vixi/cloud/accounts) creates the bot and hands its token
   * only to the install that asked, storing none. The manual BotFather token flow stays.
   */
  nousTelegramSetup: 'vixi',
  /** "Solstice" Gemini account sign-in: Nous's portal brokers the Google token exchange. Gemini by API key stays. */
  nousGeminiAccount: false,
  /**
   * The Nous Portal as an offered model provider. Off: the Vixi account takes its slot (featured, "Recommended")
   * and Nous is listed nowhere; a home already signed in to it keeps working.
   */
  nousPortal: false
})

/**
 * Upstream link prefixes the brand transform rewrites in string literals, longest first (a trailing `$`
 * means that exact URL only). Only documentation, legal, support, download, installer and source-repository
 * links: provider endpoints (Nous Portal stays an ordinary third-party provider) and the plugin, skills and
 * model catalog data feeds (`…/docs/api/*.json`, pure data under upstream's review gate) keep their origin.
 * vixi/links/links.test.mjs checks every rewritten link resolves on tavix.dev or points at Vixi's repo.
 */
export const VIXI_URL_REWRITES: readonly (readonly [from: string, to: string])[] = Object.freeze([
  ['https://hermes-agent.nousresearch.com/install.sh', VIXI_LINKS.installScript],
  ['https://hermes-agent.nousresearch.com/install.ps1', VIXI_LINKS.installPowerShell],
  ['https://hermes-agent.nousresearch.com/install.cmd', VIXI_LINKS.installCmd],
  ['https://hermes-agent.nousresearch.com/docs/user-guide/desktop', VIXI_LINKS.desktopDocs],
  ['https://hermes-agent.nousresearch.com/docs', VIXI_LINKS.docs],
  ['https://portal.nousresearch.com/terms', VIXI_LINKS.terms],
  ['https://portal.nousresearch.com/privacy', VIXI_LINKS.privacy],
  ['https://portal.nousresearch.com/help', VIXI_LINKS.support],
  ['https://hermes-agent.nousresearch.com/$', `${VIXI_HOSTS.site}/`],
  ['https://discord.gg/NousResearch', VIXI_LINKS.support],
  ['https://github.com/NousResearch/hermes-agent#bring-your-own-endpoint', VIXI_LINKS.docs],
  ['https://github.com/NousResearch/hermes-agent.git', VIXI_REPO.git],
  ['https://raw.githubusercontent.com/NousResearch/hermes-agent', VIXI_REPO.raw],
  ['https://github.com/NousResearch/hermes-agent', VIXI_REPO.url]
])

/** True for a Vixi cloud agent origin (`https://<slug>.agents.tavix.dev`, or staging's `staging-<slug>`). */
export function isVixiCloudHost(hostname: string): boolean {
  const host = hostname.trim().toLowerCase().replace(/\.$/, '')

  return host.endsWith(`.${VIXI_HOSTS.agentsDomain}`) && host.length > VIXI_HOSTS.agentsDomain.length + 1
}
