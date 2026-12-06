import { describe, expect, it } from 'vitest'
import { resolveEnv } from '../src/config/env'
import {
  approvalFromPush,
  type Approval,
  approveRequirement,
  expiryLabel,
  isOpen,
  parseApproval,
  parseApprovalList,
  parseQuietHours,
  quietHoursSummary,
} from '../src/core/approvals'
import { parseDeepLink, routeFromPush } from '../src/core/deeplink'

const prod = resolveEnv({ env: 'production' })
const ID = '0b6a4c1e-8f2d-4c3b-9a7e-1d2c3b4a5f60'
const NOW = Date.parse('2026-12-06T10:00:00Z')

const view = (over: Record<string, unknown> = {}) => ({
  id: ID,
  kind: 'approval',
  title: 'Vixi needs your approval',
  body: 'rm -rf build/',
  detail: 'recursive delete',
  choices: null,
  risk: 'normal',
  complete: true,
  agent: { kind: 'desktop', label: "Mia's MacBook" },
  url: null,
  status: 'pending',
  createdAt: '2026-12-06T09:59:00Z',
  expiresAt: '2026-12-06T10:09:00Z',
  ...over,
})

describe('parseApproval', () => {
  it('reads an API view', () => {
    const a = parseApproval(view())
    expect(a).toMatchObject({ id: ID, kind: 'approval', body: 'rm -rf build/', risk: 'normal', complete: true })
    expect(a?.agent.label).toBe("Mia's MacBook")
  })

  it('rejects anything that is not a request', () => {
    expect(parseApproval(null)).toBeNull()
    expect(parseApproval(view({ id: '../etc' }))).toBeNull()
    expect(parseApproval(view({ kind: 'sudo' }))).toBeNull()
    expect(parseApproval(view({ status: 'weird' }))).toBeNull()
    expect(parseApproval(view({ expiresAt: 'soon' }))).toBeNull()
  })

  it('treats an unknown risk as normal and a missing complete flag as cut', () => {
    expect(parseApproval(view({ risk: 'whatever', complete: undefined }))).toMatchObject({ risk: 'normal', complete: false })
  })

  it('lists waiting requests and the badge count', () => {
    expect(parseApprovalList({ approvals: [view(), { junk: 1 }], needsYou: 2 })).toMatchObject({ needsYou: 2 })
    expect(parseApprovalList({ approvals: [view()] }).needsYou).toBe(1)
    expect(parseApprovalList(null)).toEqual({ approvals: [], needsYou: 0 })
  })
})

describe('answer rules', () => {
  it('is open only while pending and unexpired', () => {
    const a = parseApproval(view()) as Approval
    expect(isOpen(a, NOW)).toBe(true)
    expect(isOpen(a, Date.parse('2026-12-06T10:10:00Z'))).toBe(false)
    expect(isOpen({ ...a, status: 'approved' }, NOW)).toBe(false)
  })

  it('always holds, verifies when it can, and refuses high risk without verification', () => {
    expect(approveRequirement('normal', true)).toBe('holdAndVerify')
    expect(approveRequirement('high', true)).toBe('holdAndVerify')
    expect(approveRequirement('normal', false)).toBe('hold')
    expect(approveRequirement('high', false)).toBe('unavailable')
  })

  it('labels the time left', () => {
    const a = parseApproval(view()) as Approval
    expect(expiryLabel(a, NOW)).toBe('Expires in 9 min')
    expect(expiryLabel(a, Date.parse('2026-12-06T10:08:50Z'))).toBe('Expires in under a minute')
    expect(expiryLabel(a, Date.parse('2026-12-06T11:00:00Z'))).toBe('Expired')
  })
})

describe('routes', () => {
  it('opens the list and one request from vixi://approvals', () => {
    expect(parseDeepLink('vixi://approvals', prod)).toEqual({ kind: 'approvals' })
    expect(parseDeepLink(`vixi://approvals/${ID}`, prod)).toEqual({ kind: 'approvals', id: ID })
    expect(parseDeepLink(`vixi:///approvals/${ID.toUpperCase()}`, prod)).toEqual({ kind: 'approvals', id: ID })
    expect(parseDeepLink('vixi://approvals/not-an-id', prod)).toBeNull()
  })

  it('opens the review screen for a tapped approval push, ignoring its url', () => {
    const data = { vixi: 'approval', approvalId: ID, actionToken: 'vat_x', url: 'https://evil.example/' }
    expect(approvalFromPush(data)).toEqual({ approvalId: ID })
    expect(routeFromPush(data, prod)).toEqual({ kind: 'approvals', id: ID })
    expect(approvalFromPush({ vixi: 'approval_closed', approvalId: ID })).toBeNull()
  })
})

describe('quiet hours', () => {
  it('reads prefs with defaults', () => {
    const q = parseQuietHours({ quietHours: { enabled: true, start: '23:30', end: '06:00', includeApprovals: false, timeZone: 'Europe/Berlin' } })
    expect(q).toEqual({ enabled: true, start: '23:30', end: '06:00', includeApprovals: false, timeZone: 'Europe/Berlin' })
    expect(parseQuietHours({ quietHours: { enabled: true, start: '25:00' } }).start).toBe('22:00')
    expect(parseQuietHours(undefined).enabled).toBe(false)
  })

  it('summarises the setting', () => {
    const q = parseQuietHours({ quietHours: { enabled: true, start: '22:00', end: '07:00', timeZone: 'UTC' } })
    expect(quietHoursSummary(q)).toBe('22:00–07:00 · approvals still come through')
    expect(quietHoursSummary({ ...q, enabled: false })).toBe('Off')
  })
})
