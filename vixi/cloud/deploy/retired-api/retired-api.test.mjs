// The retired api.<domain> responder (nginx.conf) answers the way the old "Vixi AI" desktop app can show: runs the
// same nginx image compose.hetzner.yaml uses, read-only like in production, and reads each answer with the old app's
// own error parsing (legacy/v0.2 packages/client/src/types.ts toError). Needs Docker; skipped without it.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const CONF = fileURLToPath(new URL('./nginx.conf', import.meta.url))
const IMAGE = 'nginx:1.29-alpine'
const docker = spawnSync('docker', ['info'], { stdio: 'ignore' }).status === 0

/** The old client's reading of a failed response: `error.message` of a JSON body, else the status text. */
async function legacyToError (res) {
  let code = 'http_' + res.status
  let message = res.statusText || 'Request failed'
  try {
    const j = await res.json()
    if (typeof j.error === 'object' && j.error) { code = j.error.code ?? code; message = j.error.message ?? message } else if (typeof j.error === 'string') message = j.error
    else if (j.message) message = j.message
  } catch { /* non-JSON */ }
  return { status: res.status, code, message }
}

test('api.<domain> tells the old desktop app it is retired', { skip: !docker && 'docker not available' }, async (t) => {
  const name = `vixi-retired-api-test-${process.pid}`
  execFileSync('docker', ['run', '-d', '--rm', '--name', name, '--read-only',
    '--tmpfs', '/var/cache/nginx', '--tmpfs', '/var/run', '--tmpfs', '/tmp',
    '-v', `${CONF}:/etc/nginx/conf.d/default.conf:ro`, '-p', '127.0.0.1::8080', IMAGE], { stdio: 'pipe' })
  t.after(() => spawnSync('docker', ['rm', '-f', name], { stdio: 'ignore' }))
  const port = execFileSync('docker', ['port', name, '8080/tcp'], { encoding: 'utf8' }).trim().split(':').pop()
  const base = `http://127.0.0.1:${port}`
  let ready = false
  for (let i = 0; i < 50 && !ready; i++) {
    ready = await fetch(base + '/').then(() => true, () => false)
    if (!ready) await new Promise(r => setTimeout(r, 100))
  }
  assert.ok(ready, 'nginx did not start')

  // Start-up: the account read, the token refresh, and any other call.
  for (const [method, path] of [['GET', '/v1/me'], ['POST', '/v1/auth/refresh'], ['GET', '/v1/config'], ['DELETE', '/anything/else']]) {
    const res = await fetch(base + path, { method, headers: { authorization: 'Bearer x', 'content-type': 'application/json' }, body: method === 'POST' ? '{}' : undefined })
    assert.equal(res.headers.get('access-control-allow-origin'), '*')
    assert.match(res.headers.get('content-type'), /^application\/json/)
    const e = await legacyToError(res)
    // Not 401/403 (signs the app out) nor 426 (its own update text): the message is what the app shows.
    assert.equal(e.status, 410, `${method} ${path}`)
    assert.equal(e.code, 'app_retired')
    assert.match(e.message, /retired/)
    assert.match(e.message, /tavix\.dev\/downloads/)
    assert.doesNotMatch(e.message, /Hermes|Nous/)
  }

  const pre = await fetch(base + '/v1/me', { method: 'OPTIONS', headers: { origin: 'tauri://localhost', 'access-control-request-method': 'GET', 'access-control-request-headers': 'authorization' } })
  assert.equal(pre.status, 204)
  assert.equal(pre.headers.get('access-control-allow-origin'), '*')
  assert.match(pre.headers.get('access-control-allow-headers'), /authorization/)
})
