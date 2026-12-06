// The monitor loop: runs every check on its schedule, records results, moves each check's alert state
// and sends alerts. The public feed (feed.mjs) reads what this writes.
import { alertMessage, readChannels, sendAlert, transition } from './alerts.mjs'
import { runCanary, runCertCheck, runDiskChecks, runHttpCheck, runMemoryCheck, tlsTargets } from './checks.mjs'
import { CHECK_NAMES } from './config.mjs'

export class Monitor {
  constructor(cfg, store, { log = console, fetchImpl = fetch, now = () => Date.now() } = {}) {
    this.cfg = cfg
    this.store = store
    this.log = log
    this.fetchImpl = fetchImpl
    this.now = now
    this.lastTickAt = 0
    this.lastCertAt = 0
    this.lastCanaryAt = 0
    this.lastPruneAt = 0
    this.canaryRunning = null
    this.timer = null
  }

  /** Check ids the current configuration produces (anything else is dropped from the feed). */
  checkIds() {
    return [
      ...this.cfg.checks.map(c => c.id),
      ...(this.cfg.canary ? ['canary'] : []),
      ...tlsTargets(this.cfg).map(t => certId(t)),
      ...this.cfg.diskPaths.map((_, i) => diskId(this.cfg, i)),
      'memory'
    ]
  }

  async apply(id, name, group, result) {
    const at = this.now()
    const { next, alert } = transition(this.store.getState(id), result, {
      now: at, failThreshold: this.cfg.failThreshold, realertMs: this.cfg.realertMs
    })
    const state = {
      check_id: id, name, grp: group, status: next.status, fails: next.fails, alerted: next.alerted,
      alerted_at: next.alerted_at, since: next.since, detail: result.detail ?? null,
      latency_ms: result.latencyMs ?? null, checked_at: at
    }
    this.store.record(result, state)
    if (alert?.kind === 'down') this.store.openIncident(id, name, next.status, at, result.detail ?? null)
    if (alert?.kind === 'recovered') this.store.closeIncident(id, at)
    if (alert) {
      const message = alertMessage(this.cfg.alertHost, state, result, alert)
      const channels = readChannels(this.cfg.alertsEnv)
      if (channels.unreadable) this.log.warn(`alerts file ${this.cfg.alertsEnv} is not readable`)
      const delivered = await sendAlert({ kind: alert.kind, probe: `uptime-${id}`, message }, channels,
        { telegramApiUrl: this.cfg.telegramApiUrl, fetchImpl: this.fetchImpl, log: this.log })
      this.log.info(JSON.stringify({ msg: 'alert', check: id, kind: alert.kind, status: next.status, delivered }))
    }
    return state
  }

  async tick() {
    const cfg = this.cfg
    const at = this.now()
    await Promise.all(cfg.checks.map(async check => this.apply(check.id, check.name, 'service', await runHttpCheck(check, cfg))))
    const disks = runDiskChecks(cfg)
    for (const [i, d] of disks.entries()) {
      await this.apply(diskId(cfg, i), cfg.diskPaths.length > 1 ? `Disk ${d.path}` : CHECK_NAMES.disk, 'infra', d)
    }
    await this.apply('memory', CHECK_NAMES.memory, 'infra', runMemoryCheck(cfg))
    if (at - this.lastCertAt >= cfg.certIntervalMs) {
      this.lastCertAt = at
      await Promise.all(tlsTargets(cfg).map(async t =>
        this.apply(certId(t), `TLS certificate ${t.host}`, 'infra', await runCertCheck(t.host, t.port, cfg))))
    }
    if (cfg.canary && !this.canaryRunning && at - this.lastCanaryAt >= cfg.canary.intervalMs) {
      this.lastCanaryAt = at
      // A wake can take minutes: it runs beside the regular checks instead of holding them up.
      this.canaryRunning = runCanary(cfg.canary, cfg)
        .then(result => this.apply('canary', CHECK_NAMES.canary, 'service', result))
        .catch(err => this.log.error(`canary failed: ${err?.message ?? err}`))
        .finally(() => { this.canaryRunning = null })
    }
    if (at - this.lastPruneAt >= 3600_000) {
      this.lastPruneAt = at
      this.store.prune(cfg.retentionDays * 86_400_000, at)
    }
    this.lastTickAt = this.now()
  }

  start() {
    this.store.retainChecks(this.checkIds())
    const loop = async () => {
      try {
        await this.tick()
      } catch (err) {
        this.log.error(`check round failed: ${err?.stack ?? err}`)
      }
      this.timer = setTimeout(loop, this.cfg.intervalMs)
    }
    void loop()
  }

  stop() {
    clearTimeout(this.timer)
  }
}

const certId = t => `cert-${t.host.replace(/[^a-z0-9-]/gi, '-')}${t.port === 443 ? '' : `-${t.port}`}`.toLowerCase()
const diskId = (cfg, i) => (cfg.diskPaths.length > 1 ? `disk-${i + 1}` : 'disk')
