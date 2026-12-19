// The status feed. `/status.json` is public (the website's /status page reads it, routed on the apex
// by Traefik): service checks carry their detail, infrastructure checks (certificates, disk, memory)
// only their status. `/status/full.json` (internal network only, no router) carries every detail.
const RANK = { up: 0, degraded: 1, down: 2 }
const DAY = 86_400_000

export function buildFeed(store, { now = Date.now(), full = false } = {}) {
  const states = store.allStates()
  const checks = states.map(s => ({
    id: s.check_id,
    name: s.name,
    group: s.grp,
    status: s.status,
    latencyMs: s.latency_ms,
    checkedAt: new Date(s.checked_at).toISOString(),
    since: new Date(s.since).toISOString(),
    uptime24h: store.uptime(s.check_id, now - DAY),
    uptime7d: store.uptime(s.check_id, now - 7 * DAY),
    uptime30d: store.uptime(s.check_id, now - 30 * DAY),
    ...(full || s.grp === 'service' ? { detail: s.detail } : {})
  }))
  // Users feel services directly; a failing infrastructure check is at most "degraded" for the summary.
  let worst = 'up'
  for (const c of checks) {
    const status = c.group === 'infra' && c.status === 'down' ? 'degraded' : c.status
    if (RANK[status] > RANK[worst]) worst = status
  }
  const services = new Set(checks.filter(c => c.group === 'service').map(c => c.id))
  const incidents = store.incidents(full ? 50 : 20)
    .filter(i => full || services.has(i.check_id))
    .map(i => ({
      check: i.check_id,
      name: i.name,
      status: i.status,
      startedAt: new Date(i.started_at).toISOString(),
      endedAt: i.ended_at ? new Date(i.ended_at).toISOString() : null,
      ...(full ? { detail: i.detail } : {})
    }))
  return { version: 1, generatedAt: new Date(now).toISOString(), status: checks.length ? worst : 'unknown', checks, incidents }
}
