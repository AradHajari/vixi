/**
 * Location reminders: the agent asks for one with a `vixi://remind?…` link (sent as a push `url`,
 * vixi/CONTRACT.md "Deep links"); the owner confirms it in the app and the device keeps it. The
 * geofence and the notification are local: neither the place nor the owner's location goes back
 * to the server.
 */

export type ReminderTrigger = 'arrive' | 'leave'

export interface ReminderRequest {
  title: string
  body?: string
  /** An address or place name, geocoded on the device when no coordinates are given. */
  place?: string
  latitude?: number
  longitude?: number
  /** Metres. */
  radius: number
  when: ReminderTrigger
}

/** A reminder the device holds (VixiShell.listLocationReminders). */
export interface StoredReminder {
  id: string
  title: string
  body?: string
  place: string
  latitude: number
  longitude: number
  radius: number
  when: ReminderTrigger
  createdAt: number
}

export const REMINDER_RADIUS = { min: 100, max: 5000, default: 200 } as const
const TITLE_MAX = 120
const BODY_MAX = 500
const PLACE_MAX = 300

function text(value: string | null, max: number): string | undefined {
  if (value == null) return undefined
  const trimmed = value.replace(/\s+/g, ' ').trim()
  return trimmed ? trimmed.slice(0, max) : undefined
}

function coordinate(value: string | null, limit: number): number | undefined {
  if (value == null || value.trim() === '') return undefined
  const n = Number(value)
  return Number.isFinite(n) && Math.abs(n) <= limit ? n : undefined
}

/** Validate the query of a `vixi://remind` link. Anything unusable gives `null`. */
export function parseReminder(params: URLSearchParams): ReminderRequest | null {
  const title = text(params.get('title'), TITLE_MAX)
  if (!title) return null
  const place = text(params.get('place'), PLACE_MAX)
  const latitude = coordinate(params.get('lat'), 90)
  const longitude = coordinate(params.get('lon'), 180)
  const hasCoordinates = latitude !== undefined && longitude !== undefined
  if (!place && !hasCoordinates) return null

  const rawRadius = Number(params.get('radius') ?? '')
  const radius = Number.isFinite(rawRadius) && rawRadius > 0
    ? Math.round(Math.min(REMINDER_RADIUS.max, Math.max(REMINDER_RADIUS.min, rawRadius)))
    : REMINDER_RADIUS.default
  const when: ReminderTrigger = params.get('when')?.toLowerCase() === 'leave' ? 'leave' : 'arrive'

  const out: ReminderRequest = { title, radius, when }
  const body = text(params.get('body'), BODY_MAX)
  if (body) out.body = body
  if (place) out.place = place
  if (hasCoordinates) {
    out.latitude = latitude
    out.longitude = longitude
  }
  return out
}

/** One line describing when the reminder fires, for the confirmation sheet and settings. */
export function describeReminder(r: { when: ReminderTrigger; place?: string; radius: number }): string {
  const where = r.place ?? 'this place'
  return `${r.when === 'leave' ? 'When you leave' : 'When you arrive at'} ${where}`
}
