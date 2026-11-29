// Provider adapter contract: every calendar backend (Google, Graph, CalDAV, Vixi) maps to these shapes.
import type { Attendee, Rsvp } from "@hermes/protocol";

export interface ProviderCalendar {
  providerCalendarId: string; name: string; color: string | null; tz: string | null;
  access: "owner" | "writer" | "reader" | "freebusy"; isPrimary: boolean; visible: boolean;
  kind: "regular" | "holidays" | "birthdays" | "vixi_ai" | "tasks";
}

/** A provider event normalised. Timed: startAt/endAt instants; all-day: startDate/endDate (end exclusive). */
export interface ProviderEvent {
  providerEventId: string; icalUid: string | null; etag: string | null; htmlLink: string | null;
  title: string; notes: string | null; location: string | null; conferenceUrl: string | null;
  allDay: boolean; startAt: Date | null; endAt: Date | null; startDate: string | null; endDate: string | null; tz: string | null;
  rrule: string[] | null;
  /** Provider id of the series master when this is an exception/occurrence. */
  seriesProviderId: string | null;
  originalStart: Date | null; originalStartDate?: string | null;
  status: "confirmed" | "tentative" | "cancelled";
  attendees: Attendee[]; organizer: Attendee | null; myResponse: Rsvp | null;
  reminders: number[] | null; color: string | null; transparency: string | null; visibility: string | null;
  providerUpdatedAt: Date | null;
  /** Removed at the provider (Google cancelled master, Graph @removed, CalDAV gone). */
  deleted: boolean;
  raw: Record<string, unknown>;
}

/** Fields a write sends (already resolved: absolute times, tz). Undefined = leave unchanged on patch. */
export interface WriteEvent {
  title?: string; notes?: string | null; location?: string | null;
  allDay?: boolean; startAt?: Date; endAt?: Date; startDate?: string; endDate?: string; tz?: string | null;
  attendees?: Array<{ email: string; name?: string | null; optional?: boolean }>;
  recurrence?: string[] | null; reminders?: number[] | null; color?: string | null; addVideo?: boolean;
}
/** `existing`: the provider payload last seen (keeps attendee responses on Google, series data on Graph). */
export interface WriteOpts { etag?: string | null; notifyGuests?: boolean; existing?: Record<string, unknown> | null }

export interface SyncResult { events: ProviderEvent[]; cursor: string | null; full: boolean; windowEnd?: Date | null }

export class SyncTokenGone extends Error { constructor() { super("sync token expired"); } }
export class PreconditionFailed extends Error { constructor() { super("etag mismatch"); } }
/** Provider unreachable / 5xx / 429: the write goes to the outbox. */
export class ProviderUnavailable extends Error { constructor(m: string) { super(m); } }
/** 403 for missing scope / revoked grant. */
export class ProviderAuthError extends Error { constructor(m: string, public kind: "needs_write" | "needs_auth") { super(m); } }
export class ProviderNotFound extends Error { constructor() { super("not found at provider"); } }

export interface CalendarRef {
  providerCalendarId: string; syncToken: string | null; deltaLink: string | null; tz: string | null;
  /** The account's default calendar (Graph: only it has a documented v1.0 delta endpoint). */
  isPrimary?: boolean;
}

export interface ProviderAdapter {
  listCalendars(): Promise<ProviderCalendar[]>;
  sync(cal: CalendarRef, opts: { now: Date }): Promise<SyncResult>;
  get(cal: CalendarRef, providerEventId: string): Promise<ProviderEvent | null>;
  create(cal: CalendarRef, ev: WriteEvent, opts: WriteOpts): Promise<ProviderEvent>;
  patch(cal: CalendarRef, providerEventId: string, ev: WriteEvent, opts: WriteOpts): Promise<ProviderEvent>;
  remove(cal: CalendarRef, providerEventId: string, opts: WriteOpts): Promise<void>;
  move?(cal: CalendarRef, providerEventId: string, dest: CalendarRef, opts: WriteOpts): Promise<ProviderEvent>;
  rsvp(cal: CalendarRef, ev: { providerEventId: string; raw: Record<string, unknown> | null }, response: "accepted" | "declined" | "tentative", o: { note?: string; notifyGuests: boolean; selfEmail?: string | null }): Promise<ProviderEvent | null>;
  /** Provider id of one occurrence of a series (Google: `<id>_<YYYYMMDDTHHMMSSZ>`); null when the provider has no such ids. */
  instanceId?(seriesProviderId: string, originalStart: Date, allDay: boolean): string;
  freeBusy?(emails: string[], from: Date, to: Date): Promise<Record<string, Array<{ start: Date; end: Date }>>>;
}

export type Fetch = typeof fetch;
/** Access token supplier; `force` refreshes after a 401. */
export type TokenFn = (force?: boolean) => Promise<string>;

/** fetch + bearer token with one forced refresh on 401; maps transport errors to ProviderUnavailable. */
export async function authedFetch(f: Fetch, token: TokenFn, url: string, init: RequestInit = {}): Promise<Response> {
  const go = async (force: boolean) => {
    const t = await token(force);
    const headers = { ...(init.headers as Record<string, string> | undefined), authorization: `Bearer ${t}` };
    try { return await f(url, { ...init, headers }); } catch (e) { throw new ProviderUnavailable(String((e as Error)?.message ?? e)); }
  };
  let res = await go(false);
  if (res.status === 401) res = await go(true);
  return res;
}

export async function readJson(res: Response): Promise<Record<string, unknown>> {
  return (await res.json().catch(() => ({}))) as Record<string, unknown>;
}

/** Common status → error mapping for writes and reads. */
export async function check(res: Response, what: string): Promise<Response> {
  if (res.ok) return res;
  if (res.status === 412) throw new PreconditionFailed();
  if (res.status === 410) throw new SyncTokenGone();
  if (res.status === 404) throw new ProviderNotFound();
  if (res.status === 429 || res.status >= 500) throw new ProviderUnavailable(`${what}: ${res.status}`);
  const body = await res.text().catch(() => "");
  if (res.status === 401) throw new ProviderAuthError(`${what}: unauthorized`, "needs_auth");
  if (res.status === 403) {
    if (/rateLimitExceeded|userRateLimitExceeded|quotaExceeded/.test(body)) throw new ProviderUnavailable(`${what}: rate limited`);
    throw new ProviderAuthError(`${what}: ${body.slice(0, 200)}`, /insufficient|scope|ErrorAccessDenied/i.test(body) ? "needs_write" : "needs_auth");
  }
  throw new Error(`${what}: ${res.status} ${body.slice(0, 300)}`);
}
