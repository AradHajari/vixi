// Mirror store: provider events → cal_events rows, rows → EventDto / CalendarDto.
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import type { CalAccountDto, CalendarDto, CalProvider, EventDto } from "@hermes/protocol";
import type { Ctx } from "../../context";
import { calAccounts, calCalendars, calEvents } from "../../db/schema";
import { originalKey } from "./expand";
import type { ProviderEvent } from "./providers/types";
import { dateStartUtc, validTz } from "./tz";

export type EventRow = typeof calEvents.$inferSelect;
export type CalendarRow = typeof calCalendars.$inferSelect;
export type AccountRow = typeof calAccounts.$inferSelect;

export const PALETTE = ["#4f7cff", "#e6553a", "#2fa36b", "#9b59d0", "#f0a020", "#14a0b8", "#d6458b", "#7a8a99"];

export function calendarDto(c: CalendarRow, a: AccountRow): CalendarDto {
  return {
    id: c.id, accountId: c.accountId, provider: a.provider as CalProvider, name: c.name, color: c.color, tz: c.tz, access: c.access, kind: c.kind,
    isPrimary: c.isPrimary, visible: c.visible, isDefault: c.isDefault,
  };
}

export function accountDto(a: AccountRow): CalAccountDto {
  return {
    id: a.id, provider: a.provider as CalProvider, connectionId: a.connectionId, label: a.label, status: a.status, error: a.error,
    lastSyncAt: a.lastSyncAt?.toISOString() ?? null, canWrite: a.status !== "needs_write" && a.status !== "needs_auth",
  };
}

export const canWriteCalendar = (c: CalendarRow, a: AccountRow) => (c.access === "owner" || c.access === "writer") && a.status !== "needs_write" && a.status !== "needs_auth";

export function eventDto(r: EventRow, c: CalendarRow, a: AccountRow, over: Partial<EventDto> = {}): EventDto {
  const selfOrganizer = !r.organizer || !!r.organizer.self || r.organizer.email?.toLowerCase() === c.providerCalendarId.toLowerCase() || a.provider === "vixi";
  return {
    id: r.id, calendarId: r.calendarId, provider: a.provider as CalProvider, providerEventId: r.providerEventId, htmlLink: r.htmlLink,
    title: r.title, notes: r.notes, location: r.location, conferenceUrl: r.conferenceUrl,
    start: r.startAt.toISOString(), end: r.endAt.toISOString(), allDay: r.allDay,
    ...(r.allDay && r.startDate ? { startDate: r.startDate, endDate: r.endDate ?? r.startDate } : {}),
    tz: r.tz, recurrence: r.rrule ?? null, recurringEventId: r.recurringEventId ?? r.seriesProviderId ?? null,
    originalStart: r.originalStart ? originalKey(r.allDay, r.originalStart) : null,
    status: r.status, attendees: r.attendees ?? [], organizer: r.organizer ?? null, myResponse: (r.myResponse as EventDto["myResponse"]) ?? null,
    reminders: r.reminders ?? null, color: r.color, source: r.source, syncState: r.syncState, syncError: r.syncError,
    editable: canWriteCalendar(c, a) && selfOrganizer, updatedAt: r.updatedAt.toISOString(), todoId: r.todoId,
    ...over,
  };
}

/** Columns from a provider event (all-day dates become instants at local midnight in the event/calendar tz). */
export function rowValues(pe: ProviderEvent, cal: CalendarRow, userTz: string) {
  const tz = validTz(pe.tz ?? cal.tz ?? userTz);
  let startAt = pe.startAt, endAt = pe.endAt;
  if (pe.allDay && pe.startDate) {
    startAt = new Date(dateStartUtc(pe.startDate, tz));
    endAt = new Date(dateStartUtc(pe.endDate ?? pe.startDate, tz));
    if (endAt <= startAt) endAt = new Date(startAt.getTime() + 86_400_000);
  }
  // Cancelled Google exceptions may carry no start: place them at their original start.
  startAt = startAt ?? pe.originalStart ?? new Date(0);
  endAt = endAt ?? startAt;
  return {
    providerEventId: pe.providerEventId, icalUid: pe.icalUid, etag: pe.etag, htmlLink: pe.htmlLink, title: pe.title, notes: pe.notes, location: pe.location,
    conferenceUrl: pe.conferenceUrl, startAt, endAt, allDay: pe.allDay, startDate: pe.allDay ? pe.startDate : null, endDate: pe.allDay ? pe.endDate : null,
    tz: pe.tz ?? cal.tz, rrule: pe.rrule, seriesProviderId: pe.seriesProviderId, originalStart: pe.originalStart, status: pe.status,
    attendees: pe.attendees, organizer: pe.organizer, myResponse: pe.myResponse, reminders: pe.reminders, visibility: pe.visibility, transparency: pe.transparency,
    providerUpdatedAt: pe.providerUpdatedAt, raw: pe.raw, syncState: "synced" as const, syncError: null, deletedAt: null as Date | null,
  };
}

/** Upserts a provider event into the mirror; returns the row. `extra` sets source/session/todo on first insert. */
export async function upsertEvent(ctx: Ctx, cal: CalendarRow, pe: ProviderEvent, userTz: string, extra: { id?: string; source?: EventRow["source"]; createdBySession?: string | null; todoId?: string | null; color?: string | null } = {}): Promise<EventRow> {
  const v = { ...rowValues(pe, cal, userTz), updatedAt: new Date(ctx.clock.now()) };
  if (extra.color !== undefined) Object.assign(v, { color: extra.color });
  if (extra.id) {
    const [row] = await ctx.db.update(calEvents).set(v).where(eq(calEvents.id, extra.id)).returning();
    if (row) { await linkSeries(ctx, cal.id); return row; }
  }
  const [row] = await ctx.db.insert(calEvents).values({
    ...v, userId: cal.userId, calendarId: cal.id, source: extra.source ?? "provider", createdBySession: extra.createdBySession ?? null, todoId: extra.todoId ?? null,
  }).onConflictDoUpdate({ target: [calEvents.calendarId, calEvents.providerEventId], set: v }).returning();
  if (pe.seriesProviderId) await linkSeries(ctx, cal.id);
  return row!;
}

/** Exceptions → master Vixi id (they may sync before their master). */
export async function linkSeries(ctx: Ctx, calendarId: string) {
  await ctx.db.execute(sql`update cal_events e set recurring_event_id = m.id from cal_events m
    where e.calendar_id = ${calendarId} and e.series_provider_id is not null and e.recurring_event_id is null
      and m.calendar_id = e.calendar_id and m.provider_event_id = e.series_provider_id and m.rrule is not null`);
}

export async function softDelete(ctx: Ctx, ids: string[]) {
  if (!ids.length) return;
  const now = new Date(ctx.clock.now());
  await ctx.db.update(calEvents).set({ deletedAt: now, updatedAt: now }).where(inArray(calEvents.id, ids));
  // A deleted master takes its exceptions with it.
  await ctx.db.update(calEvents).set({ deletedAt: now, updatedAt: now }).where(and(inArray(calEvents.recurringEventId, ids), isNull(calEvents.deletedAt)));
}

export async function calendarWithAccount(ctx: Ctx, userId: string, calendarId: string) {
  const [r] = await ctx.db.select({ c: calCalendars, a: calAccounts }).from(calCalendars).innerJoin(calAccounts, eq(calAccounts.id, calCalendars.accountId))
    .where(and(eq(calCalendars.id, calendarId), eq(calCalendars.userId, userId), isNull(calCalendars.deletedAt)));
  return r ?? null;
}

export async function userCalendars(ctx: Ctx, userId: string) {
  return ctx.db.select({ c: calCalendars, a: calAccounts }).from(calCalendars).innerJoin(calAccounts, eq(calAccounts.id, calCalendars.accountId))
    .where(and(eq(calCalendars.userId, userId), isNull(calCalendars.deletedAt))).orderBy(calAccounts.createdAt, sql`${calCalendars.isPrimary} desc`, calCalendars.name);
}

export const isUuid = (s: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);
