// Alert state per check, and delivery through the host's alert hook: the same file and message shapes
// as vixi/cloud/deploy/backup/vixi-pg-backup `alert()` (TELEGRAM_BOT_TOKEN + TELEGRAM_CHAT_ID, and/or
// ALERT_WEBHOOK_URL (+ ALERT_WEBHOOK_TOKEN) receiving JSON {probe, kind, detail}).
import { readFileSync } from 'node:fs'

/**
 * The next state of one check after a result, and the alert to send (if any).
 * A failing result counts toward `failThreshold` consecutive failures before the check reads
 * degraded/down and alerts; a change of severity alerts again; a check still failing re-alerts every
 * `realertMs`; the first good result after an alert sends "recovered". Below the threshold the check
 * keeps its previous status, so one dropped probe does not flap the status page.
 */
export function transition(prev, result, { now, failThreshold, realertMs }) {
  const before = prev ?? { status: 'up', fails: 0, alerted: null, alerted_at: null, since: now }
  const next = { status: before.status, fails: before.fails, alerted: before.alerted, alerted_at: before.alerted_at, since: before.since }
  let alert = null
  if (result.status === 'up') {
    next.fails = 0
    next.status = 'up'
    if (before.alerted) {
      alert = { kind: 'recovered' }
      next.alerted = null
      next.alerted_at = null
    }
  } else {
    next.fails = before.fails + 1
    if (next.fails >= failThreshold) {
      next.status = result.status
      if (before.alerted !== result.status) {
        alert = { kind: 'down' }
        next.alerted = result.status
        next.alerted_at = now
      } else if (now - (before.alerted_at ?? 0) >= realertMs) {
        alert = { kind: 'down', reminder: true }
        next.alerted_at = now
      }
    }
  }
  if (next.status !== before.status || !prev) next.since = now
  return { next, alert }
}

/** KEY=value lines (shell-style: comments, blank lines, `export `, single or double quotes). */
export function parseEnvFile(text) {
  const out = {}
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim().replace(/^export\s+/, '')
    if (!line || line.startsWith('#')) continue
    const eq = line.indexOf('=')
    if (eq <= 0) continue
    let value = line.slice(eq + 1).trim()
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1)
    out[line.slice(0, eq).trim()] = value
  }
  return out
}

/** The channels from the alerts file, read on every alert so an edited file applies without a restart. */
export function readChannels(path, read = readFileSync) {
  if (!path) return {}
  try {
    const vars = parseEnvFile(read(path, 'utf8'))
    return {
      webhookUrl: vars.ALERT_WEBHOOK_URL || vars.UPTIME_ALERT_URL || null,
      webhookToken: vars.ALERT_WEBHOOK_TOKEN || vars.UPTIME_ALERT_TOKEN || null,
      telegramToken: vars.TELEGRAM_BOT_TOKEN || null,
      telegramChatId: vars.TELEGRAM_CHAT_ID || null,
      telegramApiUrl: vars.TELEGRAM_API_URL || null
    }
  } catch {
    return { unreadable: true }
  }
}

export function alertMessage(host, state, result, alert) {
  const label = alert.kind === 'recovered' ? 'ok again' : state.status === 'degraded' ? 'DEGRADED' : 'DOWN'
  const still = alert.reminder ? ' (still)' : ''
  return `${host} vixi ${state.name} ${label}${still}: ${result.detail ?? ''}`.trim()
}

/** Send one alert to every configured channel. Returns the channels that accepted it; never throws. */
export async function sendAlert({ kind, probe, message }, channels, { telegramApiUrl, fetchImpl = fetch, log = console } = {}) {
  const delivered = []
  if (channels.webhookUrl) {
    try {
      const res = await fetchImpl(channels.webhookUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...(channels.webhookToken ? { authorization: `Bearer ${channels.webhookToken}` } : {}) },
        body: JSON.stringify({ probe, kind, detail: message }),
        signal: AbortSignal.timeout(10_000)
      })
      await res.body?.cancel()
      if (res.ok) delivered.push('webhook')
      else log.warn(`alert webhook answered ${res.status}`)
    } catch (err) {
      log.warn(`alert webhook post failed: ${err?.message ?? err}`)
    }
  }
  if (channels.telegramToken && channels.telegramChatId) {
    const base = (channels.telegramApiUrl || telegramApiUrl || 'https://api.telegram.org').replace(/\/+$/, '')
    try {
      const res = await fetchImpl(`${base}/bot${channels.telegramToken}/sendMessage`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ chat_id: channels.telegramChatId, text: `${kind === 'down' ? 'FAILED' : 'OK'}: ${message}` }),
        signal: AbortSignal.timeout(10_000)
      })
      await res.body?.cancel()
      if (res.ok) delivered.push('telegram')
      else log.warn(`telegram answered ${res.status}`)
    } catch (err) {
      // The URL holds the bot token: log the error message only.
      log.warn(`telegram post failed: ${err?.name ?? 'error'}`)
    }
  }
  return delivered
}
