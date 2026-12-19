import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'

import { parseEnvFile, readChannels, sendAlert, transition } from '../src/alerts.mjs'
import { evaluateCert, evaluateDisk, evaluateHttp, evaluateMemory, runCanary, tlsTargets, viaFor } from '../src/checks.mjs'
import { defaultChecks, loadConfig, parseChecks } from '../src/config.mjs'
import { buildFeed } from '../src/feed.mjs'
import { Monitor } from '../src/monitor.mjs'
import { createServer } from '../src/server.mjs'
import { Store } from '../src/store.mjs'

const quiet = { info() {}, warn() {}, error() {} }

describe('config', () => {
  it('parses id=url[=status] checks', () => {
    const checks = parseChecks('app=https://app.tavix.dev/api/health, models=https://models.tavix.dev/v1/models=401')
    assert.deepEqual(checks.map(c => [c.id, c.name, c.url, c.expect]), [
      ['app', 'Sign-in & account', 'https://app.tavix.dev/api/health', null],
      ['models', 'Models', 'https://models.tavix.dev/v1/models', 401]
    ])
    assert.throws(() => parseChecks('nourl'), /id=url/)
    assert.throws(() => parseChecks('x=ftp://a'), /http/)
  })

  it('derives the default checks from the domain, website probes only on request', () => {
    assert.equal(defaultChecks('tavix.dev', false).split(',').length, 3)
    const withWebsite = loadConfig({ VIXI_DOMAIN: 'tavix.dev', MONITOR_WEBSITE_HEALTH: 'true' })
    assert.deepEqual(withWebsite.checks.map(c => c.url).slice(3), ['https://tavix.dev/healthz', 'https://tavix.dev/models/healthz'])
    assert.equal(withWebsite.canary, null)
    const extra = loadConfig({ VIXI_DOMAIN: 'tavix.dev', MONITOR_EXTRA_CHECKS: 'e2e=http://sink:8080/ok' })
    assert.equal(extra.checks.at(-1).id, 'e2e')
  })
})

describe('checks', () => {
  const check = { id: 'app', expect: null }
  it('http: 2xx is up, slow is degraded, anything else or a network error is down', () => {
    assert.equal(evaluateHttp(check, { status: 200, latencyMs: 40 }, 3000).status, 'up')
    assert.equal(evaluateHttp(check, { status: 200, latencyMs: 4000 }, 3000).status, 'degraded')
    assert.equal(evaluateHttp(check, { status: 502, latencyMs: 40 }, 3000).detail, 'HTTP 502')
    assert.equal(evaluateHttp(check, { error: 'ECONNREFUSED' }, 3000).status, 'down')
    assert.equal(evaluateHttp({ expect: 401 }, { status: 401, latencyMs: 5 }, 3000).status, 'up')
    assert.equal(evaluateHttp({ expect: 401 }, { status: 200, latencyMs: 5 }, 3000).status, 'down')
  })

  it('certificates: warn inside the window, down once expired', () => {
    const now = Date.parse('2026-12-06T00:00:00Z')
    assert.equal(evaluateCert(new Date('2027-03-01T00:00:00Z'), 14, now).status, 'up')
    assert.equal(evaluateCert(new Date('2026-12-15T00:00:00Z'), 14, now).status, 'degraded')
    assert.equal(evaluateCert(new Date('2026-12-01T00:00:00Z'), 14, now).status, 'down')
  })

  it('disk and memory thresholds', () => {
    const disk = used => evaluateDisk('/data', { blocks: 100, bfree: 100 - used, bavail: 100 - used, bsize: 4096 }, 85, 95)
    assert.deepEqual([disk(50).status, disk(90).status, disk(97).status], ['up', 'degraded', 'down'])
    const mem = avail => evaluateMemory(`MemTotal:       1000000 kB\nMemFree: 1 kB\nMemAvailable:   ${avail} kB\n`, 90, 97)
    assert.deepEqual([mem(500000).status, mem(80000).status, mem(10000).status], ['up', 'degraded', 'down'])
    assert.equal(evaluateMemory('garbage', 90, 97).status, 'down')
  })

  it("resolveVia applies to the deployment's own names only", () => {
    const cfg = { resolveVia: 'traefik', domain: 'localhost' }
    assert.equal(viaFor('app.localhost', cfg), 'traefik')
    assert.equal(viaFor('localhost', cfg), 'traefik')
    assert.equal(viaFor('vixi-e2e-target', cfg), null)
    assert.equal(viaFor('app.localhost', { resolveVia: null, domain: 'localhost' }), null)
  })

  it('tls targets are the distinct https hosts', () => {
    const cfg = loadConfig({ MONITOR_CHECKS: 'a=https://app.x/api/health,b=https://app.x/other,c=http://plain/,d=https://m.x:8443/v1', MONITOR_CANARY_URL: 'https://s.agents.x/api/health' })
    assert.deepEqual(tlsTargets(cfg), [{ host: 'app.x', port: 443 }, { host: 'm.x', port: 8443 }, { host: 's.agents.x', port: 443 }])
  })

  it('canary: waits through the waking page, then reports the wake time', async () => {
    let t = 0
    const answers = [
      { status: 200, contentType: 'text/html', body: 'waking' },
      { status: 200, contentType: 'text/html', body: 'waking' },
      { status: 200, contentType: 'application/json', body: '{"ok":true}' }
    ]
    const result = await runCanary({ url: 'https://c/api/health', timeoutMs: 120_000, slowMs: 60_000 }, { timeoutMs: 1000 }, {
      get: async () => answers.shift(), sleep: async ms => { t += ms }, now: () => t
    })
    assert.equal(result.status, 'up')
    assert.match(result.detail, /woke and answered in 4\.0 s/)
    const never = await runCanary({ url: 'https://c/', timeoutMs: 10_000, slowMs: 5000 }, { timeoutMs: 1000 }, {
      get: async () => { throw new Error('refused') }, sleep: async ms => { t += ms }, now: () => t
    })
    assert.equal(never.status, 'down')
  })
})

describe('alert state', () => {
  const opts = now => ({ now, failThreshold: 2, realertMs: 60_000 })
  it('alerts once after the threshold, re-alerts on severity change or after the reminder interval, then recovers', () => {
    let s = null
    let r = transition(s, { status: 'down' }, opts(0))
    assert.equal(r.alert, null)
    assert.equal(r.next.status, 'up', 'one failure does not flip the status')
    s = r.next
    r = transition(s, { status: 'down' }, opts(1000))
    assert.deepEqual(r.alert, { kind: 'down' })
    assert.equal(r.next.status, 'down')
    s = r.next
    r = transition(s, { status: 'down' }, opts(2000))
    assert.equal(r.alert, null, 'no duplicate alert')
    s = r.next
    r = transition(s, { status: 'degraded' }, opts(3000))
    assert.deepEqual(r.alert, { kind: 'down' }, 'severity change alerts')
    s = r.next
    r = transition(s, { status: 'degraded' }, opts(70_000))
    assert.deepEqual(r.alert, { kind: 'down', reminder: true })
    s = r.next
    r = transition(s, { status: 'up' }, opts(80_000))
    assert.deepEqual(r.alert, { kind: 'recovered' })
    assert.equal(r.next.alerted, null)
    r = transition(r.next, { status: 'up' }, opts(90_000))
    assert.equal(r.alert, null)
  })

  it('reads the alert hook file like the backup script does', () => {
    assert.deepEqual(parseEnvFile('# c\nexport TELEGRAM_BOT_TOKEN="1:abc"\nTELEGRAM_CHAT_ID=42\nALERT_WEBHOOK_URL=\'https://h/x\'\n\nbad line'),
      { TELEGRAM_BOT_TOKEN: '1:abc', TELEGRAM_CHAT_ID: '42', ALERT_WEBHOOK_URL: 'https://h/x' })
    const dir = mkdtempSync(join(tmpdir(), 'mon-'))
    writeFileSync(join(dir, 'alerts.env'), 'UPTIME_ALERT_URL=https://u\nUPTIME_ALERT_TOKEN=t\n')
    assert.deepEqual(readChannels(join(dir, 'alerts.env')), { webhookUrl: 'https://u', webhookToken: 't', telegramToken: null, telegramChatId: null, telegramApiUrl: null })
    assert.deepEqual(readChannels(join(dir, 'missing.env')), { unreadable: true })
    assert.deepEqual(readChannels(null), {})
  })

  it('sends the webhook JSON and the Telegram message the pg-backup alert sends', async () => {
    const calls = []
    const fetchImpl = async (url, init) => {
      calls.push({ url, init })
      return new Response('{}', { status: 200 })
    }
    const delivered = await sendAlert({ kind: 'down', probe: 'uptime-app', message: 'tavix.dev vixi App DOWN: HTTP 502' },
      { webhookUrl: 'https://hook/x', webhookToken: 'tok', telegramToken: '1:abc', telegramChatId: '42' },
      { telegramApiUrl: 'https://tg.test', fetchImpl, log: quiet })
    assert.deepEqual(delivered, ['webhook', 'telegram'])
    assert.equal(calls[0].init.headers.authorization, 'Bearer tok')
    assert.deepEqual(JSON.parse(calls[0].init.body), { probe: 'uptime-app', kind: 'down', detail: 'tavix.dev vixi App DOWN: HTTP 502' })
    assert.equal(calls[1].url, 'https://tg.test/bot1:abc/sendMessage')
    assert.equal(calls[1].init.body.get('text'), 'FAILED: tavix.dev vixi App DOWN: HTTP 502')
    assert.equal(calls[1].init.body.get('chat_id'), '42')
  })
})

describe('monitor, store and feed', () => {
  it('records results, alerts through the file, keeps history across restarts and serves the feed', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mon-'))
    let healthy = true
    const target = http.createServer((_req, res) => { res.writeHead(healthy ? 200 : 503); res.end() })
    await new Promise(r => target.listen(0, '127.0.0.1', r))
    const port = target.address().port
    writeFileSync(join(dir, 'alerts.env'), 'ALERT_WEBHOOK_URL=https://hook.test/x\n')
    writeFileSync(join(dir, 'meminfo'), 'MemTotal: 1000 kB\nMemAvailable: 900 kB\n')
    const sent = []
    const fetchImpl = async (_url, init) => { sent.push(JSON.parse(init.body)); return new Response('', { status: 200 }) }
    const env = {
      MONITOR_CHECKS: `svc=http://127.0.0.1:${port}/`, MONITOR_DATA_DIR: join(dir, 'data'), ALERTS_ENV: join(dir, 'alerts.env'),
      MONITOR_FAIL_THRESHOLD: '2', MONITOR_DISK_PATHS: dir, MONITOR_MEMINFO: join(dir, 'meminfo'), ALERT_HOST: 'test'
    }
    let clock = Date.now()
    const now = () => clock
    let store = new Store(join(dir, 'data'))
    let mon = new Monitor(loadConfig(env), store, { log: quiet, fetchImpl, now })
    await mon.tick()
    healthy = false
    clock += 1000; await mon.tick()
    clock += 1000; await mon.tick()
    assert.deepEqual(sent.map(a => [a.probe, a.kind]), [['uptime-svc', 'down']])
    assert.match(sent[0].detail, /^test vixi svc DOWN: HTTP 503/)
    let feed = buildFeed(store, { now: clock })
    const svc = feed.checks.find(c => c.id === 'svc')
    assert.equal(svc.status, 'down')
    assert.equal(feed.status, 'down')
    assert.ok(Math.abs(svc.uptime24h - 33.333) < 0.01)
    assert.equal(feed.incidents[0].endedAt, null)
    assert.equal(feed.checks.find(c => c.id === 'disk').detail, undefined, 'infra detail stays internal')
    assert.ok(buildFeed(store, { now: clock, full: true }).checks.find(c => c.id === 'disk').detail)

    // Restart: same data directory, the open incident and alert state survive.
    store.close()
    store = new Store(join(dir, 'data'))
    mon = new Monitor(loadConfig(env), store, { log: quiet, fetchImpl, now })
    healthy = true
    clock += 1000; await mon.tick()
    assert.deepEqual(sent.map(a => a.kind), ['down', 'recovered'])
    feed = buildFeed(store, { now: clock })
    assert.equal(feed.checks.find(c => c.id === 'svc').status, 'up')
    assert.ok(feed.incidents[0].endedAt)

    const server = createServer(mon, store)
    await new Promise(r => server.listen(0, '127.0.0.1', r))
    const res = await fetch(`http://127.0.0.1:${server.address().port}/status.json`)
    assert.equal(res.headers.get('access-control-allow-origin'), '*')
    assert.equal((await res.json()).version, 1)
    server.closeAllConnections()
    server.close()
    target.closeAllConnections()
    target.close()
    store.close()
  })

  it('prunes results past the retention', () => {
    const store = new Store(':memory:')
    const state = at => ({ check_id: 'a', name: 'A', grp: 'service', status: 'up', fails: 0, alerted: null, alerted_at: null, since: 0, detail: null, latency_ms: 1, checked_at: at })
    store.record({ status: 'up' }, state(0))
    store.record({ status: 'down' }, state(40 * 86_400_000))
    store.prune(30 * 86_400_000, 40 * 86_400_000)
    assert.equal(store.uptime('a', 0), 0)
  })
})
