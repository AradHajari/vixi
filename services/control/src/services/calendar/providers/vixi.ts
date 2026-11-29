// The local Vixi calendar as a provider adapter over cal_events itself, so mutate.ts has one write path for every
// backend. Provider ids are `vx_<uuid>`; occurrences use Google's `<seriesId>_<YYYYMMDDTHHMMSSZ>` form.
import { randomUUID } from "node:crypto";
import { and, eq, isNull } from "drizzle-orm";
import type { Ctx } from "../../../context";
import { calEvents } from "../../../db/schema";
import { occurrenceStart } from "../expand";
import type { CalendarRow, EventRow } from "../store";
import type { CalendarRef, ProviderAdapter, ProviderCalendar, ProviderEvent, SyncResult, WriteEvent, WriteOpts } from "./types";
import { ProviderNotFound } from "./types";
import { addDays } from "../tz";

export function rowToProvider(r: EventRow): ProviderEvent {
  return {
    providerEventId: r.providerEventId ?? r.id, icalUid: r.icalUid, etag: r.etag, htmlLink: r.htmlLink, title: r.title, notes: r.notes, location: r.location,
    conferenceUrl: r.conferenceUrl, allDay: r.allDay, startAt: r.allDay ? null : r.startAt, endAt: r.allDay ? null : r.endAt, startDate: r.startDate, endDate: r.endDate,
    tz: r.tz, rrule: r.rrule, seriesProviderId: r.seriesProviderId, originalStart: r.originalStart, status: r.status, attendees: r.attendees ?? [],
    organizer: r.organizer ?? null, myResponse: (r.myResponse as ProviderEvent["myResponse"]) ?? null, reminders: r.reminders ?? null, color: r.color,
    transparency: r.transparency, visibility: r.visibility, providerUpdatedAt: r.providerUpdatedAt, deleted: !!r.deletedAt, raw: r.raw ?? {},
  };
}

/** WriteEvent applied over an event (used by the Vixi adapter and for pending local copies while the provider is down). */
export function applyWrite(pe: ProviderEvent, ev: WriteEvent): ProviderEvent {
  const out: ProviderEvent = { ...pe };
  if (ev.title !== undefined) out.title = ev.title;
  if (ev.notes !== undefined) out.notes = ev.notes;
  if (ev.location !== undefined) out.location = ev.location;
  if (ev.tz !== undefined) out.tz = ev.tz;
  if (ev.allDay === true || (ev.allDay === undefined && pe.allDay && ev.startDate)) {
    out.allDay = true; out.startAt = null; out.endAt = null;
    if (ev.startDate) out.startDate = ev.startDate;
    out.endDate = ev.endDate ?? (ev.startDate ? addDays(ev.startDate, 1) : out.endDate);
  } else if (ev.allDay === false || ev.startAt || ev.endAt) {
    out.allDay = false; out.startDate = null; out.endDate = null;
    if (ev.startAt) out.startAt = ev.startAt;
    if (ev.endAt) out.endAt = ev.endAt;
  }
  if (ev.attendees !== undefined) {
    const prev = new Map(pe.attendees.map((a) => [a.email.toLowerCase(), a]));
    out.attendees = ev.attendees.map((a) => ({ ...(prev.get(a.email.toLowerCase()) ?? { response: "needsAction" as const }), email: a.email, name: a.name ?? null, ...(a.optional ? { optional: true } : {}) }));
  }
  if (ev.recurrence !== undefined) out.rrule = ev.recurrence?.length ? ev.recurrence : null;
  if (ev.reminders !== undefined) out.reminders = ev.reminders;
  if (ev.color !== undefined) out.color = ev.color;
  return out;
}

export function blankEvent(id: string): ProviderEvent {
  return {
    providerEventId: id, icalUid: null, etag: null, htmlLink: null, title: "", notes: null, location: null, conferenceUrl: null, allDay: false,
    startAt: null, endAt: null, startDate: null, endDate: null, tz: null, rrule: null, seriesProviderId: null, originalStart: null, status: "confirmed",
    attendees: [], organizer: null, myResponse: null, reminders: null, color: null, transparency: null, visibility: null, providerUpdatedAt: null, deleted: false, raw: {},
  };
}

const INSTANCE_RE = /^(.+)_(\d{8})(T\d{6}Z)?$/;
export function parseProviderInstance(id: string): { seriesId: string; originalStart: Date; allDay: boolean } | null {
  const m = INSTANCE_RE.exec(id);
  if (!m) return null;
  const d = m[2]!;
  const t = m[3];
  const iso = `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}${t ? `T${t.slice(1, 3)}:${t.slice(3, 5)}:${t.slice(5, 7)}Z` : "T00:00:00Z"}`;
  return { seriesId: m[1]!, originalStart: new Date(iso), allDay: !t };
}

export class VixiCalendar implements ProviderAdapter {
  constructor(private ctx: Ctx, private cal: CalendarRow) {}

  private async row(providerEventId: string) {
    const [r] = await this.ctx.db.select().from(calEvents).where(and(eq(calEvents.calendarId, this.cal.id), eq(calEvents.providerEventId, providerEventId), isNull(calEvents.deletedAt)));
    return r ?? null;
  }

  async listCalendars(): Promise<ProviderCalendar[]> { return []; }
  async sync(_c: CalendarRef): Promise<SyncResult> { return { events: [], cursor: null, full: false }; }

  async get(_c: CalendarRef, id: string): Promise<ProviderEvent | null> {
    const r = await this.row(id);
    if (r) return rowToProvider(r);
    const inst = parseProviderInstance(id);
    if (!inst) return null;
    const m = await this.row(inst.seriesId);
    if (!m?.rrule) return null;
    const key = inst.allDay ? inst.originalStart.toISOString().slice(0, 10) : inst.originalStart.toISOString();
    const o = occurrenceStart({ ...m, startDate: m.startDate, endDate: m.endDate }, key);
    return {
      ...rowToProvider(m), providerEventId: id, rrule: null, seriesProviderId: m.providerEventId, originalStart: inst.originalStart,
      startAt: m.allDay ? null : o.start, endAt: m.allDay ? null : o.end, startDate: o.startDate ?? null, endDate: o.endDate ?? null,
    };
  }

  async create(_c: CalendarRef, ev: WriteEvent): Promise<ProviderEvent> {
    return { ...applyWrite(blankEvent(`vx_${randomUUID()}`), ev), etag: String(this.ctx.clock.now()) };
  }

  async patch(c: CalendarRef, id: string, ev: WriteEvent, _o: WriteOpts): Promise<ProviderEvent> {
    const cur = await this.get(c, id);
    if (!cur) throw new ProviderNotFound();
    return { ...applyWrite(cur, ev), etag: String(this.ctx.clock.now()) };
  }

  async remove(): Promise<void> { /* mutate.ts updates the mirror */ }

  async rsvp(c: CalendarRef, ev: { providerEventId: string }, response: "accepted" | "declined" | "tentative"): Promise<ProviderEvent | null> {
    const cur = await this.get(c, ev.providerEventId);
    return cur ? { ...cur, myResponse: response } : null;
  }

  instanceId(seriesId: string, originalStart: Date, allDay: boolean): string {
    const iso = originalStart.toISOString();
    return allDay ? `${seriesId}_${iso.slice(0, 10).replace(/-/g, "")}` : `${seriesId}_${iso.replace(/[-:]/g, "").replace(/\.\d{3}/, "")}`;
  }
}
