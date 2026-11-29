// Google Calendar v3 adapter: calendarList, events.list (singleEvents=false + syncToken), watch channels, writes with
// If-Match, sendUpdates, conferenceData (Meet) and freeBusy.
import { randomUUID } from "node:crypto";
import type { Attendee, Rsvp } from "@hermes/protocol";
import {
  authedFetch, check, type CalendarRef, type Fetch, type ProviderAdapter, type ProviderCalendar, type ProviderEvent, ProviderNotFound,
  readJson, type SyncResult, type TokenFn, type WriteEvent, type WriteOpts,
} from "./types";

export const GOOGLE_API = "https://www.googleapis.com/calendar/v3";
const INITIAL_LOOKBACK_MS = 180 * 86_400_000;

type G = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const enc = encodeURIComponent;
const RESP: Record<string, Rsvp> = { accepted: "accepted", declined: "declined", tentative: "tentative", needsAction: "needsAction" };

function gTime(t: G | undefined): { at: Date | null; date: string | null; tz: string | null } {
  if (!t) return { at: null, date: null, tz: null };
  if (t.date) return { at: null, date: String(t.date), tz: t.timeZone ?? null };
  return { at: t.dateTime ? new Date(String(t.dateTime)) : null, date: null, tz: t.timeZone ?? null };
}

function attendee(a: G): Attendee {
  return {
    email: String(a.email ?? ""), name: a.displayName ?? null, response: RESP[String(a.responseStatus)] ?? "needsAction",
    ...(a.organizer ? { organizer: true } : {}), ...(a.self ? { self: true } : {}), ...(a.optional ? { optional: true } : {}),
  };
}

export function fromGoogle(e: G, calTz: string | null): ProviderEvent {
  const s = gTime(e.start), en = gTime(e.end), os = gTime(e.originalStartTime);
  const attendees: Attendee[] = Array.isArray(e.attendees) ? e.attendees.map(attendee) : [];
  const self = attendees.find((a) => a.self);
  const video = e.hangoutLink ?? (Array.isArray(e.conferenceData?.entryPoints) ? e.conferenceData.entryPoints.find((p: G) => p.entryPointType === "video")?.uri : null) ?? null;
  const reminders = e.reminders?.useDefault === false && Array.isArray(e.reminders.overrides) ? e.reminders.overrides.map((o: G) => Number(o.minutes)).filter(Number.isFinite) : null;
  const status = e.status === "cancelled" ? "cancelled" : e.status === "tentative" ? "tentative" : "confirmed";
  return {
    providerEventId: String(e.id), icalUid: e.iCalUID ?? null, etag: e.etag ?? null, htmlLink: e.htmlLink ?? null,
    title: e.summary ?? (status === "cancelled" ? "" : "(No title)"), notes: e.description ?? null, location: e.location ?? null, conferenceUrl: video,
    allDay: !!s.date, startAt: s.at, endAt: en.at, startDate: s.date, endDate: en.date, tz: s.tz ?? calTz,
    rrule: Array.isArray(e.recurrence) && e.recurrence.length ? e.recurrence.map(String) : null,
    seriesProviderId: e.recurringEventId ?? null, originalStart: os.at ?? (os.date ? new Date(`${os.date}T00:00:00Z`) : null), originalStartDate: os.date,
    status, attendees, organizer: e.organizer ? attendee({ ...e.organizer, organizer: true }) : null,
    myResponse: self?.response ?? (attendees.length ? null : null), reminders, color: null,
    transparency: e.transparency ?? null, visibility: e.visibility ?? null,
    providerUpdatedAt: e.updated ? new Date(String(e.updated)) : null,
    // A cancelled single/master is a deletion; a cancelled exception (recurringEventId) is a removed occurrence.
    deleted: status === "cancelled" && !e.recurringEventId,
    raw: e,
  };
}

function timeBody(ev: WriteEvent, which: "start" | "end"): G | undefined {
  if (ev.allDay || (ev.allDay === undefined && (ev.startDate || ev.endDate))) {
    const d = which === "start" ? ev.startDate : ev.endDate;
    return d ? { date: d, dateTime: null } : undefined;
  }
  const at = which === "start" ? ev.startAt : ev.endAt;
  return at ? { dateTime: at.toISOString(), timeZone: ev.tz ?? undefined, date: null } : undefined;
}

export function toGoogle(ev: WriteEvent, existing?: G | null): G {
  const b: G = {};
  if (ev.title !== undefined) b.summary = ev.title;
  if (ev.notes !== undefined) b.description = ev.notes ?? "";
  if (ev.location !== undefined) b.location = ev.location ?? "";
  const st = timeBody(ev, "start"), en = timeBody(ev, "end");
  if (st) b.start = st;
  if (en) b.end = en;
  if (ev.attendees !== undefined) {
    // Keep response states of people already invited.
    const prev = new Map<string, G>(((existing?.attendees ?? []) as G[]).map((a) => [String(a.email).toLowerCase(), a]));
    b.attendees = ev.attendees.map((a) => ({ ...(prev.get(a.email.toLowerCase()) ?? {}), email: a.email, ...(a.name ? { displayName: a.name } : {}), ...(a.optional ? { optional: true } : {}) }));
    for (const [k, a] of prev) if (a.self && !b.attendees.some((x: G) => String(x.email).toLowerCase() === k)) b.attendees.push(a);
  }
  if (ev.recurrence !== undefined) b.recurrence = ev.recurrence ?? [];
  if (ev.reminders !== undefined) b.reminders = ev.reminders === null ? { useDefault: true } : { useDefault: false, overrides: ev.reminders.map((m) => ({ method: "popup", minutes: m })) };
  if (ev.addVideo) b.conferenceData = { createRequest: { requestId: randomUUID(), conferenceSolutionKey: { type: "hangoutsMeet" } } };
  return b;
}

function writeQuery(opts: WriteOpts, video: boolean) {
  const q = new URLSearchParams({ sendUpdates: opts.notifyGuests ? "all" : "none" });
  if (video) q.set("conferenceDataVersion", "1");
  return q.toString();
}

const CAL_KIND = (id: string): ProviderCalendar["kind"] =>
  id.includes("#holiday@") ? "holidays" : id.includes("#contacts@") ? "birthdays" : "regular";

/** "Vixi AI" mirror calendars we create carry this description. */
export const VIXI_AI_MARK = "vixi-ai-mirror";

export class GoogleCalendar implements ProviderAdapter {
  constructor(private f: Fetch, private token: TokenFn, private base = GOOGLE_API) {}

  private req(url: string, init: RequestInit = {}) {
    return authedFetch(this.f, this.token, url.startsWith("http") ? url : `${this.base}${url}`, {
      ...init, headers: { ...(init.body ? { "content-type": "application/json" } : {}), ...(init.headers as Record<string, string> | undefined) },
    });
  }

  async listCalendars(): Promise<ProviderCalendar[]> {
    const out: ProviderCalendar[] = [];
    let page: string | undefined;
    do {
      const res = await check(await this.req(`/users/me/calendarList?maxResults=250&showHidden=false${page ? `&pageToken=${enc(page)}` : ""}`), "calendarList");
      const j = await readJson(res) as G;
      for (const c of (j.items ?? []) as G[]) {
        const role = String(c.accessRole ?? "reader");
        out.push({
          providerCalendarId: String(c.id), name: String(c.summaryOverride ?? c.summary ?? c.id), color: c.backgroundColor ?? null, tz: c.timeZone ?? null,
          access: role === "owner" ? "owner" : role === "writer" ? "writer" : role === "freeBusyReader" ? "freebusy" : "reader",
          isPrimary: !!c.primary, visible: c.primary ? true : c.selected !== false,
          kind: c.description === VIXI_AI_MARK ? "vixi_ai" : CAL_KIND(String(c.id)),
        });
      }
      page = j.nextPageToken;
    } while (page);
    return out;
  }

  async sync(cal: CalendarRef, opts: { now: Date }): Promise<SyncResult> {
    const events: ProviderEvent[] = [];
    const full = !cal.syncToken;
    let page: string | undefined;
    let next: string | null = null;
    do {
      const q = new URLSearchParams({ singleEvents: "false", showDeleted: "true", maxResults: "250" });
      if (cal.syncToken) q.set("syncToken", cal.syncToken);
      else q.set("timeMin", new Date(opts.now.getTime() - INITIAL_LOOKBACK_MS).toISOString());
      if (page) q.set("pageToken", page);
      const res = await check(await this.req(`/calendars/${enc(cal.providerCalendarId)}/events?${q}`), "events.list");
      const j = await readJson(res) as G;
      for (const e of (j.items ?? []) as G[]) events.push(fromGoogle(e, cal.tz ?? j.timeZone ?? null));
      page = j.nextPageToken;
      next = j.nextSyncToken ?? next;
    } while (page);
    return { events, cursor: next, full };
  }

  async get(cal: CalendarRef, id: string): Promise<ProviderEvent | null> {
    try {
      const res = await check(await this.req(`/calendars/${enc(cal.providerCalendarId)}/events/${enc(id)}`), "events.get");
      return fromGoogle(await readJson(res), cal.tz);
    } catch (e) { if (e instanceof ProviderNotFound) return null; throw e; }
  }

  async create(cal: CalendarRef, ev: WriteEvent, opts: WriteOpts): Promise<ProviderEvent> {
    const res = await check(await this.req(`/calendars/${enc(cal.providerCalendarId)}/events?${writeQuery(opts, !!ev.addVideo)}`, { method: "POST", body: JSON.stringify(toGoogle(ev)) }), "events.insert");
    return fromGoogle(await readJson(res), cal.tz);
  }

  async patch(cal: CalendarRef, id: string, ev: WriteEvent, opts: WriteOpts): Promise<ProviderEvent> {
    const res = await check(await this.req(`/calendars/${enc(cal.providerCalendarId)}/events/${enc(id)}?${writeQuery(opts, !!ev.addVideo)}`, {
      method: "PATCH", body: JSON.stringify(toGoogle(ev, opts.existing as G | null | undefined)), headers: opts.etag ? { "if-match": opts.etag } : {},
    }), "events.patch");
    return fromGoogle(await readJson(res), cal.tz);
  }

  async remove(cal: CalendarRef, id: string, opts: WriteOpts): Promise<void> {
    const res = await this.req(`/calendars/${enc(cal.providerCalendarId)}/events/${enc(id)}?sendUpdates=${opts.notifyGuests ? "all" : "none"}`, {
      method: "DELETE", headers: opts.etag ? { "if-match": opts.etag } : {},
    });
    if (res.status === 410 || res.status === 404) return; // already gone
    await check(res, "events.delete");
  }

  async move(cal: CalendarRef, id: string, dest: CalendarRef, opts: WriteOpts): Promise<ProviderEvent> {
    const res = await check(await this.req(`/calendars/${enc(cal.providerCalendarId)}/events/${enc(id)}/move?destination=${enc(dest.providerCalendarId)}&sendUpdates=${opts.notifyGuests ? "all" : "none"}`, { method: "POST" }), "events.move");
    return fromGoogle(await readJson(res), dest.tz);
  }

  async rsvp(cal: CalendarRef, ev: { providerEventId: string; raw: Record<string, unknown> | null }, response: "accepted" | "declined" | "tentative", o: { note?: string; notifyGuests: boolean; selfEmail?: string | null }) {
    let raw = ev.raw as G | null;
    if (!raw?.attendees) raw = (await this.get(cal, ev.providerEventId))?.raw ?? null;
    const list = ((raw?.attendees ?? []) as G[]).map((a) => ({ ...a }));
    let me = list.find((a) => a.self) ?? (o.selfEmail ? list.find((a) => String(a.email).toLowerCase() === o.selfEmail!.toLowerCase()) : undefined);
    if (!me) { me = { email: o.selfEmail ?? cal.providerCalendarId, self: true }; list.push(me); }
    me.responseStatus = response;
    if (o.note !== undefined) me.comment = o.note;
    const res = await check(await this.req(`/calendars/${enc(cal.providerCalendarId)}/events/${enc(ev.providerEventId)}?sendUpdates=${o.notifyGuests ? "all" : "none"}`, {
      method: "PATCH", body: JSON.stringify({ attendees: list }),
    }), "events.patch(rsvp)");
    return fromGoogle(await readJson(res), cal.tz);
  }

  /** Un-cancels one occurrence (undo of a "this" delete). */
  async restoreInstance(cal: CalendarRef, id: string) {
    await check(await this.req(`/calendars/${enc(cal.providerCalendarId)}/events/${enc(id)}?sendUpdates=none`, { method: "PATCH", body: JSON.stringify({ status: "confirmed" }) }), "events.patch(restore)");
  }

  instanceId(seriesId: string, originalStart: Date, allDay: boolean): string {
    const iso = originalStart.toISOString();
    return allDay ? `${seriesId}_${iso.slice(0, 10).replace(/-/g, "")}` : `${seriesId}_${iso.replace(/[-:]/g, "").replace(/\.\d{3}/, "")}`;
  }

  async freeBusy(emails: string[], from: Date, to: Date) {
    const res = await check(await this.req("/freeBusy", { method: "POST", body: JSON.stringify({ timeMin: from.toISOString(), timeMax: to.toISOString(), items: emails.map((id) => ({ id })) }) }), "freeBusy");
    const j = await readJson(res) as G;
    const out: Record<string, Array<{ start: Date; end: Date }>> = {};
    for (const [email, v] of Object.entries((j.calendars ?? {}) as Record<string, G>)) {
      out[email] = ((v.busy ?? []) as G[]).map((b) => ({ start: new Date(String(b.start)), end: new Date(String(b.end)) }));
    }
    return out;
  }

  // ---- push channels
  async watch(cal: CalendarRef, address: string, channelId: string, token: string, ttlMs: number) {
    const res = await check(await this.req(`/calendars/${enc(cal.providerCalendarId)}/events/watch`, {
      method: "POST", body: JSON.stringify({ id: channelId, type: "web_hook", address, token, params: { ttl: String(Math.floor(ttlMs / 1000)) } }),
    }), "events.watch");
    const j = await readJson(res) as G;
    return { resourceId: String(j.resourceId ?? ""), expiresAt: new Date(Number(j.expiration ?? Date.now() + ttlMs)) };
  }

  async stopChannel(channelId: string, resourceId: string) {
    await this.req("/channels/stop", { method: "POST", body: JSON.stringify({ id: channelId, resourceId }) }).catch(() => undefined);
  }

  // ---- "Vixi AI" mirror calendar (mirror.ts): raw event bodies so extendedProperties travel.
  /** Expanded events (singleEvents) of a calendar in [from, to). */
  async listWindow(calendarId: string, from: Date, to: Date): Promise<G[]> {
    const out: G[] = [];
    let page: string | undefined;
    do {
      const q = new URLSearchParams({ singleEvents: "true", timeMin: from.toISOString(), timeMax: to.toISOString(), maxResults: "250" });
      if (page) q.set("pageToken", page);
      const j = await readJson(await check(await this.req(`/calendars/${enc(calendarId)}/events?${q}`), "events.list(window)")) as G;
      out.push(...((j.items ?? []) as G[]).filter((e) => e.status !== "cancelled"));
      page = j.nextPageToken;
    } while (page);
    return out;
  }

  async insertRaw(calendarId: string, body: G): Promise<G> {
    return readJson(await check(await this.req(`/calendars/${enc(calendarId)}/events?sendUpdates=none`, { method: "POST", body: JSON.stringify(body) }), "events.insert(raw)"));
  }

  async patchRaw(calendarId: string, id: string, body: G): Promise<G> {
    return readJson(await check(await this.req(`/calendars/${enc(calendarId)}/events/${enc(id)}?sendUpdates=none`, { method: "PATCH", body: JSON.stringify(body) }), "events.patch(raw)"));
  }

  /** Deletes a secondary calendar (404/410 = already gone). */
  async deleteCalendar(calendarId: string): Promise<void> {
    const res = await this.req(`/calendars/${enc(calendarId)}`, { method: "DELETE" });
    if (res.status === 404 || res.status === 410) return;
    await check(res, "calendars.delete");
  }

  /** Creates the opt-in "Vixi AI" secondary calendar. */
  async createCalendar(name: string, tz: string | null): Promise<ProviderCalendar> {
    const res = await check(await this.req("/calendars", { method: "POST", body: JSON.stringify({ summary: name, description: VIXI_AI_MARK, ...(tz ? { timeZone: tz } : {}) }) }), "calendars.insert");
    const c = await readJson(res) as G;
    return { providerCalendarId: String(c.id), name, color: null, tz: c.timeZone ?? tz, access: "owner", isPrimary: false, visible: true, kind: "vixi_ai" };
  }
}
