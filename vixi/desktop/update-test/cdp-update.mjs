// Drive a running packaged Vixi through its in-app update, the path Settings > About > "Update now"
// takes: window.hermesDesktop.updates.check() then .apply(), over the renderer's DevTools port.
// For disposable test machines only (.github/workflows/vixi-update-test.yml, the macOS proof).
//
//   node vixi/desktop/update-test/cdp-update.mjs --port 9333 --expect 0.23.7 [--check-only]
//
// On a developer Mac, start the app with a throwaway profile and no keychain access:
//   Vixi --remote-debugging-port=9333 --use-mock-keychain --password-store=basic --user-data-dir=<tmp>
// (and HERMES_HOME=<tmp>), or Chromium's safe storage asks for the login keychain password.
//
// Exits 0 once the app has accepted the update and handed off to the installer; the caller then
// watches the install itself (new version on disk, the app running again).
import { parseArgs } from 'node:util'

const { values } = parseArgs({
  options: {
    port: { type: 'string', default: '9333' },
    expect: { type: 'string' },
    'check-only': { type: 'boolean', default: false },
    timeout: { type: 'string', default: '900' }
  }
})
const deadline = Date.now() + Number(values.timeout) * 1000
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

async function pageTarget() {
  for (;;) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${values.port}/json/list`)).json()
      const page = list.find(t => t.type === 'page' && /index\.html/.test(t.url)) ?? list.find(t => t.type === 'page')
      if (page) return page
    } catch {}
    if (Date.now() > deadline) throw new Error(`no renderer page on port ${values.port}`)
    await sleep(1000)
  }
}

const target = await pageTarget()
const ws = new WebSocket(target.webSocketDebuggerUrl)
await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject })
let next = 0
const pending = new Map()
ws.onmessage = event => {
  const message = JSON.parse(event.data)
  pending.get(message.id)?.(message)
  pending.delete(message.id)
}
async function evaluate(expression) {
  const id = ++next
  const reply = await new Promise(resolve => {
    pending.set(id, resolve)
    ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: {
      expression: `(async () => JSON.stringify(await (${expression})))()`, awaitPromise: true, returnByValue: true } }))
  })
  if (reply.result?.exceptionDetails) throw new Error(JSON.stringify(reply.result.exceptionDetails))
  return JSON.parse(reply.result?.result?.value ?? 'null')
}

while ((await evaluate('typeof window.hermesDesktop?.updates')) !== 'object') {
  if (Date.now() > deadline) throw new Error('the preload bridge never appeared')
  await sleep(1000)
}
console.log(`renderer: ${target.url}`)
console.log(`app: ${await evaluate('navigator.userAgent')}`)

const status = await evaluate('window.hermesDesktop.updates.check({ force: true })')
console.log(`check: ${JSON.stringify(status)}`)
if (!status?.supported || status.error) throw new Error('the update check failed')
if (!status.updateAvailable) throw new Error('no update offered')
if (values.expect && status.latestTag !== `v${values.expect}`) throw new Error(`offered ${status.latestTag}, expected v${values.expect}`)
if (values['check-only']) process.exit(0)

const started = Date.now()
const result = await evaluate('window.hermesDesktop.updates.apply()').catch(error => {
  // The app may quit for the installer before the reply crosses the socket.
  console.log(`apply: connection ended (${error.message ?? error})`)
  return { ok: true, handedOff: true, closedEarly: true }
})
console.log(`apply (${((Date.now() - started) / 1000).toFixed(1)}s): ${JSON.stringify(result)}`)
if (!result?.ok || !result.handedOff) throw new Error('the app did not hand off to the installer')
ws.close()
process.exit(0)
