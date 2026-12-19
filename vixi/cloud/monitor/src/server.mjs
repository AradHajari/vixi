// HTTP: `/status.json` (public through Traefik), `/status/full.json` (internal), `/healthz` (the monitor itself).
import http from 'node:http'

import { buildFeed } from './feed.mjs'

export function createServer(monitor, store) {
  return http.createServer((req, res) => {
    const path = new URL(req.url ?? '/', 'http://monitor').pathname
    if (req.method === 'OPTIONS' && path === '/status.json') {
      res.writeHead(204, { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET', 'access-control-max-age': '86400' })
      return res.end()
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { allow: 'GET, HEAD' })
      return res.end()
    }
    const send = (status, body, headers = {}) => {
      res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'x-content-type-options': 'nosniff', ...headers })
      res.end(req.method === 'HEAD' ? undefined : JSON.stringify(body))
    }
    if (path === '/status.json') {
      return send(200, buildFeed(store), { 'access-control-allow-origin': '*', 'cache-control': 'public, max-age=30' })
    }
    if (path === '/status/full.json') return send(200, buildFeed(store, { full: true }), { 'cache-control': 'no-store' })
    if (path === '/healthz') {
      // Healthy while check rounds keep completing (three intervals of slack for a slow round).
      const fresh = monitor.lastTickAt > 0 && Date.now() - monitor.lastTickAt < monitor.cfg.intervalMs * 3 + 60_000
      return send(fresh ? 200 : 503, { ok: fresh, lastRoundAt: monitor.lastTickAt ? new Date(monitor.lastTickAt).toISOString() : null })
    }
    send(404, { error: 'not_found' })
  })
}
