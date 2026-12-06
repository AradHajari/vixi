// Monitor settings, all from the environment (vixi/cloud/deploy/compose.yaml sets them). Parsed once at start.

/** Display names for the checks the defaults create; other ids show as written. */
export const CHECK_NAMES = Object.freeze({
  site: 'Website',
  app: 'Sign-in & account',
  models: 'Models',
  'website-app': 'Website status probe: accounts',
  'website-models': 'Website status probe: models',
  canary: 'Agent wake (canary)',
  disk: 'Disk',
  memory: 'Memory'
})

const num = (value, fallback) => {
  const n = Number(value)
  return value !== undefined && value !== '' && Number.isFinite(n) ? n : fallback
}

/**
 * One HTTP check per comma-separated item, `id=url` or `id=url=status` (the status the check expects,
 * default any 2xx). `models=https://models.tavix.dev/v1/models=401` expects LiteLLM's 401 for a request
 * without a key: proof the public route reaches the proxy, with no key needed by the monitor.
 */
export function parseChecks(spec) {
  const checks = []
  for (const raw of (spec ?? '').split(',')) {
    const item = raw.trim()
    if (!item) continue
    const eq = item.indexOf('=')
    if (eq <= 0) throw new Error(`MONITOR_CHECKS: "${item}" is not id=url[=status]`)
    const id = item.slice(0, eq).trim()
    let url = item.slice(eq + 1).trim()
    let expect = null
    const tail = /=(\d{3})$/.exec(url)
    if (tail) {
      expect = Number(tail[1])
      url = url.slice(0, tail.index)
    }
    const parsed = new URL(url)
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') throw new Error(`MONITOR_CHECKS: ${id} must be http(s)`)
    if (!/^[a-z0-9][a-z0-9-]*$/.test(id)) throw new Error(`MONITOR_CHECKS: bad id "${id}"`)
    checks.push({ id, name: CHECK_NAMES[id] ?? id, url, expect })
  }
  return checks
}

/** The default checks for a domain: the public site, accounts and model proxy as users reach them. */
export function defaultChecks(domain, websiteHealth) {
  const items = [
    `site=https://${domain}/`,
    `app=https://app.${domain}/api/health`,
    `models=https://models.${domain}/v1/models=401`
  ]
  if (websiteHealth) items.push(`website-app=https://${domain}/healthz`, `website-models=https://${domain}/models/healthz`)
  return items.join(',')
}

export function loadConfig(env = process.env) {
  const domain = (env.VIXI_DOMAIN ?? '').trim()
  const websiteHealth = env.MONITOR_WEBSITE_HEALTH === 'true'
  const spec = (env.MONITOR_CHECKS ?? '').trim() || (domain ? defaultChecks(domain, websiteHealth) : '')
  const extra = (env.MONITOR_EXTRA_CHECKS ?? '').trim()
  const checks = parseChecks([spec, extra].filter(Boolean).join(','))
  const canaryUrl = (env.MONITOR_CANARY_URL ?? '').trim()
  return {
    domain,
    checks,
    canary: canaryUrl ? { url: new URL(canaryUrl).toString(), intervalMs: num(env.MONITOR_CANARY_INTERVAL_S, 2700) * 1000,
      timeoutMs: num(env.MONITOR_CANARY_TIMEOUT_S, 120) * 1000, slowMs: num(env.MONITOR_CANARY_SLOW_S, 60) * 1000 } : null,
    intervalMs: num(env.MONITOR_INTERVAL_S, 60) * 1000,
    timeoutMs: num(env.MONITOR_TIMEOUT_S, 10) * 1000,
    /** Checks slower than this are "degraded". */
    slowMs: num(env.MONITOR_SLOW_MS, 3000),
    failThreshold: Math.max(1, num(env.MONITOR_FAIL_THRESHOLD, 2)),
    realertMs: num(env.MONITOR_REALERT_HOURS, 6) * 3600_000,
    certWarnDays: num(env.MONITOR_CERT_WARN_DAYS, 14),
    certIntervalMs: num(env.MONITOR_CERT_INTERVAL_S, 3600) * 1000,
    diskPaths: (env.MONITOR_DISK_PATHS ?? '/data').split(',').map(s => s.trim()).filter(Boolean),
    diskWarnPct: num(env.MONITOR_DISK_WARN_PCT, 85),
    diskDownPct: num(env.MONITOR_DISK_DOWN_PCT, 95),
    memWarnPct: num(env.MONITOR_MEM_WARN_PCT, 90),
    memDownPct: num(env.MONITOR_MEM_DOWN_PCT, 97),
    meminfoPath: env.MONITOR_MEMINFO ?? '/proc/meminfo',
    /** Connect every check to this host's address instead of DNS (dev: `traefik` on the edge network). */
    resolveVia: (env.MONITOR_RESOLVE_VIA ?? '').trim() || null,
    retentionDays: num(env.MONITOR_RETENTION_DAYS, 30),
    dataDir: env.MONITOR_DATA_DIR ?? '/data',
    port: num(env.PORT, 8080),
    alertsEnv: (env.ALERTS_ENV ?? '').trim() || null,
    alertHost: (env.ALERT_HOST ?? '').trim() || domain || 'vixi',
    telegramApiUrl: (env.TELEGRAM_API_URL ?? '').trim() || null
  }
}
