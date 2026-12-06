// Phone approvals in the mock cloud (vixi/CONTRACT.md "Phone approvals"): the agent side
// (`/api/internal/approvals*`, any `Bearer vxi_…`), the app side (`/api/approvals*` with the user's
// bearer, or a notification's action token) and quiet hours. Same rules as the accounts service:
// a notification may approve only a short, complete, normal-risk command; a high-risk approval needs
// `confirmed`; the first answer wins (409), an expired one is 410, a spent token is 401.
//
// No push service here: `GET /__mock/approvals/<id>/push` returns the APNs payload (with a fresh
// single-use action token) to deliver with `xcrun simctl push <device> dev.tavix.vixi <file>`.

import { randomBytes, randomUUID } from 'node:crypto'

const NOTIFICATION_BODY_MAX = 240
const CATEGORY = { approve: 'VIXI_APPROVAL', review: 'VIXI_APPROVAL_REVIEW', question: 'VIXI_QUESTION' }

const approvals = new Map() // id -> row
const tokens = new Map() // action token -> approval id
const waiters = new Set()
let quietHours = { enabled: false, start: '22:00', end: '07:00', includeApprovals: false, timeZone: 'UTC' }

const now = () => Date.now()

function view(a) {
  return {
    id: a.id,
    kind: a.kind,
    title: a.title,
    body: a.body,
    detail: a.detail,
    choices: a.choices,
    risk: a.risk,
    complete: a.complete,
    agent: a.agent,
    url: a.url,
    status: a.status,
    createdAt: a.createdAt,
    expiresAt: new Date(a.expiresAt).toISOString(),
  }
}

function expire() {
  for (const a of approvals.values()) if (a.status === 'pending' && a.expiresAt <= now()) a.status = 'expired'
}

function pending() {
  expire()
  return [...approvals.values()].filter((a) => a.status === 'pending').sort((x, y) => x.createdAt.localeCompare(y.createdAt))
}

const approvable = (a) => a.kind === 'approval' && a.risk === 'normal' && a.complete && a.body.length <= NOTIFICATION_BODY_MAX
const categoryFor = (a) => (a.kind === 'question' ? CATEGORY.question : approvable(a) ? CATEGORY.approve : CATEGORY.review)

/** The APNs payload the accounts service would send to one device. */
export function pushPayload(id) {
  const a = approvals.get(id)
  if (!a) return null
  const actionToken = `vat_${randomBytes(24).toString('base64url')}`
  tokens.set(actionToken, id)
  return {
    aps: {
      alert: { title: a.title, body: `${a.agent.label}: ${a.body.slice(0, NOTIFICATION_BODY_MAX)}` },
      category: categoryFor(a),
      'thread-id': 'vixi-approvals',
      'interruption-level': 'time-sensitive',
      sound: 'default',
      badge: pending().length,
    },
    vixi: 'approval',
    approvalId: a.id,
    actionToken,
    kind: a.kind,
    risk: a.risk,
    expiresAt: new Date(a.expiresAt).toISOString(),
  }
}

function wake() {
  for (const w of waiters) w()
}

function refusal(a, decision, viaToken, confirmed, text) {
  if (decision === 'reply') {
    if (a.kind !== 'question') return [400, 'invalid_decision']
    if (!text?.trim()) return [400, 'invalid_decision']
    return null
  }
  if (decision === 'approve' && a.kind === 'question') return [400, 'invalid_decision']
  if (decision !== 'approve') return null
  if (viaToken) return approvable(a) ? null : [403, 'open_app']
  return a.risk === 'high' && !confirmed ? [403, 'confirmation_required'] : null
}

/**
 * Routes before the user-bearer check (agent token, action token). Returns true when it answered.
 * `h` = { send, readBody, bearer }.
 */
export async function approvalRoutes(req, res, p, q, h) {
  const auth = req.headers.authorization ?? ''

  // ---- agent side ----
  if (p.startsWith('/api/internal/approvals')) {
    if (!/^Bearer vxi_/.test(auth)) {
      h.send(res, 401, { error: 'unauthorized' })
      return true
    }
    const agentRef = auth.slice(7)
    if (p === '/api/internal/approvals' && req.method === 'POST') {
      const b = await h.readBody(req)
      const existing = [...approvals.values()].find((a) => a.agentRef === agentRef && a.requestId === b.requestId)
      if (existing) {
        h.send(res, 200, view(existing))
        return true
      }
      const ttl = Math.min(3600, Math.max(30, Number(b.ttlSeconds) || 600))
      const a = {
        id: randomUUID(),
        agentRef,
        requestId: String(b.requestId),
        kind: b.kind === 'question' ? 'question' : 'approval',
        title: String(b.title ?? 'Vixi needs your approval'),
        body: String(b.body ?? '').slice(0, 4000),
        detail: b.detail ?? null,
        choices: Array.isArray(b.choices) ? b.choices : null,
        risk: b.risk === 'high' ? 'high' : 'normal',
        complete: b.complete !== false && String(b.body ?? '').length <= 4000,
        agent: { kind: 'cloud', label: 'Vixi Cloud' },
        url: b.url ?? null,
        status: 'pending',
        createdAt: new Date().toISOString(),
        expiresAt: now() + ttl * 1000,
        decision: null,
        delivered: false,
        outcome: null,
      }
      approvals.set(a.id, a)
      console.log(`approval ${a.id} (${a.kind}): ${a.body.slice(0, 60)}`)
      h.send(res, 201, view(a))
      return true
    }
    if (p === '/api/internal/approvals/decisions') {
      const wait = Math.min(25, Math.max(0, Number(q.get('wait') ?? 0))) * 1000
      const take = () => {
        const out = []
        for (const a of approvals.values()) {
          if (a.agentRef === agentRef && a.decision && !a.delivered) {
            a.delivered = true
            out.push({ id: a.id, requestId: a.requestId, kind: a.kind, ...a.decision })
          }
        }
        return out
      }
      let out = take()
      if (!out.length && wait) {
        await new Promise((resolve) => {
          const done = () => {
            waiters.delete(done)
            clearTimeout(timer)
            resolve()
          }
          const timer = setTimeout(done, wait)
          waiters.add(done)
          req.on('close', done)
        })
        out = take()
      }
      h.send(res, 200, { decisions: out })
      return true
    }
    const settle = /^\/api\/internal\/approvals\/([^/]+)\/settle$/.exec(p)
    if (settle && req.method === 'POST') {
      const a = approvals.get(settle[1])
      if (!a || a.agentRef !== agentRef) {
        h.send(res, 404, { error: 'not_found' })
        return true
      }
      const b = await h.readBody(req)
      a.outcome = b.outcome
      if (a.status === 'pending') a.status = b.outcome === 'timeout' ? 'expired' : 'settled'
      console.log(`approval ${a.id} settled: ${b.outcome}`)
      h.send(res, 200, view(a))
      return true
    }
    h.send(res, 404, { error: 'not_found' })
    return true
  }

  // ---- app side ----
  const resolveMatch = /^\/api\/approvals\/([^/]+)\/resolve$/.exec(p)
  if (resolveMatch && req.method === 'POST') {
    const b = await h.readBody(req)
    const viaToken = typeof b.actionToken === 'string'
    if (viaToken) {
      const owner = tokens.get(b.actionToken)
      tokens.delete(b.actionToken)
      if (owner !== resolveMatch[1]) {
        h.send(res, 401, { error: 'invalid_action_token', message: 'This notification can no longer answer.' })
        return true
      }
    } else if (!h.bearer(req)) {
      h.send(res, 401, { error: 'unauthorized' })
      return true
    }
    expire()
    const a = approvals.get(resolveMatch[1])
    if (!a) {
      h.send(res, 404, { error: 'not_found' })
      return true
    }
    if (a.status === 'expired') {
      h.send(res, 410, { error: 'expired' })
      return true
    }
    if (a.status !== 'pending') {
      h.send(res, 409, { error: 'already_resolved' })
      return true
    }
    const refused = refusal(a, b.decision, viaToken, b.confirmed === true, b.text)
    if (refused) {
      h.send(res, refused[0], { error: refused[1] })
      return true
    }
    const choice = b.decision === 'approve' ? 'once' : b.decision === 'reply' ? 'reply' : a.kind === 'question' ? 'skip' : 'deny'
    a.decision = { choice, text: choice === 'reply' ? String(b.text).trim() : null }
    a.status = choice === 'once' ? 'approved' : choice === 'reply' ? 'answered' : 'denied'
    console.log(`approval ${a.id} ${a.status} via ${viaToken ? 'notification' : 'app'}${b.confirmed ? ' (confirmed)' : ''}`)
    wake()
    h.send(res, 200, view(a))
    return true
  }
  return false
}

/** Routes behind the user's bearer. Returns true when it answered. */
export async function userApprovalRoutes(req, res, p, h) {
  if (p === '/api/approvals' && req.method === 'GET') {
    const list = pending().map(view)
    h.send(res, 200, { approvals: list, needsYou: list.length })
    return true
  }
  const one = /^\/api\/approvals\/([^/]+)$/.exec(p)
  if (one && req.method === 'GET') {
    expire()
    const a = approvals.get(one[1])
    h.send(res, a ? 200 : 404, a ? view(a) : { error: 'not_found' })
    return true
  }
  if (p === '/api/me/notification-prefs') {
    if (req.method === 'PUT') quietHours = { ...quietHours, ...((await h.readBody(req)).quietHours ?? {}) }
    h.send(res, 200, { quietHours })
    return true
  }
  return false
}

/** `/__mock/approvals…` control routes. Returns true when it answered. */
export function mockApprovalControl(req, res, p, h) {
  if (p === '/__mock/approvals') {
    h.send(res, 200, { approvals: [...approvals.values()].map((a) => ({ ...view(a), decision: a.decision, outcome: a.outcome })) })
    return true
  }
  const push = /^\/__mock\/approvals\/([^/]+)\/push$/.exec(p)
  if (push) {
    const payload = pushPayload(push[1])
    h.send(res, payload ? 200 : 404, payload ?? { error: 'not_found' })
    return true
  }
  return false
}

export function resetApprovals() {
  approvals.clear()
  tokens.clear()
}
