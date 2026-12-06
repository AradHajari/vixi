/**
 * Phone approvals (vixi/CONTRACT.md "Phone approvals"): parsing what the Vixi API returns and the
 * rules the app applies before it answers. No I/O here; services/approvals.ts calls the API.
 *
 * An agent that waits on the user (a dangerous command to approve, or a question) asks the phones
 * through the Vixi API. The notification itself can approve only a short, complete, normal-risk
 * command; everything else opens the review screen, which shows the whole request and approves
 * after a one-second hold plus Face ID / fingerprint.
 */

export type ApprovalKind = 'approval' | 'question'
export type ApprovalRisk = 'normal' | 'high'
export type ApprovalStatus = 'pending' | 'approved' | 'denied' | 'answered' | 'expired' | 'settled'

export interface Approval {
  id: string
  kind: ApprovalKind
  title: string
  body: string
  detail: string | null
  choices: string[] | null
  risk: ApprovalRisk
  /** The body is the whole command (nothing was cut). */
  complete: boolean
  agent: { kind: string; label: string }
  url: string | null
  status: ApprovalStatus
  createdAt: string
  expiresAt: string
}

export type Decision = 'approve' | 'deny' | 'reply'

/** The notification categories the server sends (`aps.category`, FCM `data.actionCategory`). */
export const ACTION_CATEGORIES = {
  approve: 'VIXI_APPROVAL',
  review: 'VIXI_APPROVAL_REVIEW',
  question: 'VIXI_QUESTION',
} as const

/** How long the Approve button must be held. */
export const HOLD_MS = 1000
export const REPLY_MAX = 2000

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const STATUSES: readonly ApprovalStatus[] = ['pending', 'approved', 'denied', 'answered', 'expired', 'settled']

export function isApprovalId(value: unknown): value is string {
  return typeof value === 'string' && UUID.test(value)
}

const str = (v: unknown): string | null => (typeof v === 'string' ? v : null)

/** One `view` from the API, or null when it is not one. */
export function parseApproval(value: unknown): Approval | null {
  if (!value || typeof value !== 'object') return null
  const v = value as Record<string, unknown>
  const agent = (v.agent ?? {}) as Record<string, unknown>
  const id = v.id
  const kind = v.kind
  const status = v.status
  if (!isApprovalId(id) || (kind !== 'approval' && kind !== 'question')) return null
  if (typeof status !== 'string' || !STATUSES.includes(status as ApprovalStatus)) return null
  const body = str(v.body)
  const expiresAt = str(v.expiresAt)
  if (body === null || expiresAt === null || Number.isNaN(Date.parse(expiresAt))) return null
  return {
    id,
    kind,
    title: str(v.title) ?? (kind === 'question' ? 'Vixi has a question' : 'Vixi needs your approval'),
    body,
    detail: str(v.detail),
    choices: Array.isArray(v.choices) ? v.choices.filter((c): c is string => typeof c === 'string') : null,
    risk: v.risk === 'high' ? 'high' : 'normal',
    complete: v.complete === true,
    agent: { kind: str(agent.kind) ?? 'cloud', label: str(agent.label) ?? 'Vixi' },
    url: str(v.url),
    status: status as ApprovalStatus,
    createdAt: str(v.createdAt) ?? expiresAt,
    expiresAt,
  }
}

/** `GET /api/approvals`: the waiting requests (unparseable entries dropped) and the badge count. */
export function parseApprovalList(value: unknown): { approvals: Approval[]; needsYou: number } {
  const v = (value ?? {}) as Record<string, unknown>
  const approvals = Array.isArray(v.approvals) ? v.approvals.map(parseApproval).filter((a): a is Approval => a !== null) : []
  const needsYou = typeof v.needsYou === 'number' && v.needsYou >= 0 ? Math.floor(v.needsYou) : approvals.length
  return { approvals, needsYou }
}

/** Whether the request can still be answered at `now`. */
export function isOpen(a: Approval, now = Date.now()): boolean {
  return a.status === 'pending' && Date.parse(a.expiresAt) > now
}

/**
 * What approving in the app takes. Every approval is a one-second hold. Face ID / fingerprint
 * (or the device passcode) follows when the phone has it; a high-risk request cannot be approved
 * on a phone without either, since the server requires that confirmation for it.
 */
export function approveRequirement(risk: ApprovalRisk, biometricAvailable: boolean): 'hold' | 'holdAndVerify' | 'unavailable' {
  if (biometricAvailable) return 'holdAndVerify'
  return risk === 'high' ? 'unavailable' : 'hold'
}

/** "Expires in 9 min" / "Expired". */
export function expiryLabel(a: Approval, now = Date.now()): string {
  const left = Date.parse(a.expiresAt) - now
  if (left <= 0) return 'Expired'
  const min = Math.round(left / 60_000)
  if (min < 1) return 'Expires in under a minute'
  if (min < 60) return `Expires in ${min} min`
  return `Expires in ${Math.round(min / 60)} h`
}

/** The sentence shown after a request closes or an answer fails. */
export function outcomeMessage(status: ApprovalStatus | 'already_resolved' | 'expired_error' | 'error'): string {
  switch (status) {
    case 'approved':
      return 'Approved. Vixi will go ahead.'
    case 'denied':
      return 'Denied. Vixi will not do it.'
    case 'answered':
      return 'Sent. Vixi has your answer.'
    case 'expired':
    case 'expired_error':
      return 'This request expired before it was answered.'
    case 'settled':
    case 'already_resolved':
      return 'This was already answered somewhere else.'
    case 'pending':
      return 'Waiting for your answer.'
    case 'error':
      return 'That did not go through. Check your connection and try again.'
  }
}

/** What a push carries for an approval (`vixi: "approval"`), or null for any other push. */
export function approvalFromPush(data: unknown): { approvalId: string } | null {
  if (!data || typeof data !== 'object') return null
  const d = data as Record<string, unknown>
  return d.vixi === 'approval' && isApprovalId(d.approvalId) ? { approvalId: d.approvalId } : null
}

// ---- quiet hours --------------------------------------------------------------------------------

export interface QuietHours {
  enabled: boolean
  /** "HH:MM", 24-hour, in `timeZone`. */
  start: string
  end: string
  /** Approvals arrive silently too (otherwise they still break through as time-sensitive). */
  includeApprovals: boolean
  timeZone: string
}

const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/

export function defaultQuietHours(timeZone = deviceTimeZone()): QuietHours {
  return { enabled: false, start: '22:00', end: '07:00', includeApprovals: false, timeZone }
}

export function deviceTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
  } catch {
    return 'UTC'
  }
}

/** `GET /api/me/notification-prefs` → quiet hours, with defaults for anything missing. */
export function parseQuietHours(value: unknown): QuietHours {
  const q = ((value ?? {}) as Record<string, unknown>).quietHours as Record<string, unknown> | undefined
  const base = defaultQuietHours()
  if (!q || typeof q !== 'object') return base
  return {
    enabled: q.enabled === true,
    start: typeof q.start === 'string' && CLOCK.test(q.start) ? q.start : base.start,
    end: typeof q.end === 'string' && CLOCK.test(q.end) ? q.end : base.end,
    includeApprovals: q.includeApprovals === true,
    timeZone: typeof q.timeZone === 'string' && q.timeZone ? q.timeZone : base.timeZone,
  }
}

export function isClock(value: string): boolean {
  return CLOCK.test(value)
}

/** "Quiet 22:00–07:00 · approvals still come through" for the settings row. */
export function quietHoursSummary(q: QuietHours): string {
  if (!q.enabled) return 'Off'
  return `${q.start}–${q.end} · ${q.includeApprovals ? 'approvals silent too' : 'approvals still come through'}`
}
