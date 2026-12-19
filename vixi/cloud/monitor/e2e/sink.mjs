// Test double for the monitor e2e (vixi/cloud/accounts/e2e/monitor.spec.ts), run in the monitor image
// on the edge network. It is three things at once:
//   - an alert webhook:            POST /hook                        (records body + authorization)
//   - a fake Telegram Bot API:     POST /bot<token>/sendMessage       (records token, chat_id, text)
//   - a check target:              GET /ok answers 200, or 503 after POST /control/fail (POST /control/ok undoes)
// GET /received returns everything recorded.
import http from 'node:http'

const received = []
let healthy = true

http.createServer((req, res) => {
  const chunks = []
  req.on('data', c => chunks.push(c))
  req.on('end', () => {
    const body = Buffer.concat(chunks).toString('utf8')
    const url = new URL(req.url, 'http://sink')
    const reply = (status, data) => {
      res.writeHead(status, { 'content-type': 'application/json' })
      res.end(JSON.stringify(data))
    }
    if (req.method === 'POST' && url.pathname === '/hook') {
      received.push({ channel: 'webhook', authorization: req.headers.authorization ?? null, body: JSON.parse(body) })
      return reply(200, { ok: true })
    }
    const tg = /^\/bot([^/]+)\/sendMessage$/.exec(url.pathname)
    if (req.method === 'POST' && tg) {
      const form = new URLSearchParams(body)
      received.push({ channel: 'telegram', token: tg[1], chatId: form.get('chat_id'), text: form.get('text') })
      return reply(200, { ok: true, result: { message_id: received.length } })
    }
    if (url.pathname === '/ok') return reply(healthy ? 200 : 503, { healthy })
    if (req.method === 'POST' && url.pathname === '/control/fail') { healthy = false; return reply(200, { healthy }) }
    if (req.method === 'POST' && url.pathname === '/control/ok') { healthy = true; return reply(200, { healthy }) }
    if (url.pathname === '/received') return reply(200, received)
    reply(404, { error: 'not_found' })
  })
}).listen(8080)
