#!/usr/bin/env node
// Local stand-in for the Vixi cloud (vixi/CONTRACT.md), for developing and screenshotting the
// mobile app without the real accounts service and edge. One port, routed by Host header:
//
//   app.<base>             accounts host: OIDC provider (authorization code + PKCE), Vixi API
//   <slug>.agents.<base>   a placeholder agent web app behind the agent's own OIDC sign-in
//
// Default base is localhost:8787, so http://app.localhost:8787 and
// http://demo.agents.localhost:8787. Both resolve to 127.0.0.1 on macOS and in the iOS Simulator.
// Android's native resolver does not, so for the emulator run with MOCK_BASE=10.0.2.2.nip.io and
// build the app with VIXI_BASE_DOMAIN=10.0.2.2.nip.io:8787 (10.0.2.2 is the host, seen from the
// emulator; nip.io answers any a.b.c.d.nip.io name with a.b.c.d).
//
// Control endpoints for tests and screenshots (any host):
//   GET  /__mock/state                    current scenario, devices, sessions
//   POST /__mock/scenario?agent=<status>  running | sleeping | provisioning | none
//   POST /__mock/reset                    forget sessions, devices and approvals
//   GET  /__mock/approvals                every approval request, with its decision and outcome
//   GET  /__mock/approvals/<id>/push      the APNs payload for one (fresh action token), for simctl push
//
// Env: PORT (8787), MOCK_BASE (localhost), MOCK_AGENT (running), MOCK_SLUG (demo),
//      MOCK_TOKEN_TTL seconds (3600), MOCK_WAKE_SECONDS (4), MOCK_PROVISION_SECONDS (8),
//      MOCK_KEEP_SESSIONS (0; 1 accepts refresh tokens from an earlier run), MOCK_PLAN (free), MOCK_IAP (on: both stores sell; off: GET /api/me/store says neither does)

import { createHash, randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import { approvalRoutes, mockApprovalControl, resetApprovals, userApprovalRoutes } from './approvals.mjs'

const PORT = Number(process.env.PORT ?? 8787)
const BASE = process.env.MOCK_BASE ?? 'localhost'
const SLUG = process.env.MOCK_SLUG ?? 'demo'
const TOKEN_TTL = Number(process.env.MOCK_TOKEN_TTL ?? 3600)
const WAKE_SECONDS = Number(process.env.MOCK_WAKE_SECONDS ?? 4)
const PROVISION_SECONDS = Number(process.env.MOCK_PROVISION_SECONDS ?? 8)

const portSuffix = PORT === 80 ? '' : `:${PORT}`
const APP_HOST = `app.${BASE}`
const AGENT_HOST = `${SLUG}.agents.${BASE}`
const APP = `http://${APP_HOST}${portSuffix}`
const AGENT = `http://${AGENT_HOST}${portSuffix}`
const USER = { id: 'user_mock_1', email: 'arad@example.com', name: 'Arad', plan: process.env.MOCK_PLAN ?? 'free', createdAt: '2026-12-01T00:00:00Z' }
const IAP = (process.env.MOCK_IAP ?? 'on') !== 'off'
const STORE_PRODUCTS = ['plus', 'pro'].flatMap((plan) => [
  { id: `vixi_${plan}_monthly`, plan, interval: 'month' },
  { id: `vixi_${plan}_yearly`, plan, interval: 'year' },
])
// In-app purchases the mock "verified" (it trusts any signed transaction or purchase token).
const store = { billedBy: 'none', purchases: [] }

const state = {
  agent: process.env.MOCK_AGENT ?? 'running', // running | sleeping | provisioning | none
  readyAt: 0, // when a waking/provisioning agent becomes running (epoch ms)
  codes: new Map(), // code -> { clientId, redirectUri, challenge, user }
  accessTokens: new Map(), // token -> expiresAt
  refreshTokens: new Set(),
  appSessions: new Set(), // accounts-host browser sessions (cookie)
  agentSessions: new Set(), // agent browser sessions (cookie)
  webSessionTokens: new Map(), // one-time token -> next url
  devices: new Map(), // id -> { platform, token, deviceName }
  log: [],
}

const token = (n = 24) => randomBytes(n).toString('base64url')
const now = () => Date.now()

function setScenario(agent) {
  state.agent = agent
  state.readyAt = agent === 'provisioning' ? now() + PROVISION_SECONDS * 1000 : 0
}
setScenario(state.agent)

function agentStatus() {
  if ((state.agent === 'waking' || state.agent === 'provisioning') && state.readyAt && now() >= state.readyAt) {
    state.agent = 'running'
  }
  if (state.agent === 'waking') return 'sleeping'
  return state.agent
}

// ---- helpers --------------------------------------------------------------------------------

function cookies(req) {
  const out = {}
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const i = part.indexOf('=')
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim())
  }
  return out
}

function send(res, status, body, headers = {}) {
  const isJson = typeof body === 'object' && body !== null
  res.writeHead(status, {
    'Content-Type': isJson ? 'application/json' : 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    ...headers,
  })
  res.end(isJson ? JSON.stringify(body) : body)
}

const redirect = (res, location, headers = {}) => send(res, 302, '', { Location: location, ...headers })

async function readBody(req) {
  const chunks = []
  for await (const c of req) chunks.push(c)
  const raw = Buffer.concat(chunks).toString('utf8')
  const type = req.headers['content-type'] ?? ''
  if (type.includes('application/json')) return raw ? JSON.parse(raw) : {}
  if (type.includes('application/x-www-form-urlencoded')) return Object.fromEntries(new URLSearchParams(raw))
  return {}
}

function bearer(req) {
  const m = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')
  if (!m) return false
  const exp = state.accessTokens.get(m[1])
  return exp !== undefined && exp > now()
}

const s256 = (v) => createHash('sha256').update(v).digest('base64url')
const escape = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)

function page(title, body, extraHead = '') {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, interactive-widget=resizes-content">
<title>${escape(title)}</title>${extraHead}
<style>
  :root{color-scheme:light dark;--ink:#0B0B10;--paper:#fff;--mist:#F5F5F7;--line:#E6E6EB;--muted:#6E6E73;--accent:#5B4FF5}
  @media (prefers-color-scheme:dark){:root{--ink:#F5F5F7;--paper:#000;--mist:#0F0F13;--line:#26262E;--muted:#A1A1AA;--accent:#9D90FF}}
  body{margin:0;font:16px/1.5 -apple-system,system-ui,sans-serif;background:var(--paper);color:var(--ink)}
  main{max-width:520px;margin:0 auto;padding:24px}
  input,button,textarea{font:inherit}
  input{width:100%;box-sizing:border-box;padding:14px 16px;border:1px solid var(--line);border-radius:14px;background:var(--mist);color:var(--ink)}
  button{border:0;border-radius:999px;padding:14px 22px;background:var(--ink);color:var(--paper);font-weight:500;width:100%}
  .muted{color:var(--muted)} a{color:var(--accent)}
</style></head><body>${body}</body></html>`
}
// (Colours above mirror vixi/brand/tokens.json; this page is a dev mock, not shipped.)

// ---- accounts host --------------------------------------------------------------------------

function discovery() {
  return {
    issuer: APP,
    authorization_endpoint: `${APP}/api/auth/oauth2/authorize`,
    token_endpoint: `${APP}/api/auth/oauth2/token`,
    revocation_endpoint: `${APP}/api/auth/oauth2/revoke`,
    response_types_supported: ['code'],
    code_challenge_methods_supported: ['S256'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
  }
}

const CLIENTS = {
  'vixi-mobile': (uri) => uri === 'vixi://auth/callback',
  'vixi-agent': (uri) => uri.startsWith(`http://`) && new URL(uri).hostname.endsWith(`.agents.${BASE}`),
}

function issueCode(res, q) {
  const code = token()
  state.codes.set(code, {
    clientId: q.get('client_id'),
    redirectUri: q.get('redirect_uri'),
    challenge: q.get('code_challenge'),
    expires: now() + 60_000,
  })
  const target = new URL(q.get('redirect_uri'))
  target.searchParams.set('code', code)
  if (q.get('state')) target.searchParams.set('state', q.get('state'))
  return redirect(res, target.toString())
}

function signInPage(q, error = '') {
  const create = q.get('prompt') === 'create'
  return page(
    create ? 'Create your Vixi AI account' : 'Sign in to Vixi AI',
    `<main style="padding-top:48px">
      <h1 style="font-size:28px;letter-spacing:-0.03em;margin:0 0 8px">${create ? 'Create your account' : 'Sign in to Vixi AI'}</h1>
      <p class="muted" style="margin:0 0 24px">Mock accounts service. Any email works.</p>
      ${error ? `<p style="color:#E5484D">${escape(error)}</p>` : ''}
      <form method="post" action="/api/auth/sign-in">
        <input type="hidden" name="query" value="${escape(q.toString())}">
        <label class="muted" for="email">Email</label>
        <input id="email" name="email" type="email" value="${escape(USER.email)}" autocomplete="username" style="margin:6px 0 18px">
        <button id="continue" type="submit">Continue</button>
      </form>
    </main>`,
  )
}

async function accounts(req, res, url) {
  const c = cookies(req)
  const q = url.searchParams
  const p = url.pathname
  const signedIn = state.appSessions.has(c.vixi_session)

  if (p === '/.well-known/openid-configuration') return send(res, 200, discovery())

  if (p === '/api/auth/oauth2/authorize') {
    const client = CLIENTS[q.get('client_id')]
    if (!client || !client(q.get('redirect_uri') ?? '')) return send(res, 400, { error: 'invalid_client' })
    if (q.get('client_id') === 'vixi-mobile' && q.get('code_challenge_method') !== 'S256') {
      return send(res, 400, { error: 'invalid_request', error_description: 'PKCE S256 required' })
    }
    if (signedIn && q.get('prompt') !== 'login' && q.get('prompt') !== 'create') return issueCode(res, q)
    if (q.get('client_id') === 'vixi-agent') {
      // In a browser this is where the sign-in form would be. The app never shows it in its
      // WebView: its shell script sends the user back to native sign-in.
      return redirect(res, `/sign-in?return=${encodeURIComponent(url.pathname + url.search)}`)
    }
    return send(res, 200, signInPage(q))
  }

  if (p === '/api/auth/sign-in' && req.method === 'POST') {
    const body = await readBody(req)
    const query = new URLSearchParams(body.query ?? '')
    if (!body.email) return send(res, 200, signInPage(query, 'Enter your email.'))
    const session = token()
    state.appSessions.add(session)
    res.setHeader('Set-Cookie', `vixi_session=${session}; Path=/; HttpOnly; SameSite=Lax`)
    return issueCode(res, query)
  }

  if (p === '/sign-in') {
    return send(res, 200, signInPage(new URLSearchParams({ client_id: 'browser' })))
  }

  if (p === '/api/auth/oauth2/token' && req.method === 'POST') {
    const body = await readBody(req)
    if (body.grant_type === 'authorization_code') {
      const entry = state.codes.get(body.code)
      state.codes.delete(body.code)
      if (!entry || entry.expires < now() || entry.redirectUri !== body.redirect_uri || entry.clientId !== body.client_id) {
        return send(res, 400, { error: 'invalid_grant' })
      }
      if (entry.challenge && s256(body.code_verifier ?? '') !== entry.challenge) {
        return send(res, 400, { error: 'invalid_grant', error_description: 'PKCE verification failed' })
      }
    } else if (body.grant_type === 'refresh_token') {
      // MOCK_KEEP_SESSIONS=1 accepts refresh tokens from an earlier mock run, so a signed-in
      // Simulator or emulator stays signed in across mock restarts (scripted checks).
      const known = state.refreshTokens.delete(body.refresh_token)
      if (!known && !(process.env.MOCK_KEEP_SESSIONS === '1' && body.refresh_token)) return send(res, 400, { error: 'invalid_grant' })
    } else {
      return send(res, 400, { error: 'unsupported_grant_type' })
    }
    const access = token()
    const refresh = token()
    state.accessTokens.set(access, now() + TOKEN_TTL * 1000)
    state.refreshTokens.add(refresh)
    return send(res, 200, { access_token: access, refresh_token: refresh, token_type: 'Bearer', expires_in: TOKEN_TTL, id_token: token() })
  }

  if (p === '/api/auth/oauth2/revoke' && req.method === 'POST') {
    const body = await readBody(req)
    state.refreshTokens.delete(body.token)
    return send(res, 200, {})
  }

  if (p === '/api/me/web-session/redeem') {
    const next = state.webSessionTokens.get(q.get('token'))
    state.webSessionTokens.delete(q.get('token'))
    if (!next) return send(res, 400, page('Expired', '<main><h1>Link expired</h1></main>'))
    const session = token()
    state.appSessions.add(session)
    return redirect(res, next, { 'Set-Cookie': `vixi_session=${session}; Path=/; HttpOnly; SameSite=Lax` })
  }

  if (p === '/account') {
    return send(res, 200, page('Account', `<main><h1>Your account</h1><p class="muted">Plan: ${USER.plan}. (Mock page.)</p></main>`))
  }

  // ---- Phone approvals: agent token and notification action token routes (approvals.mjs) ----
  const helpers = { send, readBody, bearer }
  if (await approvalRoutes(req, res, p, q, helpers)) return

  // ---- Vixi API (bearer) ----
  if (p.startsWith('/api/')) {
    if (!bearer(req)) return send(res, 401, { error: 'unauthorized' })
    if (await userApprovalRoutes(req, res, p, helpers)) return

    if (p === '/api/me' && req.method === 'GET') return send(res, 200, USER)

    // In-app purchases (vixi/CONTRACT.md "In-app purchases"). The real server verifies with Apple
    // or Google; the mock takes the product from the request (Google) or the JWS payload (Apple).
    if (p === '/api/me/store' && req.method === 'GET') {
      return send(res, 200, {
        apple: IAP, google: IAP, accountToken: '6f1c2b1e-8a5d-4c3e-9b7a-0d2e4f6a8c10', products: STORE_PRODUCTS,
        plan: USER.plan, billedBy: USER.plan === 'free' ? 'none' : store.billedBy === 'none' ? 'stripe' : store.billedBy,
        status: USER.plan === 'free' ? null : 'active', renews: USER.plan === 'free' ? null : '2027-01-06T00:00:00Z',
      })
    }
    if ((p === '/api/billing/apple/transactions' || p === '/api/billing/google/purchases') && req.method === 'POST') {
      if (!IAP) return send(res, 503, { error: 'store_disabled', message: 'In-app purchases are off.' })
      const body = await readBody(req)
      let productId = body.productId
      if (p.includes('apple')) {
        try {
          productId = JSON.parse(Buffer.from(String(body.signedTransaction).split('.')[1], 'base64url').toString()).productId
        } catch {
          return send(res, 400, { error: 'invalid_transaction', message: 'Not a signed transaction.' })
        }
      }
      const product = STORE_PRODUCTS.find((x) => x.id === productId)
      if (!product) return send(res, 400, { error: 'unknown_product', message: 'Not a Vixi plan.' })
      USER.plan = product.plan
      store.billedBy = p.includes('apple') ? 'apple' : 'google'
      store.purchases.push({ store: store.billedBy, productId, at: new Date().toISOString() })
      return send(res, 200, { plan: USER.plan })
    }

    if (p === '/api/me/agent' && req.method === 'GET') {
      const status = agentStatus()
      return send(res, 200, { url: status === 'none' ? null : `${AGENT}/`, status, plan: status === 'none' ? null : USER.plan })
    }

    if (p === '/api/me/agent/wake' && req.method === 'POST') {
      if (state.agent === 'sleeping') {
        state.agent = 'waking'
        state.readyAt = now() + WAKE_SECONDS * 1000
      }
      const status = agentStatus()
      if (status === 'running') return send(res, 200, { url: `${AGENT}/`, status })
      return send(res, 202, { status }, { 'Retry-After': '2' })
    }

    if (p === '/api/me/web-session' && req.method === 'POST') {
      const body = await readBody(req)
      const next = typeof body.next === 'string' ? body.next : `${AGENT}/`
      const host = new URL(next).hostname
      if (host !== APP_HOST && !host.endsWith(`.agents.${BASE}`)) return send(res, 400, { error: 'invalid_next' })
      const t = token()
      state.webSessionTokens.set(t, next)
      return send(res, 200, { url: `${APP}/api/me/web-session/redeem?token=${t}` })
    }

    if (p === '/api/push/register' && req.method === 'POST') {
      const body = await readBody(req)
      if (!['ios', 'android', 'web'].includes(body.platform) || !body.token) return send(res, 400, { error: 'invalid' })
      for (const [id, d] of state.devices) if (d.token === body.token) state.devices.delete(id)
      const id = `dev_${token(6)}`
      state.devices.set(id, { platform: body.platform, token: body.token, deviceName: body.deviceName })
      return send(res, 200, { id })
    }

    const del = /^\/api\/push\/register\/([^/]+)$/.exec(p)
    if (del && req.method === 'DELETE') {
      state.devices.delete(decodeURIComponent(del[1]))
      return send(res, 200, {})
    }
  }

  return send(res, 404, { error: 'not_found' })
}

// ---- agent host -----------------------------------------------------------------------------

function agentPage(url) {
  const path = escape(url.pathname + url.search)
  return page(
    'Vixi',
    `<main style="display:flex;flex-direction:column;min-height:100vh;box-sizing:border-box;padding:16px">
      <header style="display:flex;align-items:center;justify-content:space-between;padding:4px 0 12px;border-bottom:1px solid var(--line)">
        <strong style="font-size:18px;letter-spacing:-0.02em">Vixi</strong>
        <span class="muted" style="font-size:13px">Mock agent · ${escape(AGENT_HOST)}</span>
      </header>
      <section style="flex:1;padding:20px 0;display:flex;flex-direction:column;gap:12px">
        <div style="align-self:flex-end;background:var(--mist);border-radius:18px;padding:10px 14px;max-width:80%">What's on my calendar tomorrow?</div>
        <div style="max-width:90%">You have two meetings tomorrow: a design review at 10:00 and lunch with Sam at 12:30. Want me to move the design review to the afternoon?</div>
        <div class="muted" style="font-size:13px;margin-top:8px">This placeholder stands in for the upstream web app.</div>
        <dl style="font-size:13px;display:grid;grid-template-columns:auto 1fr;gap:4px 12px;margin:8px 0 0">
          <dt class="muted">Page</dt><dd id="path" style="margin:0">${path}</dd>
          <dt class="muted">Route</dt><dd id="route" style="margin:0">#/</dd>
          <dt class="muted">Attached</dt><dd id="files" style="margin:0">none</dd>
          <dt class="muted">Native shell</dt><dd id="native" style="margin:0">checking…</dd>
        </dl>
        <p style="font-size:14px;margin:4px 0 0"><a href="/sessions/42">Open a chat</a> · <a href="https://example.com/">External link</a></p>
        <div id="sent" style="display:flex;flex-direction:column;gap:8px"></div>
      </section>
      <div style="border:1px solid var(--line);border-radius:22px;padding:6px 6px 6px 14px;display:flex;gap:8px;align-items:flex-end">
        <textarea data-slot="composer-rich-input" rows="1" placeholder="Ask Vixi" style="flex:1;border:0;resize:none;background:transparent;color:var(--ink);padding:8px 0;outline:none"></textarea>
        <button id="send" style="width:auto;padding:10px 16px">Send</button>
      </div>
    </main>
    <script src="/__agent.js"></script>`,
  )
}

const AGENT_JS = `
  setTimeout(function () {
    var el = document.getElementById('native');
    var n = window.VixiNative;
    el.textContent = n ? 'connected (' + n.platform + ')' : (window.Capacitor ? 'bridge only' : 'not detected');
  }, 300);
  // Like the web app: a hash route (#/ is a new chat), Enter sends, dropped files attach.
  var route = document.getElementById('route');
  var showRoute = function () { route.textContent = location.hash || '#/'; };
  window.addEventListener('hashchange', showRoute);
  showRoute();
  var box = document.querySelector('[data-slot="composer-rich-input"]');
  var files = document.getElementById('files');
  var attached = [];
  var sendNow = function () {
    if (!box.value.trim() && !attached.length) return;
    var bubble = document.createElement('div');
    bubble.className = 'sent';
    bubble.style.cssText = 'align-self:flex-end;background:var(--mist);border-radius:18px;padding:10px 14px;max-width:80%';
    bubble.textContent = box.value + (attached.length ? ' [' + attached.join(', ') + ']' : '');
    document.getElementById('sent').appendChild(bubble);
    box.value = '';
    attached = [];
    files.textContent = 'none';
  };
  box.addEventListener('keydown', function (e) {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendNow(); }
  });
  document.getElementById('send').addEventListener('click', sendNow);
  box.addEventListener('drop', function (e) {
    e.preventDefault();
    var list = (e.dataTransfer && e.dataTransfer.files) || [];
    for (var i = 0; i < list.length; i++) attached.push(list[i].name + ' (' + Math.round(list[i].size / 1024) + ' KB)');
    files.textContent = attached.join(', ') || 'none';
  });
`

function agent(req, res, url) {
  const c = cookies(req)
  if (url.pathname === '/__agent.js') return send(res, 200, AGENT_JS, { 'Content-Type': 'text/javascript' })
  if (url.pathname === '/auth/callback') {
    const entry = state.codes.get(url.searchParams.get('code'))
    state.codes.delete(url.searchParams.get('code'))
    if (!entry || entry.clientId !== 'vixi-agent') return send(res, 400, page('Error', '<main>Sign-in failed</main>'))
    const session = token()
    state.agentSessions.add(session)
    const back = url.searchParams.get('state') || '/'
    return redirect(res, back.startsWith('/') ? back : '/', { 'Set-Cookie': `agent_session=${session}; Path=/; HttpOnly; SameSite=Lax` })
  }
  if (agentStatus() !== 'running') return send(res, 503, page('Starting', '<main><h1>Vixi is starting…</h1></main>'))
  if (!state.agentSessions.has(c.agent_session)) {
    // Upstream's gateway does an OIDC round trip with the accounts host here.
    const authorize = new URL(`${APP}/api/auth/oauth2/authorize`)
    authorize.searchParams.set('client_id', 'vixi-agent')
    authorize.searchParams.set('redirect_uri', `http://${req.headers.host}/auth/callback`)
    authorize.searchParams.set('response_type', 'code')
    authorize.searchParams.set('state', url.pathname + url.search)
    return redirect(res, authorize.toString())
  }
  return send(res, 200, agentPage(url))
}

// ---- server ---------------------------------------------------------------------------------

const server = createServer(async (req, res) => {
  const host = (req.headers.host ?? '').replace(/:\d+$/, '').toLowerCase()
  const url = new URL(req.url ?? '/', `http://${req.headers.host}`)
  state.log.push(`${new Date().toISOString()} ${req.method} ${host}${url.pathname}`)
  if (state.log.length > 200) state.log.shift()
  console.log(`${req.method} ${host}${url.pathname}${url.search ? '?…' : ''}`)
  try {
    if (url.pathname === '/__mock/state') {
      return send(res, 200, {
        agent: agentStatus(),
        devices: [...state.devices].map(([id, d]) => ({ id, ...d })),
        appSessions: state.appSessions.size,
        plan: USER.plan,
        store,
        agentSessions: state.agentSessions.size,
        log: state.log.slice(-40),
      })
    }
    if (url.pathname === '/__mock/scenario' && req.method === 'POST') {
      const agentParam = url.searchParams.get('agent')
      if (!['running', 'sleeping', 'provisioning', 'none'].includes(agentParam)) return send(res, 400, { error: 'agent=?' })
      setScenario(agentParam)
      return send(res, 200, { agent: agentStatus() })
    }
    if (mockApprovalControl(req, res, url.pathname, { send })) return
    if (url.pathname === '/__mock/reset' && req.method === 'POST') {
      resetApprovals()
      for (const key of ['codes', 'accessTokens', 'webSessionTokens', 'devices']) state[key].clear()
      for (const key of ['refreshTokens', 'appSessions', 'agentSessions']) state[key].clear()
      USER.plan = process.env.MOCK_PLAN ?? 'free'
      Object.assign(store, { billedBy: 'none', purchases: [] })
      return send(res, 200, { ok: true })
    }
    if (host === APP_HOST) return await accounts(req, res, url)
    if (host.endsWith(`.agents.${BASE}`)) return agent(req, res, url)
    return send(res, 404, page('Vixi mock', `<main><p>Unknown host ${escape(host)}. Use ${APP} or ${AGENT}.</p></main>`))
  } catch (e) {
    console.error(e)
    return send(res, 500, { error: 'mock_error', detail: String(e) })
  }
})

server.listen(PORT, () => {
  console.log(`Vixi mock cloud on port ${PORT}`)
  console.log(`  accounts: ${APP}`)
  console.log(`  agent:    ${AGENT}  (scenario: ${state.agent})`)
})
