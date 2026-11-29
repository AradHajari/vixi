// Microsoft Graph calendar adapter: /me/calendars, /me/calendarView/delta (default calendar) or a calendarView re-read
// (other calendars) over a rolling window (instances, not masters),
// subscriptions with clientState, writes with If-Match, accept/decline/tentativelyAccept.
// Graph has no sendUpdates switch: attendees are always notified by Exchange.
import type { Attendee, Rsvp } from "@hermes/protocol";
import {
  authedFetch, check, type CalendarRef, type Fetch, type ProviderAdapter, type ProviderCalendar, type ProviderEvent, ProviderNotFound,
  readJson, type SyncResult, type TokenFn, type WriteEvent, type WriteOpts,
} from "./types";
import { addDays, isoInTz, localDate, validTz } from "../tz";

export const GRAPH_API = "https://graph.microsoft.com/v1.0";
export const WINDOW_BACK_MS = 30 * 86_400_000;
export const WINDOW_AHEAD_MS = 400 * 86_400_000;
/** Graph caps event subscriptions at 4230 minutes; renew well before. */
export const SUBSCRIPTION_TTL_MS = 4200 * 60_000;

type G = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const enc = encodeURIComponent;

const RESP: Record<string, Rsvp> = { accepted: "accepted", organizer: "accepted", tentativelyAccepted: "tentative", declined: "declined", notResponded: "needsAction", none: "needsAction" };

/** Graph dateTime without offset + its timeZone ("UTC" when we asked for UTC). */
function gDate(t: G | undefined): Date | null {
  if (!t?.dateTime) return null;
  const s = String(t.dateTime);
  return new Date(/[zZ]|[+-]\d{2}:?\d{2}$/.test(s) ? s : `${s.replace(/\.\d+$/, "")}Z`);
}

function attendee(a: G, organizerEmail?: string): Attendee {
  const email = String(a.emailAddress?.address ?? "");
  return {
    email, name: a.emailAddress?.name ?? null, response: RESP[String(a.status?.response)] ?? "needsAction",
    ...(a.type === "optional" ? { optional: true } : {}), ...(organizerEmail && email.toLowerCase() === organizerEmail.toLowerCase() ? { organizer: true } : {}),
  };
}

export function fromGraph(e: G, calTz: string | null): ProviderEvent {
  const removed = !!e["@removed"];
  const start = gDate(e.start), end = gDate(e.end);
  const allDay = !!e.isAllDay;
  const orgEmail = e.organizer?.emailAddress?.address as string | undefined;
  const tz = e.originalStartTimeZone && e.originalStartTimeZone !== "tzone://Microsoft/Utc" ? null : calTz;
  return {
    providerEventId: String(e.id), icalUid: e.iCalUId ?? null, etag: e["@odata.etag"] ?? e.changeKey ?? null, htmlLink: e.webLink ?? null,
    title: e.subject ?? "", notes: e.body?.contentType === "text" ? e.body?.content ?? null : e.bodyPreview ?? null,
    location: e.location?.displayName || null, conferenceUrl: e.onlineMeeting?.joinUrl ?? e.onlineMeetingUrl ?? null,
    allDay, startAt: allDay ? null : start, endAt: allDay ? null : end,
    startDate: allDay && start ? start.toISOString().slice(0, 10) : null, endDate: allDay && end ? end.toISOString().slice(0, 10) : null,
    tz: tz ?? calTz, rrule: null,
    seriesProviderId: e.seriesMasterId ?? null, originalStart: e.originalStart ? new Date(String(e.originalStart)) : null,
    status: e.isCancelled ? "cancelled" : e.showAs === "tentative" ? "tentative" : "confirmed",
    attendees: Array.isArray(e.attendees) ? e.attendees.map((a: G) => attendee(a, orgEmail)) : [],
    organizer: e.organizer ? { email: orgEmail ?? "", name: e.organizer.emailAddress?.name ?? null, organizer: true } : null,
    myResponse: e.responseStatus?.response ? RESP[String(e.responseStatus.response)] ?? null : null,
    reminders: e.isReminderOn ? [Number(e.reminderMinutesBeforeStart ?? 15)] : null, color: null,
    transparency: e.showAs === "free" ? "transparent" : "opaque", visibility: e.sensitivity ?? null,
    providerUpdatedAt: e.lastModifiedDateTime ? new Date(String(e.lastModifiedDateTime)) : null,
    deleted: removed || (e.isCancelled === true && e.type !== "occurrence" && e.type !== "exception"),
    raw: e,
  };
}

const DAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const BYDAY: Record<string, string> = { SU: "sunday", MO: "monday", TU: "tuesday", WE: "wednesday", TH: "thursday", FR: "friday", SA: "saturday" };

/** RRULE → Graph patternedRecurrence (common shapes: DAILY/WEEKLY/MONTHLY/YEARLY, INTERVAL, BYDAY, BYMONTHDAY, COUNT, UNTIL). */
export function rruleToGraph(lines: string[], startDate: string, tz: string): G | null {
  const line = lines.find((l) => /^RRULE:/i.test(l));
  if (!line) return null;
  const p = Object.fromEntries(line.slice(6).split(";").map((kv) => kv.split("=") as [string, string]).map(([k, v]) => [k.toUpperCase(), v]));
  const interval = Number(p.INTERVAL ?? 1);
  const byday = (p.BYDAY ?? "").split(",").filter(Boolean);
  const days = byday.map((d: string) => BYDAY[d.replace(/^[+-]?\d+/, "")]).filter(Boolean);
  const ord = byday[0] ? /^([+-]?\d+)/.exec(byday[0])?.[1] : undefined;
  const [, mo, dd] = startDate.split("-").map(Number) as [number, number, number];
  let pattern: G;
  switch (p.FREQ) {
    case "DAILY": pattern = { type: "daily", interval }; break;
    case "WEEKLY": pattern = { type: "weekly", interval, daysOfWeek: days.length ? days : [DAYS[new Date(`${startDate}T12:00:00Z`).getUTCDay()]], firstDayOfWeek: "sunday" }; break;
    case "MONTHLY":
      pattern = ord ? { type: "relativeMonthly", interval, daysOfWeek: days, index: ({ "1": "first", "2": "second", "3": "third", "4": "fourth", "-1": "last" } as Record<string, string>)[ord] ?? "first" }
        : { type: "absoluteMonthly", interval, dayOfMonth: Number(p.BYMONTHDAY ?? dd) };
      break;
    case "YEARLY": pattern = { type: "absoluteYearly", interval, month: Number(p.BYMONTH ?? mo), dayOfMonth: Number(p.BYMONTHDAY ?? dd) }; break;
    default: return null;
  }
  const range: G = { startDate, recurrenceTimeZone: tz, type: "noEnd" };
  if (p.COUNT) { range.type = "numbered"; range.numberOfOccurrences = Number(p.COUNT); }
  else if (p.UNTIL) { range.type = "endDate"; const u = String(p.UNTIL); range.endDate = `${u.slice(0, 4)}-${u.slice(4, 6)}-${u.slice(6, 8)}`; }
  return { pattern, range };
}

/** Graph wants local wall time + a timeZone name. */
function graphTime(at: Date, tz: string) { return { dateTime: isoInTz(at.getTime(), tz).slice(0, 19), timeZone: tz }; }

export function toGraph(ev: WriteEvent): G {
  const b: G = {};
  const tz = validTz(ev.tz ?? "UTC");
  if (ev.title !== undefined) b.subject = ev.title;
  if (ev.notes !== undefined) b.body = { contentType: "text", content: ev.notes ?? "" };
  if (ev.location !== undefined) b.location = { displayName: ev.location ?? "" };
  if (ev.allDay && ev.startDate) {
    b.isAllDay = true;
    b.start = { dateTime: `${ev.startDate}T00:00:00`, timeZone: tz };
    b.end = { dateTime: `${ev.endDate ?? addDays(ev.startDate, 1)}T00:00:00`, timeZone: tz };
  } else {
    if (ev.allDay === false) b.isAllDay = false;
    if (ev.startAt) b.start = graphTime(ev.startAt, tz);
    if (ev.endAt) b.end = graphTime(ev.endAt, tz);
  }
  if (ev.attendees !== undefined) b.attendees = ev.attendees.map((a) => ({ emailAddress: { address: a.email, ...(a.name ? { name: a.name } : {}) }, type: a.optional ? "optional" : "required" }));
  if (ev.recurrence !== undefined) {
    const sd = ev.startDate ?? (ev.startAt ? localDate(ev.startAt.getTime(), tz) : null);
    b.recurrence = ev.recurrence && sd ? rruleToGraph(ev.recurrence, sd, tz) : null;
  }
  if (ev.reminders !== undefined) {
    b.isReminderOn = !!ev.reminders?.length;
    if (ev.reminders?.length) b.reminderMinutesBeforeStart = ev.reminders[0];
  }
  if (ev.addVideo) { b.isOnlineMeeting = true; b.onlineMeetingProvider = "teamsForBusiness"; }
  return b;
}

export class MicrosoftCalendar implements ProviderAdapter {
  constructor(private f: Fetch, private token: TokenFn, private base = GRAPH_API) {}

  private req(url: string, init: RequestInit = {}) {
    return authedFetch(this.f, this.token, url.startsWith("http") ? url : `${this.base}${url}`, {
      ...init, headers: { prefer: 'outlook.timezone="UTC", odata.maxpagesize=200', ...(init.body ? { "content-type": "application/json" } : {}), ...(init.headers as Record<string, string> | undefined) },
    });
  }

  async listCalendars(): Promise<ProviderCalendar[]> {
    const out: ProviderCalendar[] = [];
    let url: string | undefined = "/me/calendars?$top=100";
    while (url) {
      const j = await readJson(await check(await this.req(url), "calendars")) as G;
      for (const c of (j.value ?? []) as G[]) {
        out.push({
          providerCalendarId: String(c.id), name: String(c.name ?? "Calendar"), color: /^#[0-9a-f]{6}$/i.test(c.hexColor ?? "") ? c.hexColor : null, tz: null,
          access: c.canEdit ? (c.isDefaultCalendar || c.owner?.address ? "owner" : "writer") : "reader", isPrimary: !!c.isDefaultCalendar, visible: true,
          kind: /birthday/i.test(String(c.name)) ? "birthdays" : /holiday/i.test(String(c.name)) ? "holidays" : "regular",
        });
      }
      url = j["@odata.nextLink"];
    }
    return out;
  }

  /**
   * Graph v1.0 documents delta on calendarView only for the default calendar (`GET /me/calendarView/delta`,
   * learn.microsoft.com/graph/api/event-delta); `/me/calendars/{id}/calendarView/delta` and `/me/calendars/{id}/events/delta`
   * are beta-only. So: the default calendar uses the delta round (deltaLink cursor); every other calendar re-reads its
   * documented `GET /me/calendars/{id}/calendarView` window each time (full result, no cursor) and sync.ts reconciles by
   * etag + deletions. Both windows: -30 d…+400 d.
   */
  async sync(cal: CalendarRef, opts: { now: Date }): Promise<SyncResult> {
    const windowEnd = new Date(opts.now.getTime() + WINDOW_AHEAD_MS);
    const range = `startDateTime=${enc(new Date(opts.now.getTime() - WINDOW_BACK_MS).toISOString())}&endDateTime=${enc(windowEnd.toISOString())}`;
    const events: ProviderEvent[] = [];
    if (!cal.isPrimary) {
      let url: string | undefined = `/me/calendars/${enc(cal.providerCalendarId)}/calendarView?${range}&$top=500`;
      while (url) {
        const j = await readJson(await check(await this.req(url), "calendarView")) as G;
        for (const e of (j.value ?? []) as G[]) events.push(fromGraph(e, cal.tz));
        url = j["@odata.nextLink"];
      }
      return { events, cursor: null, full: true, windowEnd };
    }
    // A deltaLink from the old (undocumented) per-calendar delta is dropped: start a documented round.
    const link = cal.deltaLink && /\/me\/calendarView\/delta/i.test(cal.deltaLink) ? cal.deltaLink : null;
    const full = !link;
    let url: string | undefined = link ?? `/me/calendarView/delta?${range}`;
    let delta: string | null = null;
    while (url) {
      const j = await readJson(await check(await this.req(url), "calendarView/delta")) as G;
      for (const e of (j.value ?? []) as G[]) events.push(fromGraph(e, cal.tz));
      url = j["@odata.nextLink"];
      delta = j["@odata.deltaLink"] ?? delta;
    }
    return { events, cursor: delta, full, ...(full ? { windowEnd } : {}) };
  }

  async get(_cal: CalendarRef, id: string) {
    try { return fromGraph(await readJson(await check(await this.req(`/me/events/${enc(id)}`), "events.get")), _cal.tz); }
    catch (e) { if (e instanceof ProviderNotFound) return null; throw e; }
  }

  async create(cal: CalendarRef, ev: WriteEvent, _opts: WriteOpts) {
    const res = await check(await this.req(`/me/calendars/${enc(cal.providerCalendarId)}/events`, { method: "POST", body: JSON.stringify(toGraph(ev)) }), "events.create");
    return fromGraph(await readJson(res), cal.tz);
  }

  async patch(cal: CalendarRef, id: string, ev: WriteEvent, opts: WriteOpts) {
    const res = await check(await this.req(`/me/events/${enc(id)}`, { method: "PATCH", body: JSON.stringify(toGraph(ev)), headers: opts.etag ? { "if-match": opts.etag } : {} }), "events.patch");
    return fromGraph(await readJson(res), cal.tz);
  }

  async remove(_cal: CalendarRef, id: string, opts: WriteOpts) {
    const res = await this.req(`/me/events/${enc(id)}`, { method: "DELETE", headers: opts.etag ? { "if-match": opts.etag } : {} });
    if (res.status === 404) return;
    await check(res, "events.delete");
  }

  async rsvp(cal: CalendarRef, ev: { providerEventId: string }, response: "accepted" | "declined" | "tentative", o: { note?: string; notifyGuests: boolean }) {
    const verb = response === "accepted" ? "accept" : response === "declined" ? "decline" : "tentativelyAccept";
    await check(await this.req(`/me/events/${enc(ev.providerEventId)}/${verb}`, { method: "POST", body: JSON.stringify({ comment: o.note ?? "", sendResponse: o.notifyGuests }) }), `events.${verb}`);
    return response === "declined" ? null : this.get(cal, ev.providerEventId);
  }

  /** The series master (for "all"/"following" edits on an occurrence). */
  async master(id: string): Promise<G | null> {
    try { return await readJson(await check(await this.req(`/me/events/${enc(id)}`), "events.get(master)")); }
    catch (e) { if (e instanceof ProviderNotFound) return null; throw e; }
  }

  /** Ends a series the day before `date` (YYYY-MM-DD). */
  async endSeries(masterId: string, master: G, date: string) {
    const rec = master.recurrence as G | undefined;
    if (!rec) return;
    const body = { recurrence: { ...rec, range: { ...rec.range, type: "endDate", endDate: addDays(date, -1) } } };
    await check(await this.req(`/me/events/${enc(masterId)}`, { method: "PATCH", body: JSON.stringify(body) }), "events.patch(endSeries)");
  }

  async createFromMaster(cal: CalendarRef, master: G, ev: WriteEvent, fromDate: string) {
    const base = toGraph(ev);
    const rec = master.recurrence as G | undefined;
    const body = { subject: master.subject, body: master.body, location: master.location, attendees: master.attendees, start: master.start, end: master.end, isAllDay: master.isAllDay, ...base,
      ...(rec ? { recurrence: { ...rec, range: { ...rec.range, startDate: fromDate } } } : {}) };
    const res = await check(await this.req(`/me/calendars/${enc(cal.providerCalendarId)}/events`, { method: "POST", body: JSON.stringify(body) }), "events.create(following)");
    return fromGraph(await readJson(res), cal.tz);
  }

  // ---- subscriptions
  async subscribe(notificationUrl: string, clientState: string, now: Date) {
    const res = await check(await this.req("/subscriptions", { method: "POST", body: JSON.stringify({
      changeType: "created,updated,deleted", notificationUrl, lifecycleNotificationUrl: notificationUrl, resource: "me/events",
      expirationDateTime: new Date(now.getTime() + SUBSCRIPTION_TTL_MS).toISOString(), clientState,
    }) }), "subscriptions.create");
    const j = await readJson(res) as G;
    return { id: String(j.id), expiresAt: new Date(String(j.expirationDateTime)) };
  }

  async renew(subscriptionId: string, now: Date) {
    const res = await check(await this.req(`/subscriptions/${enc(subscriptionId)}`, { method: "PATCH", body: JSON.stringify({ expirationDateTime: new Date(now.getTime() + SUBSCRIPTION_TTL_MS).toISOString() }) }), "subscriptions.renew");
    const j = await readJson(res) as G;
    return new Date(String(j.expirationDateTime));
  }

  async unsubscribe(subscriptionId: string) { await this.req(`/subscriptions/${enc(subscriptionId)}`, { method: "DELETE" }).catch(() => undefined); }
}

