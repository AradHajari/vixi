// The checks. Each returns `{ status: 'up'|'degraded'|'down', latencyMs, detail }`; the evaluate*
// functions are pure so the rules are tested without a network.
import { readFileSync, statfsSync } from 'node:fs'

import { httpGet, peerCertificate } from './probe.mjs'

const DAY = 86_400_000

/** `resolveVia` applies to the deployment's own names (the domain and its subdomains) only. */
export function viaFor(host, cfg) {
  if (!cfg.resolveVia || !cfg.domain) return null
  const h = host.toLowerCase()
  return h === cfg.domain || h.endsWith(`.${cfg.domain}`) ? cfg.resolveVia : null
}

/** An HTTP answer against what the check expects: the exact status if one is set, else any 2xx. */
export function evaluateHttp(check, outcome, slowMs) {
  if (outcome.error) return { status: 'down', latencyMs: null, detail: outcome.error }
  const { status, latencyMs } = outcome
  const ok = check.expect ? status === check.expect : status >= 200 && status < 300
  if (!ok) return { status: 'down', latencyMs, detail: `HTTP ${status}${check.expect ? `, expected ${check.expect}` : ''}` }
  if (latencyMs > slowMs) return { status: 'degraded', latencyMs, detail: `slow: ${latencyMs} ms` }
  return { status: 'up', latencyMs, detail: `HTTP ${status}` }
}

export async function runHttpCheck(check, cfg) {
  try {
    const res = await httpGet(check.url, { timeoutMs: cfg.timeoutMs, resolveVia: viaFor(new URL(check.url).hostname, cfg) })
    return evaluateHttp(check, res, cfg.slowMs)
  } catch (err) {
    return evaluateHttp(check, { error: errorText(err) }, cfg.slowMs)
  }
}

/**
 * Wake the canary agent through the real edge: a sleeping agent gets Sablier's waiting page (HTML)
 * until it is up, then the agent's own JSON health answer. Up when it answered within `slowMs`,
 * degraded when slower, down when it never answered within `timeoutMs`.
 */
export async function runCanary(canary, cfg, { get = httpGet, sleep = ms => new Promise(r => setTimeout(r, ms)), now = () => performance.now() } = {}) {
  const started = now()
  let last = 'no answer'
  let attempts = 0
  while (now() - started < canary.timeoutMs) {
    attempts += 1
    try {
      const res = await get(canary.url, { timeoutMs: Math.min(cfg.timeoutMs * 3, 30_000), resolveVia: viaFor(new URL(canary.url).hostname, cfg) })
      if (res.status >= 200 && res.status < 300 && /json/i.test(res.contentType)) {
        const ms = Math.round(now() - started)
        const how = attempts === 1 ? `answered in ${ms} ms` : `woke and answered in ${(ms / 1000).toFixed(1)} s`
        return { status: ms > canary.slowMs ? 'degraded' : 'up', latencyMs: ms, detail: how }
      }
      last = `HTTP ${res.status}${/html/i.test(res.contentType) ? ' (waking)' : ''}`
    } catch (err) {
      last = errorText(err)
    }
    await sleep(2000)
  }
  return { status: 'down', latencyMs: null, detail: `not awake after ${Math.round(canary.timeoutMs / 1000)} s: ${last}` }
}

/** Days until `validTo` against the warning threshold. */
export function evaluateCert(validTo, warnDays, nowMs = Date.now()) {
  const days = Math.floor((validTo.getTime() - nowMs) / DAY)
  const when = validTo.toISOString().slice(0, 10)
  if (days < 0) return { status: 'down', latencyMs: null, detail: `expired ${when}`, daysLeft: days }
  if (days < warnDays) return { status: 'degraded', latencyMs: null, detail: `expires ${when} (${days} days)`, daysLeft: days }
  return { status: 'up', latencyMs: null, detail: `expires ${when} (${days} days)`, daysLeft: days }
}

export async function runCertCheck(host, port, cfg) {
  try {
    const cert = await peerCertificate(host, port, { timeoutMs: cfg.timeoutMs, resolveVia: viaFor(host, cfg) })
    return evaluateCert(cert.validTo, cfg.certWarnDays)
  } catch (err) {
    return { status: 'down', latencyMs: null, detail: `TLS: ${errorText(err)}` }
  }
}

/** The distinct https hosts of the checks (and the canary), for the certificate checks. */
export function tlsTargets(cfg) {
  const seen = new Map()
  for (const url of [...cfg.checks.map(c => c.url), ...(cfg.canary ? [cfg.canary.url] : [])]) {
    const u = new URL(url)
    if (u.protocol !== 'https:') continue
    const port = Number(u.port || 443)
    seen.set(`${u.hostname}:${port}`, { host: u.hostname, port })
  }
  return [...seen.values()]
}

function level(usedPct, warnPct, downPct) {
  return usedPct >= downPct ? 'down' : usedPct >= warnPct ? 'degraded' : 'up'
}

/** Used space as `df` counts it: what non-root users can no longer use. */
export function evaluateDisk(path, stats, warnPct, downPct) {
  const used = stats.blocks - stats.bfree
  const usable = used + stats.bavail
  const pct = usable > 0 ? Math.round((used / usable) * 1000) / 10 : 0
  const freeGb = Math.round((stats.bavail * stats.bsize) / 1e8) / 10
  return { status: level(pct, warnPct, downPct), latencyMs: null, detail: `${path}: ${pct}% used, ${freeGb} GB free`, usedPct: pct }
}

export function runDiskChecks(cfg, statfs = statfsSync) {
  return cfg.diskPaths.map(path => {
    try {
      return { path, ...evaluateDisk(path, statfs(path), cfg.diskWarnPct, cfg.diskDownPct) }
    } catch (err) {
      return { path, status: 'down', latencyMs: null, detail: `${path}: ${errorText(err)}` }
    }
  })
}

/** Memory in use from /proc/meminfo (MemTotal − MemAvailable). In a container this file is the host's. */
export function evaluateMemory(meminfo, warnPct, downPct) {
  const kb = name => Number(new RegExp(`^${name}:\\s+(\\d+)`, 'm').exec(meminfo)?.[1] ?? NaN)
  const total = kb('MemTotal')
  const available = kb('MemAvailable')
  if (!Number.isFinite(total) || !Number.isFinite(available) || total <= 0) {
    return { status: 'down', latencyMs: null, detail: 'meminfo unreadable' }
  }
  const pct = Math.round(((total - available) / total) * 1000) / 10
  const gb = v => Math.round(v / 1e5) / 10
  return { status: level(pct, warnPct, downPct), latencyMs: null, detail: `${pct}% used, ${gb(available)} of ${gb(total)} GB available`, usedPct: pct }
}

export function runMemoryCheck(cfg, read = readFileSync) {
  try {
    return evaluateMemory(read(cfg.meminfoPath, 'utf8'), cfg.memWarnPct, cfg.memDownPct)
  } catch (err) {
    return { status: 'down', latencyMs: null, detail: errorText(err) }
  }
}

export function errorText(err) {
  const e = /** @type {any} */ (err)
  const code = e?.code ? `${e.code}: ` : ''
  return `${code}${e?.message ?? String(err)}`.slice(0, 300)
}
