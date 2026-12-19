// Network probes: one HTTP(S) request, and a TLS handshake that reads the server certificate's expiry.
// `resolveVia` connects to another host's address while keeping the URL's name for SNI, Host and
// certificate checks (curl --connect-to): in local dev every *.localhost name goes to Traefik.
import dns from 'node:dns'
import http from 'node:http'
import https from 'node:https'
import tls from 'node:tls'

function lookupVia(resolveVia) {
  if (!resolveVia) return undefined
  return (_hostname, options, callback) => dns.lookup(resolveVia, options, callback)
}

/** GET `url`; resolves `{ status, latencyMs, contentType, body }` (body capped at 64 KB) or rejects on a network error. */
export function httpGet(url, { timeoutMs, resolveVia = null } = {}) {
  const target = new URL(url)
  const lib = target.protocol === 'https:' ? https : http
  const started = performance.now()
  return new Promise((resolve, reject) => {
    const req = lib.request(target, {
      method: 'GET',
      headers: { 'user-agent': 'vixi-monitor/1', accept: 'application/json, */*' },
      lookup: lookupVia(resolveVia),
      agent: false,
      timeout: timeoutMs
    }, res => {
      const chunks = []
      let size = 0
      res.on('data', chunk => {
        if (size < 65536) chunks.push(chunk)
        size += chunk.length
      })
      res.on('end', () => resolve({
        status: res.statusCode ?? 0,
        latencyMs: Math.round(performance.now() - started),
        contentType: String(res.headers['content-type'] ?? ''),
        body: Buffer.concat(chunks).toString('utf8').slice(0, 65536)
      }))
      res.on('error', reject)
    })
    req.on('timeout', () => req.destroy(new Error(`timed out after ${timeoutMs} ms`)))
    req.on('error', reject)
    req.end()
  })
}

/** The leaf certificate `host:port` serves for `host`: `{ validTo: Date, subject, issuer }`. Never trusts or rejects it: expiry only. */
export function peerCertificate(host, port, { timeoutMs, resolveVia = null } = {}) {
  return new Promise((resolve, reject) => {
    const socket = tls.connect({ host, port, servername: host, rejectUnauthorized: false, lookup: lookupVia(resolveVia), timeout: timeoutMs }, () => {
      const cert = socket.getPeerCertificate()
      socket.end()
      if (!cert || !cert.valid_to) return reject(new Error('no certificate'))
      resolve({ validTo: new Date(cert.valid_to), subject: cert.subject?.CN ?? '', issuer: cert.issuer?.CN ?? cert.issuer?.O ?? '' })
    })
    socket.on('timeout', () => socket.destroy(new Error(`timed out after ${timeoutMs} ms`)))
    socket.on('error', reject)
  })
}
