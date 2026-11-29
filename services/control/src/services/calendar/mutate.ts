// The single calendar write path (TIME.md §1): provider first (If-Match etag, 412 → field merge + one retry), then the
// mirror. Provider unreachable → the mirror row goes `pending` and cal_outbox retries. Every mutation records a
// `changes` row (before/after) and publishes calendar.changed. Used by REST (user), internal (agent), automations, undo.
import { type EventDto, EventInput, EventPatch } from "@hermes/protocol";
import { and, asc, eq, gte, isNull, lte } from "drizzle-orm";
import type { Ctx } from "../../context";
import { calEvents, calOutbox, todos } from "../../db/schema";
import { HttpError } from "../../lib/errors";
import { isUuid, parse } from "../../lib/validate";
import { recordChange } from "../changes";
import { adapterFor, assertCanWrite, ensureAccounts, markAccountError } from "./accounts";
import { continueRecurrence, expand, occurrenceStart, originalKey, trimRecurrence } from "./expand";
import { emitChanges, publishChanged } from "./notify";
import { GoogleCalendar } from "./providers/google";
import { MicrosoftCalendar } from "./providers/microsoft";
import {
  type CalendarRef, PreconditionFailed, type ProviderAdapter, ProviderAuthError, type ProviderEvent, ProviderNotFound, ProviderUnavailable, type WriteEvent,
} from "./providers/types";
import { applyWrite, blankEvent, rowToProvider, VixiCalendar } from "./providers/vixi";
import { resolveTarget, type Target, targetDto } from "./read";
import { getTimeSettings, userTz } from "./settings";
import { type AccountRow, type CalendarRow, type EventRow, eventDto, rowValues, softDelete, upsertEvent, userCalendars } from "./store";
import { addDays, dateStartUtc, localDate, validTz } from "./tz";

export interface Actor { kind: "user" | "agent" | "automation"; sessionId?: string | null }
export interface MutateOpts {
  /** Undo runs: don't log a new change. */ skipLog?: boolean;
  /** Outbox replay: provider errors propagate raw (no 502, no re-queue). */ fromOutbox?: boolean;
}

/** Write responses carry the change id (chat cards' Undo → POST /v1/changes/:id/undo). */
const withChange = (dto: EventDto, changeId: string | null): EventDto => (changeId ? { ...dto, changeId } : dto);
const ref = (c: CalendarRow): CalendarRef => ({ providerCalendarId: c.providerCalendarId, syncToken: c.syncToken, deltaLink: c.deltaLink, tz: c.tz });
const OUTBOX_MAX_ATTEMPTS = 8;

// ───────────────────────────── input → WriteEvent

interface Times { startAt: Date; endAt: Date; allDay: boolean; startDate: string | null; endDate: string | null }

function resolveTimes(input: Partial<EventInput>, base: Times | null, tz: string, defaultMin: number): Partial<WriteEvent> {
  const wantsAllDay = input.allDay ?? (input.startDate && !input.start ? true : base?.allDay ?? false);
  if (wantsAllDay) {
    const sd = input.startDate ?? (input.start ? localDate(Date.parse(input.start), tz) : base?.startDate ?? (base ? localDate(base.startAt.getTime(), tz) : null));
    if (!sd) throw new HttpError(400, "invalid", "startDate is required for an all-day event");
    if (input.endDate && input.endDate < sd) throw new HttpError(400, "invalid", "endDate must not be before startDate");
    let ed = input.endDate ?? (input.startDate || input.start ? null : base?.endDate ?? null);
    if (!ed || ed <= sd) ed = addDays(sd, base?.allDay && base.startDate && base.endDate && !input.endDate ? Math.max(1, Math.round((Date.parse(base.endDate) - Date.parse(base.startDate)) / 86_400_000)) : 1);
    if (base?.allDay && !input.startDate && !input.endDate && !input.start && input.allDay === undefined) return {};
    return { allDay: true, startDate: sd, endDate: ed, tz };
  }
  const touched = input.start || input.end || input.durationMin || input.allDay === false;
  if (!touched && base) return {};
  let start = input.start ? new Date(input.start) : base && !base.allDay ? base.startAt : null;
  if (!start && base?.allDay && base.startDate) start = new Date(dateStartUtc(base.startDate, tz) + 9 * 3_600_000);
  if (!start) throw new HttpError(400, "invalid", "start is required");
  let end: Date;
  if (input.end) end = new Date(input.end);
  else if (input.durationMin) end = new Date(start.getTime() + input.durationMin * 60_000);
  else if (base && !base.allDay) end = new Date(start.getTime() + (base.endAt.getTime() - base.startAt.getTime()));
  else end = new Date(start.getTime() + defaultMin * 60_000);
  if (end <= start) throw new HttpError(400, "invalid", "end must be after start");
  return { allDay: false, startAt: start, endAt: end, tz };
}

function toWrite(input: Partial<EventInput>, base: Times | null, tz: string, defaultMin: number): WriteEvent {
  const w: WriteEvent = { ...resolveTimes(input, base, tz, defaultMin) };
  if (input.title !== undefined) w.title = input.title;
  if (input.notes !== undefined) w.notes = input.notes;
  if (input.location !== undefined) w.location = input.location;
  if (input.attendees !== undefined) w.attendees = input.attendees;
  if (input.recurrence !== undefined) w.recurrence = input.recurrence;
  if (input.reminders !== undefined) w.reminders = input.reminders;
  if (input.color !== undefined) w.color = input.color;
  if (input.addVideo) w.addVideo = true;
  return w;
}

const timesOf = (r: EventRow): Times => ({ startAt: r.startAt, endAt: r.endAt, allDay: r.allDay, startDate: r.startDate, endDate: r.endDate });

/** JSON-safe WriteEvent for the outbox. */
const serializeWrite = (w: WriteEvent) => JSON.parse(JSON.stringify(w)) as Record<string, unknown>;
function deserializeWrite(o: Record<string, unknown>): WriteEvent {
  const w = { ...o } as WriteEvent & { startAt?: unknown; endAt?: unknown };
  if (typeof w.startAt === "string") w.startAt = new Date(w.startAt);
  if (typeof w.endAt === "string") w.endAt = new Date(w.endAt);
  return w as WriteEvent;
}

// ───────────────────────────── helpers

function providerError(e: unknown, a: AccountRow): never {
  if (e instanceof ProviderAuthError) {
    if (e.kind === "needs_write" && (a.provider === "google" || a.provider === "microsoft")) throw new HttpError(403, "needs_access", "Allow Vixi to edit this calendar first.", { connection: a.provider, access: "calendar_edit" });
    throw new HttpError(403, "reauth_required", `Reconnect ${a.label || a.provider} to use this calendar.`, { connection: a.provider });
  }
  if (e instanceof ProviderNotFound) throw new HttpError(404, "not_found", "That event no longer exists in the calendar.");
  if (e instanceof ProviderUnavailable) throw new HttpError(502, "upstream_error", `${a.label || a.provider} is not answering right now. Try again in a minute.`);
  throw e;
}

/** Fields `w` changes whose stored value differs from the provider's current value (a real conflict). */
function conflicts(w: WriteEvent, stored: EventRow, fresh: ProviderEvent): string[] {
  const out: string[] = [];
  const s = rowToProvider(stored);
  const eq2 = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
  if (w.title !== undefined && !eq2(s.title, fresh.title)) out.push("title");
  if (w.notes !== undefined && !eq2(s.notes, fresh.notes)) out.push("notes");
  if (w.location !== undefined && !eq2(s.location, fresh.location)) out.push("location");
  if ((w.startAt || w.endAt || w.startDate) && !(eq2(s.startAt?.getTime(), fresh.startAt?.getTime()) && eq2(s.endAt?.getTime(), fresh.endAt?.getTime()) && eq2(s.startDate, fresh.startDate))) out.push("time");
  if (w.attendees !== undefined && !eq2(s.attendees.map((a) => a.email).sort(), fresh.attendees.map((a) => a.email).sort())) out.push("attendees");
  if (w.recurrence !== undefined && !eq2(s.rrule, fresh.rrule)) out.push("recurrence");
  return out;
}

/** Provider patch with If-Match; on 412 refetch, merge (only our fields) and retry once; a real conflict is a 409. */
async function patchWithMerge(ad: ProviderAdapter, cal: CalendarRow, pid: string, w: WriteEvent, o: { etag: string | null; stored: EventRow | null; notifyGuests: boolean }, onFresh: (pe: ProviderEvent) => Promise<EventRow>) {
  try {
    return await ad.patch(ref(cal), pid, w, { etag: o.etag, notifyGuests: o.notifyGuests, existing: o.stored?.raw ?? null });
  } catch (e) {
    if (!(e instanceof PreconditionFailed)) throw e;
    const fresh = await ad.get(ref(cal), pid);
    if (!fresh) throw new ProviderNotFound();
    const stored = await onFresh(fresh);
    const clash = o.stored ? conflicts(w, o.stored, fresh) : [];
    if (clash.length) throw new HttpError(409, "conflict", "This event was changed somewhere else. Review it and try again.", { fields: clash, current: stored.id });
    try {
      return await ad.patch(ref(cal), pid, w, { etag: fresh.etag, notifyGuests: o.notifyGuests, existing: fresh.raw });
    } catch (e2) {
      if (e2 instanceof PreconditionFailed) throw new HttpError(409, "conflict", "This event keeps changing somewhere else. Try again.");
      throw e2;
    }
  }
}

async function log(ctx: Ctx, userId: string, actor: Actor, opts: MutateOpts, op: string, entityId: string, summary: string, before: unknown, after: unknown) {
  if (opts.skipLog) return null;
  return recordChange(ctx, { userId, entity: "event", entityId, op, actor: actor.kind, sessionId: actor.sessionId ?? null, summary, before: (before ?? null) as Record<string, unknown> | null, after: (after ?? null) as Record<string, unknown> | null });
}

async function finish(ctx: Ctx, userId: string, actor: Actor, kind: "created" | "updated" | "cancelled", dto: EventDto | null, eventId: string, calendarId: string, changeId: string | null) {
  await publishChanged(ctx, userId, { calendarIds: [calendarId], eventIds: [eventId], actor: actor.kind, ...(changeId ? { changeId } : {}), ...(dto ? { from: dto.start, to: dto.end } : {}) });
  await emitChanges(ctx, [{ userId, kind, event: dto, eventId, calendarId, actor: actor.kind, changeId }]);
}

/** Time blocks: an event created with `todoId` (UI drag-to-grid, plan-day accept, agent todo_id) links the todo, and
 * deleting that event unlinks it, so plan-day / "scheduled" state stay right whichever route made the block. */
async function linkTodo(ctx: Ctx, userId: string, link: { todoId: string; eventId: string; day?: string } | { unlinkEventId: string }) {
  const at = new Date(ctx.clock.now());
  const rows = "todoId" in link
    ? await ctx.db.update(todos).set({ scheduledEventId: link.eventId, updatedAt: at }).where(and(eq(todos.id, link.todoId), eq(todos.userId, userId))).returning({ id: todos.id, plannedFor: todos.plannedFor })
    : await ctx.db.update(todos).set({ scheduledEventId: null, updatedAt: at }).where(and(eq(todos.userId, userId), eq(todos.scheduledEventId, link.unlinkEventId))).returning({ id: todos.id, plannedFor: todos.plannedFor });
  if ("todoId" in link && link.day) for (const r of rows) if (!r.plannedFor) await ctx.db.update(todos).set({ plannedFor: link.day }).where(eq(todos.id, r.id));
  if (rows.length) await ctx.events.event(userId, "todo.changed", { ids: rows.map((r) => r.id) });
}

async function defaultCalendar(ctx: Ctx, userId: string) {
  await ensureAccounts(ctx, userId);
  const cals = await userCalendars(ctx, userId);
  return cals.find((x) => x.c.isDefault) ?? cals.find((x) => x.a.provider === "vixi")!;
}

const reread = async (ctx: Ctx, id: string) => (await ctx.db.select().from(calEvents).where(eq(calEvents.id, id)))[0]!;
const label = (t: string) => `“${t.length > 60 ? `${t.slice(0, 57)}…` : t}”`;

// ───────────────────────────── create

export async function createEvent(ctx: Ctx, userId: string, body: unknown, actor: Actor, opts: MutateOpts = {}): Promise<EventDto> {
  const input = parse(EventInput, body);
  const x = input.calendarId ? (await userCalendars(ctx, userId)).find((k) => k.c.id === input.calendarId) : await defaultCalendar(ctx, userId);
  if (!x) throw new HttpError(404, "not_found", "Calendar not found");
  const { c, a } = x;
  await assertCanWrite(ctx, a, c);
  const settings = await getTimeSettings(ctx, userId);
  const tz = validTz(input.tz ?? c.tz ?? (await userTz(ctx, userId)));
  const w = toWrite(input, null, tz, settings.defaultDurationMin);
  const ad = await adapterFor(ctx, a, c);
  const extra = { source: actor.kind, createdBySession: actor.sessionId ?? null, todoId: input.todoId ?? null, color: input.color };
  let row: EventRow;
  try {
    const pe = await ad.create(ref(c), w, { notifyGuests: !!input.notifyGuests });
    row = await upsertEvent(ctx, c, a.provider === "vixi" ? { ...pe, color: input.color ?? null } : pe, tz, extra);
  } catch (e) {
    if (!(e instanceof ProviderUnavailable)) providerError(e, a);
    // Provider down: keep a pending local copy; the outbox creates it at the provider later.
    const local = applyWrite(blankEvent(""), w);
    const [r] = await ctx.db.insert(calEvents).values({
      ...rowValues(local, c, tz), providerEventId: null, userId, calendarId: c.id,
      source: actor.kind, createdBySession: actor.sessionId ?? null, todoId: input.todoId ?? null, syncState: "pending", syncError: String((e as Error).message).slice(0, 300),
    }).returning();
    row = r!;
    await ctx.db.insert(calOutbox).values({ userId, nextAttemptAt: new Date(ctx.clock.now()), eventId: row.id, op: "create", payload: { write: serializeWrite(w), notifyGuests: !!input.notifyGuests } });
  }
  const dto = eventDto(row, c, a);
  if (input.todoId) await linkTodo(ctx, userId, { todoId: input.todoId, eventId: row.id, day: dto.allDay ? dto.startDate : localDate(row.startAt!.getTime(), tz) });
  const changeId = await log(ctx, userId, actor, opts, "create", row.id, `Created ${label(dto.title)}`, null, dto);
  await finish(ctx, userId, actor, "created", dto, row.id, c.id, changeId);
  return withChange(dto, changeId);
}

// ───────────────────────────── update

export async function updateEvent(ctx: Ctx, userId: string, id: string, body: unknown, actor: Actor, opts: MutateOpts = {}): Promise<EventDto> {
  const patch = parse(EventPatch, body);
  const t = await resolveTarget(ctx, userId, id);
  await assertCanWrite(ctx, t.a, t.c);
  const before = targetDto(t);
  const settings = await getTimeSettings(ctx, userId);
  const tz = validTz(patch.tz ?? t.row.tz ?? t.c.tz ?? (await userTz(ctx, userId)));

  // Move to another calendar (non-recurring only), then apply the rest.
  if (patch.calendarId && patch.calendarId !== t.c.id) {
    if (t.instanceKey || t.row.rrule || t.master || t.row.seriesProviderId) throw new HttpError(400, "invalid", "Move a whole recurring series from its calendar app for now.");
    return moveEvent(ctx, userId, t, patch, actor, opts, before);
  }

  const { scope } = patch;
  const ad = await adapterFor(ctx, t.a, t.c);
  const isMs = t.a.provider === "microsoft";
  const recurring = !!(t.instanceKey || t.master || t.row.rrule || (isMs && t.row.seriesProviderId));

  try {
    let result: EventRow;
    let op = "update";
    let after: Record<string, unknown> = {};
    if (!recurring || (scope === "this" && !t.instanceKey && !t.row.rrule) || (isMs && scope === "this")) {
      // Plain event, an exception row, or one Graph occurrence.
      result = await plainPatch(ctx, userId, ad, t, patch, tz, settings.defaultDurationMin);
    } else if (isMs) {
      result = await msSeriesEdit(ctx, ad as MicrosoftCalendar, t, patch, tz, settings.defaultDurationMin);
      op = scope === "following" ? "split" : "update";
    } else {
      const master = t.master ?? t.row;
      const key = t.instanceKey ?? (t.master && t.row.originalStart ? originalKey(t.row.allDay, t.row.originalStart) : null);
      const effScope = !key ? "all" : scope;
      if (effScope === "this") {
        const occ = occurrenceStart(master, key!);
        const base: Times = { startAt: occ.start, endAt: occ.end, allDay: master.allDay, startDate: occ.startDate ?? null, endDate: occ.endDate ?? null };
        const w = toWrite(patch, base, tz, settings.defaultDurationMin);
        const pid = instanceProviderId(ad, master, key!);
        const pe = await ad.patch(ref(t.c), pid, w, { notifyGuests: !!patch.notifyGuests, existing: master.raw });
        result = await upsertEvent(ctx, t.c, { ...pe, seriesProviderId: pe.seriesProviderId ?? master.providerEventId, originalStart: pe.originalStart ?? occOriginal(master, key!) }, tz, { color: patch.color });
        after = { exceptionId: result.id };
      } else if (effScope === "all" || isFirstOccurrence(master, key!)) {
        result = await seriesPatch(ctx, ad, t.c, master, key, patch, tz, settings.defaultDurationMin);
      } else {
        const r = await splitSeries(ctx, ad, t.c, master, key!, patch, tz, settings.defaultDurationMin);
        result = r.created;
        op = "split";
        after = { masterId: master.id, oldRecurrence: master.rrule, newMasterId: r.created.id };
      }
    }
    const fresh = await reread(ctx, result.id);
    const dto = t.instanceKey && fresh.id === t.row.id ? targetDto({ ...t, row: fresh }) : eventDto(fresh, t.c, t.a);
    const changeId = await log(ctx, userId, actor, opts, op, dto.id, `${op === "split" ? "Changed following" : "Updated"} ${label(dto.title)}`, { ...before, scope }, { ...dto, ...after, scope });
    await finish(ctx, userId, actor, "updated", dto, dto.id, t.c.id, changeId);
    return withChange(dto, changeId);
  } catch (e) {
    if (e instanceof HttpError) throw e;
    if (opts.fromOutbox) throw e;
    if (e instanceof ProviderUnavailable && recurring) {
      // Recurring scope edits can't be applied locally with confidence: keep the intent, show the row pending, replay later.
      return queueScoped(ctx, userId, t, "update", { targetId: id, body: { ...patch }, scope }, actor, e);
    }
    if (e instanceof ProviderUnavailable && !recurring && t.row.providerEventId) {
      // Pending local edit; the outbox replays it.
      const w = toWrite(patch, timesOf(t.row), tz, settings.defaultDurationMin);
      const local = applyWrite(rowToProvider(t.row), w);
      const row = await upsertEvent(ctx, t.c, local, tz, { id: t.row.id });
      await ctx.db.update(calEvents).set({ syncState: "pending", syncError: e.message.slice(0, 300) }).where(eq(calEvents.id, row.id));
      await ctx.db.insert(calOutbox).values({ userId, nextAttemptAt: new Date(ctx.clock.now()), eventId: row.id, op: "update", payload: { providerEventId: t.row.providerEventId, write: serializeWrite(w), notifyGuests: !!patch.notifyGuests } });
      const dto = eventDto(await reread(ctx, row.id), t.c, t.a);
      const changeId = await log(ctx, userId, actor, opts, "update", dto.id, `Updated ${label(dto.title)}`, { ...before, scope }, { ...dto, scope });
      await finish(ctx, userId, actor, "updated", dto, dto.id, t.c.id, changeId);
      return withChange(dto, changeId);
    }
    if (e instanceof ProviderAuthError) await markAccountError(ctx, t.a.id, e);
    providerError(e, t.a);
  }
}

function occOriginal(m: EventRow, key: string): Date { return m.allDay ? new Date(`${key}T00:00:00Z`) : new Date(key); }
function instanceProviderId(ad: ProviderAdapter, m: EventRow, key: string) {
  if (!ad.instanceId || !m.providerEventId) throw new HttpError(400, "invalid", "This calendar can't change one occurrence.");
  return ad.instanceId(m.providerEventId, occOriginal(m, key), m.allDay);
}
function isFirstOccurrence(m: EventRow, key: string) {
  const first = expand(m, new Date(m.startAt.getTime() - 1000), new Date(m.startAt.getTime() + 400 * 86_400_000))[0];
  return !first || first.originalStart === key;
}

async function plainPatch(ctx: Ctx, _userId: string, ad: ProviderAdapter, t: Target, patch: EventPatch, tz: string, defMin: number) {
  if (!t.row.providerEventId) throw new ProviderUnavailable("event not yet at provider");
  const w = toWrite(patch, timesOf(t.row), tz, defMin);
  const pe = await patchWithMerge(ad, t.c, t.row.providerEventId, w, { etag: patch.etag ?? t.row.etag, stored: t.row, notifyGuests: !!patch.notifyGuests },
    (fresh) => upsertEvent(ctx, t.c, fresh, tz, { id: t.row.id }));
  return upsertEvent(ctx, t.c, { ...pe, seriesProviderId: pe.seriesProviderId ?? t.row.seriesProviderId, originalStart: pe.originalStart ?? t.row.originalStart }, tz, { id: t.row.id, color: patch.color });
}

/** "All": patch the master; an occurrence's time change shifts the whole series by the same delta. */
async function seriesPatch(ctx: Ctx, ad: ProviderAdapter, c: CalendarRow, m: EventRow, key: string | null, patch: EventPatch, tz: string, defMin: number) {
  let input: Partial<EventInput> = { ...patch };
  if (key && (patch.start || patch.end || patch.durationMin) && !m.allDay) {
    const occ = occurrenceStart(m, key);
    const ns = patch.start ? Date.parse(patch.start) : occ.start.getTime();
    const ne = patch.end ? Date.parse(patch.end) : patch.durationMin ? ns + patch.durationMin * 60_000 : ns + (occ.end.getTime() - occ.start.getTime());
    const shift = ns - occ.start.getTime();
    input = { ...patch, start: new Date(m.startAt.getTime() + shift).toISOString(), end: new Date(m.startAt.getTime() + shift + (ne - ns)).toISOString(), durationMin: undefined };
  }
  if (key && m.allDay && patch.startDate) {
    const shiftDays = Math.round((Date.parse(patch.startDate) - Date.parse(key)) / 86_400_000);
    input = { ...patch, startDate: addDays(m.startDate!, shiftDays), endDate: patch.endDate ? addDays(m.endDate!, shiftDays + Math.round((Date.parse(patch.endDate) - Date.parse(addDays(key, Math.round((Date.parse(m.endDate!) - Date.parse(m.startDate!)) / 86_400_000)))) / 86_400_000)) : addDays(m.endDate!, shiftDays) };
  }
  const w = toWrite(input, timesOf(m), tz, defMin);
  if (w.startAt && !w.recurrence && m.rrule) w.recurrence = m.rrule; // Google needs recurrence with a start change on masters
  const pe = await patchWithMerge(ad, c, m.providerEventId!, w, { etag: patch.etag ?? m.etag, stored: m, notifyGuests: !!patch.notifyGuests }, (fresh) => upsertEvent(ctx, c, fresh, tz, { id: m.id }));
  const out = await upsertEvent(ctx, c, pe, tz, { id: m.id, color: patch.color });
  // "All events" on the Vixi calendar: exceptions follow the series for the fields they didn't override (what Google
  // does server-side; the provider sync brings those back for Google/Graph).
  if (ad instanceof VixiCalendar) {
    const cols = { title: calEvents.title, location: calEvents.location, notes: calEvents.notes, color: calEvents.color } as const;
    for (const k of Object.keys(cols) as Array<keyof typeof cols>) {
      if (patch[k] === undefined || patch[k] === m[k]) continue;
      await ctx.db.update(calEvents).set({ [k]: patch[k] ?? null, updatedAt: new Date(ctx.clock.now()) })
        .where(and(eq(calEvents.recurringEventId, m.id), isNull(calEvents.deletedAt), m[k] === null ? isNull(cols[k]) : eq(cols[k], m[k] as string)));
    }
  }
  return out;
}

/** "This and following": end the old series before the occurrence and start a new series there with the patch. */
async function splitSeries(ctx: Ctx, ad: ProviderAdapter, c: CalendarRow, m: EventRow, key: string, patch: EventPatch, tz: string, defMin: number) {
  const occ = occurrenceStart(m, key);
  const base: Times = { startAt: occ.start, endAt: occ.end, allDay: m.allDay, startDate: occ.startDate ?? null, endDate: occ.endDate ?? null };
  const cont = continueRecurrence(m, occ.start);
  const fromMaster: Partial<EventInput> = {
    title: m.title, notes: m.notes, location: m.location, reminders: m.reminders,
    attendees: (m.attendees ?? []).filter((x) => !x.self).map((x) => ({ email: x.email, ...(x.name ? { name: x.name } : {}), ...(x.optional ? { optional: true } : {}) })),
    recurrence: cont,
  };
  const w = toWrite({ ...fromMaster, ...stripUndef(patch), recurrence: patch.recurrence !== undefined ? patch.recurrence : cont }, base, tz, defMin);
  if (!w.startAt && !w.startDate) Object.assign(w, m.allDay ? { allDay: true, startDate: occ.startDate, endDate: occ.endDate } : { allDay: false, startAt: occ.start, endAt: occ.end, tz });
  // Old series ends before this occurrence.
  const trimmed = trimRecurrence(m.rrule ?? [], occ.start, m.allDay);
  const pe = await patchWithMerge(ad, c, m.providerEventId!, { recurrence: trimmed }, { etag: m.etag, stored: null, notifyGuests: !!patch.notifyGuests }, (fresh) => upsertEvent(ctx, c, fresh, tz, { id: m.id }));
  await upsertEvent(ctx, c, pe, tz, { id: m.id });
  // Exceptions at/after the split belong to the new series now: drop them locally (the provider cancels them).
  const ex = await ctx.db.select({ id: calEvents.id }).from(calEvents).where(and(eq(calEvents.recurringEventId, m.id), gte(calEvents.originalStart, occ.start), isNull(calEvents.deletedAt)));
  await softDelete(ctx, ex.map((e) => e.id));
  const npe = await ad.create(ref(c), w, { notifyGuests: !!patch.notifyGuests });
  const created = await upsertEvent(ctx, c, npe, tz, { source: m.source, color: patch.color ?? m.color });
  return { created };
}

const stripUndef = <T extends object>(o: T) => Object.fromEntries(Object.entries(o).filter(([k, v]) => v !== undefined && k !== "scope" && k !== "etag")) as Partial<T>;

/** Graph series edits on an occurrence: "all" patches the series master; "following" ends it and creates a new series. */
async function msSeriesEdit(ctx: Ctx, ad: MicrosoftCalendar, t: Target, patch: EventPatch, tz: string, defMin: number) {
  const seriesId = t.row.seriesProviderId!;
  const master = await ad.master(seriesId);
  if (!master) throw new ProviderNotFound();
  const w = toWrite(patch, timesOf(t.row), tz, defMin);
  if (patch.scope === "following") {
    const date = localDate(t.row.startAt.getTime(), tz);
    await ad.endSeries(seriesId, master, date);
    const pe = await ad.createFromMaster(ref(t.c), master, w, date);
    const { syncCalendar } = await import("./sync");
    await syncCalendar(ctx, t.c.id).catch(() => undefined);
    return upsertEvent(ctx, t.c, pe, tz);
  }
  // "all": time changes shift the master by the occurrence's delta.
  if (w.startAt && t.row.startAt) {
    const shift = w.startAt.getTime() - t.row.startAt.getTime();
    const ms = Date.parse(`${String(master.start?.dateTime).replace(/\.\d+$/, "")}Z`);
    const dur = (w.endAt?.getTime() ?? 0) - w.startAt.getTime();
    w.startAt = new Date(ms + shift);
    w.endAt = new Date(ms + shift + dur);
  }
  await ad.patch(ref(t.c), seriesId, w, { etag: null });
  const { syncCalendar } = await import("./sync");
  await syncCalendar(ctx, t.c.id).catch(() => undefined);
  return reread(ctx, t.row.id);
}

async function moveEvent(ctx: Ctx, userId: string, t: Target, patch: EventPatch, actor: Actor, opts: MutateOpts, before: EventDto) {
  const dest = (await userCalendars(ctx, userId)).find((k) => k.c.id === patch.calendarId);
  if (!dest) throw new HttpError(404, "not_found", "Calendar not found");
  await assertCanWrite(ctx, dest.a, dest.c);
  const tz = validTz(patch.tz ?? t.row.tz ?? (await userTz(ctx, userId)));
  const settings = await getTimeSettings(ctx, userId);
  try {
    let row: EventRow;
    const src = await adapterFor(ctx, t.a, t.c);
    if (dest.a.id === t.a.id && src.move && t.row.providerEventId) {
      const moved = await src.move(ref(t.c), t.row.providerEventId, ref(dest.c), { notifyGuests: !!patch.notifyGuests });
      await ctx.db.update(calEvents).set({ calendarId: dest.c.id }).where(eq(calEvents.id, t.row.id));
      row = await upsertEvent(ctx, dest.c, moved, tz, { id: t.row.id });
    } else {
      // Across accounts: create in the destination, then remove from the source; the Vixi id stays the same.
      const da = await adapterFor(ctx, dest.a, dest.c);
      const merged = applyWrite(rowToProvider(t.row), {});
      const w: WriteEvent = {
        title: merged.title, notes: merged.notes, location: merged.location, allDay: merged.allDay, startAt: merged.startAt ?? undefined, endAt: merged.endAt ?? undefined,
        startDate: merged.startDate ?? undefined, endDate: merged.endDate ?? undefined, tz, reminders: merged.reminders,
        attendees: merged.attendees.filter((x) => !x.self).map((x) => ({ email: x.email, name: x.name, optional: x.optional })),
      };
      const pe = await da.create(ref(dest.c), w, { notifyGuests: !!patch.notifyGuests });
      if (t.row.providerEventId) await src.remove(ref(t.c), t.row.providerEventId, { notifyGuests: !!patch.notifyGuests });
      await ctx.db.update(calEvents).set({ calendarId: dest.c.id, providerEventId: null }).where(eq(calEvents.id, t.row.id));
      row = await upsertEvent(ctx, dest.c, pe, tz, { id: t.row.id });
    }
    const rest = stripUndef({ ...patch, calendarId: undefined });
    if (Object.keys(rest).length) {
      const t2 = await resolveTarget(ctx, userId, row.id);
      const ad2 = await adapterFor(ctx, t2.a, t2.c);
      row = await plainPatch(ctx, userId, ad2, t2, { ...rest, scope: "this" } as EventPatch, tz, settings.defaultDurationMin);
    }
    const dto = eventDto(await reread(ctx, row.id), dest.c, dest.a);
    const changeId = await log(ctx, userId, actor, opts, "update", dto.id, `Moved ${label(dto.title)} to ${dest.c.name}`, { ...before, scope: "this" }, { ...dto, scope: "this" });
    await publishChanged(ctx, userId, { calendarIds: [t.c.id, dest.c.id], eventIds: [dto.id], actor: actor.kind, ...(changeId ? { changeId } : {}) });
    await emitChanges(ctx, [{ userId, kind: "updated", event: dto, eventId: dto.id, calendarId: dest.c.id, actor: actor.kind, changeId }]);
    return withChange(dto, changeId);
  } catch (e) {
    if (e instanceof HttpError) throw e;
    providerError(e, dest.a);
  }
}

// ───────────────────────────── delete

export interface DeleteArgs { scope?: "this" | "following" | "all"; notifyGuests?: boolean }

export async function deleteEvent(ctx: Ctx, userId: string, id: string, args: DeleteArgs, actor: Actor, opts: MutateOpts = {}): Promise<{ ok: true; changeId: string | null }> {
  const scope = args.scope ?? "this";
  const t = await resolveTarget(ctx, userId, id);
  await assertCanWrite(ctx, t.a, t.c);
  const before = targetDto(t);
  const tz = validTz(t.row.tz ?? t.c.tz ?? (await userTz(ctx, userId)));
  const ad = await adapterFor(ctx, t.a, t.c);
  const notifyGuests = !!args.notifyGuests;
  const isMs = t.a.provider === "microsoft";
  const recurringDel = !!(t.master || t.instanceKey || t.row.rrule || (isMs && t.row.seriesProviderId));
  let op = "delete";
  let after: Record<string, unknown> | null = null;
  try {
    const master = t.master ?? (t.row.rrule ? t.row : null);
    const key = t.instanceKey ?? (t.master && t.row.originalStart ? originalKey(t.row.allDay, t.row.originalStart) : null);
    if (isMs && t.row.seriesProviderId && scope !== "this") {
      const ms = ad as MicrosoftCalendar;
      if (scope === "all") await ms.remove(ref(t.c), t.row.seriesProviderId, { notifyGuests });
      else { const m = await ms.master(t.row.seriesProviderId); if (m) await ms.endSeries(t.row.seriesProviderId, m, localDate(t.row.startAt.getTime(), tz)); }
      const sib = await ctx.db.select({ id: calEvents.id }).from(calEvents).where(and(eq(calEvents.calendarId, t.c.id), eq(calEvents.seriesProviderId, t.row.seriesProviderId), isNull(calEvents.deletedAt),
        ...(scope === "following" ? [gte(calEvents.startAt, t.row.startAt)] : [])));
      await softDelete(ctx, sib.map((s) => s.id));
      op = scope === "all" ? "delete" : "trim";
    } else if (!master || (scope === "this" && !key && !t.row.rrule)) {
      // Single event / exception row / one Graph occurrence.
      if (t.row.providerEventId) {
        try { await ad.remove(ref(t.c), t.row.providerEventId, { etag: null, notifyGuests }); }
        catch (e) {
          if (!(e instanceof ProviderUnavailable) || t.master) throw e;
          await ctx.db.insert(calOutbox).values({ userId, nextAttemptAt: new Date(ctx.clock.now()), eventId: t.row.id, op: "delete", payload: { providerEventId: t.row.providerEventId, notifyGuests } });
        }
      }
      if (t.master) await ctx.db.update(calEvents).set({ status: "cancelled", updatedAt: new Date(ctx.clock.now()) }).where(eq(calEvents.id, t.row.id));
      else await softDelete(ctx, [t.row.id]);
      if (t.master) { op = "cancel"; after = { exceptionId: t.row.id }; }
    } else if (scope === "this" && key) {
      const pid = instanceProviderId(ad, master, key);
      await ad.remove(ref(t.c), pid, { notifyGuests });
      const occ = occurrenceStart(master, key);
      const row = await upsertEvent(ctx, t.c, {
        ...rowToProvider(master), providerEventId: pid, rrule: null, seriesProviderId: master.providerEventId, originalStart: occOriginal(master, key), status: "cancelled",
        startAt: master.allDay ? null : occ.start, endAt: master.allDay ? null : occ.end, startDate: occ.startDate ?? null, endDate: occ.endDate ?? null, etag: null, raw: {},
      }, tz);
      op = "cancel";
      after = { exceptionId: row.id };
    } else if (scope === "following" && key && !isFirstOccurrence(master, key)) {
      const occ = occurrenceStart(master, key);
      const trimmed = trimRecurrence(master.rrule ?? [], occ.start, master.allDay);
      const pe = await ad.patch(ref(t.c), master.providerEventId!, { recurrence: trimmed }, { notifyGuests });
      await upsertEvent(ctx, t.c, pe, tz, { id: master.id });
      const ex = await ctx.db.select({ id: calEvents.id }).from(calEvents).where(and(eq(calEvents.recurringEventId, master.id), gte(calEvents.originalStart, occ.start), isNull(calEvents.deletedAt)));
      await softDelete(ctx, ex.map((e) => e.id));
      op = "trim";
      after = { masterId: master.id, oldRecurrence: master.rrule };
    } else {
      if (master.providerEventId) await ad.remove(ref(t.c), master.providerEventId, { notifyGuests });
      await softDelete(ctx, [master.id]);
    }
  } catch (e) {
    if (e instanceof HttpError) throw e;
    if (opts.fromOutbox) throw e;
    if (e instanceof ProviderUnavailable && recurringDel) {
      await queueScoped(ctx, userId, t, "delete", { targetId: id, scope, notifyGuests }, actor, e);
      return { ok: true, changeId: null };
    }
    providerError(e, t.a);
  }
  if (op === "delete" && !t.master && !t.instanceKey && t.row.todoId) await linkTodo(ctx, userId, { unlinkEventId: t.row.id });
  const masterBefore = op === "delete" && (t.master || t.instanceKey) ? eventDto(t.master ?? t.row, t.c, t.a) : null;
  const changeId = await log(ctx, userId, actor, opts, op, before.id, `Deleted ${label(before.title)}${scope !== "this" && op !== "delete" ? "" : ""}`, { ...(masterBefore ?? before), scope }, after);
  await finish(ctx, userId, actor, "cancelled", null, before.id, t.c.id, changeId);
  return { ok: true, changeId };
}

// ───────────────────────────── RSVP

export async function rsvp(ctx: Ctx, userId: string, id: string, body: { response: "accepted" | "declined" | "tentative"; note?: string; notifyGuests?: boolean }, actor: Actor, opts: MutateOpts = {}): Promise<EventDto> {
  const t = await resolveTarget(ctx, userId, id);
  const before = targetDto(t);
  const tz = validTz(t.row.tz ?? t.c.tz ?? (await userTz(ctx, userId)));
  const ad = await adapterFor(ctx, t.a, t.c);
  try {
    const pid = t.instanceKey ? instanceProviderId(ad, t.row, t.instanceKey) : t.row.providerEventId!;
    const pe = await ad.rsvp(ref(t.c), { providerEventId: pid, raw: t.row.raw ?? null }, body.response, { note: body.note, notifyGuests: body.notifyGuests ?? true, selfEmail: t.a.label.includes("@") ? t.a.label : null });
    let row: EventRow;
    if (pe) row = await upsertEvent(ctx, t.c, t.instanceKey ? { ...pe, seriesProviderId: pe.seriesProviderId ?? t.row.providerEventId, originalStart: pe.originalStart ?? occOriginal(t.row, t.instanceKey) } : pe, tz, t.instanceKey ? {} : { id: t.row.id });
    else { await ctx.db.update(calEvents).set({ myResponse: body.response }).where(eq(calEvents.id, t.row.id)); row = await reread(ctx, t.row.id); }
    const dto = t.instanceKey && row.id === t.row.id ? targetDto({ ...t, row }) : eventDto(row, t.c, t.a);
    const changeId = await log(ctx, userId, actor, opts, "rsvp", dto.id, `${body.response === "accepted" ? "Accepted" : body.response === "declined" ? "Declined" : "Maybe for"} ${label(dto.title)}`, { myResponse: before.myResponse, id: before.id }, { myResponse: body.response, id: dto.id });
    await finish(ctx, userId, actor, "updated", dto, dto.id, t.c.id, changeId);
    return withChange(dto, changeId);
  } catch (e) {
    if (e instanceof HttpError) throw e;
    providerError(e, t.a);
  }
}

/** Restores a cancelled occurrence (undo of a "this" delete): Google patch status back; Vixi drops the cancellation. */
export async function restoreOccurrence(ctx: Ctx, userId: string, exceptionId: string) {
  const [r] = await ctx.db.select().from(calEvents).where(and(eq(calEvents.id, exceptionId), eq(calEvents.userId, userId)));
  if (!r) throw new HttpError(404, "not_found", "Event not found");
  const x = (await userCalendars(ctx, userId)).find((k) => k.c.id === r.calendarId);
  if (!x) throw new HttpError(404, "not_found", "Calendar not found");
  if (x.a.provider === "google" && r.providerEventId) {
    const g = (await adapterFor(ctx, x.a, x.c)) as GoogleCalendar;
    await g.restoreInstance(ref(x.c), r.providerEventId);
  }
  await softDelete(ctx, [r.id]);
  await publishChanged(ctx, userId, { calendarIds: [r.calendarId], eventIds: [r.id], actor: "user" });
}

// ───────────────────────────── outbox

/** Payload of a queued recurring (scoped) edit: replayed through updateEvent/deleteEvent when the provider is back. */
interface ScopedPayload { scoped: true; targetId: string; scope?: string; body?: Record<string, unknown>; notifyGuests?: boolean; actor: Actor }

async function queueScoped(ctx: Ctx, userId: string, t: Target, op: "update" | "delete", p: Omit<ScopedPayload, "scoped" | "actor">, actor: Actor, e: Error): Promise<EventDto> {
  const msg = `Waiting for ${t.a.label || t.a.provider}: ${e.message}`.slice(0, 300);
  await ctx.db.update(calEvents).set({ syncState: "pending", syncError: msg, updatedAt: new Date(ctx.clock.now()) }).where(eq(calEvents.id, t.row.id));
  const payload: ScopedPayload = { scoped: true, ...p, actor: { kind: actor.kind, sessionId: actor.sessionId ?? null } };
  await ctx.db.insert(calOutbox).values({ userId, nextAttemptAt: new Date(ctx.clock.now()), eventId: t.row.id, op, payload: payload as unknown as Record<string, unknown> });
  const dto = targetDto({ ...t, row: await reread(ctx, t.row.id) });
  await publishChanged(ctx, userId, { calendarIds: [t.c.id], eventIds: [dto.id], actor: actor.kind });
  return dto;
}

/** Replays pending provider writes; after OUTBOX_MAX_ATTEMPTS the row turns `error` ("Couldn't save to Google"). */
export async function retryOutbox(ctx: Ctx, limit = 50): Promise<number> {
  const now = new Date(ctx.clock.now());
  const due = await ctx.db.select().from(calOutbox).where(lte(calOutbox.nextAttemptAt, now)).orderBy(asc(calOutbox.createdAt)).limit(limit);
  let done = 0;
  const blocked = new Set<string>(); // keep per-event order: a failed entry holds back later ones this pass
  for (const o of due) {
    if (blocked.has(o.eventId)) continue;
    const [ev] = await ctx.db.select().from(calEvents).where(eq(calEvents.id, o.eventId));
    const x = ev ? (await userCalendars(ctx, o.userId)).find((k) => k.c.id === ev.calendarId) : undefined;
    if (!ev || !x) { await ctx.db.delete(calOutbox).where(eq(calOutbox.id, o.id)); continue; }
    const tz = validTz(ev.tz ?? x.c.tz ?? "UTC");
    try {
      const ad = await adapterFor(ctx, x.a, x.c);
      const p = o.payload as { write?: Record<string, unknown>; providerEventId?: string; notifyGuests?: boolean } & Partial<ScopedPayload>;
      if (p.scoped && p.targetId) {
        const actor = p.actor ?? { kind: "user" as const };
        if (o.op === "delete") await deleteEvent(ctx, o.userId, p.targetId, { scope: p.scope as DeleteArgs["scope"], notifyGuests: !!p.notifyGuests }, actor, { fromOutbox: true });
        else await updateEvent(ctx, o.userId, p.targetId, p.body ?? {}, actor, { fromOutbox: true });
        await ctx.db.update(calEvents).set({ syncState: "synced", syncError: null }).where(eq(calEvents.id, ev.id));
      } else if (o.op === "create") {
        const pe = await ad.create(ref(x.c), deserializeWrite(p.write ?? {}), { notifyGuests: !!p.notifyGuests });
        await upsertEvent(ctx, x.c, pe, tz, { id: ev.id });
      } else if (o.op === "update" && p.providerEventId) {
        const pe = await ad.patch(ref(x.c), p.providerEventId, deserializeWrite(p.write ?? {}), { notifyGuests: !!p.notifyGuests, existing: ev.raw });
        await upsertEvent(ctx, x.c, pe, tz, { id: ev.id });
      } else if (o.op === "delete" && p.providerEventId) {
        await ad.remove(ref(x.c), p.providerEventId, { notifyGuests: !!p.notifyGuests });
      }
      await ctx.db.delete(calOutbox).where(eq(calOutbox.id, o.id));
      done++;
      await publishChanged(ctx, o.userId, { calendarIds: [x.c.id], eventIds: [ev.id], actor: "provider" });
    } catch (e) {
      blocked.add(o.eventId);
      const attempts = o.attempts + 1;
      const msg = String((e as Error)?.message ?? e).slice(0, 300);
      const permanent = !(e instanceof ProviderUnavailable) || attempts >= OUTBOX_MAX_ATTEMPTS;
      if (permanent) {
        await ctx.db.delete(calOutbox).where(eq(calOutbox.id, o.id));
        await ctx.db.update(calEvents).set({ syncState: "error", syncError: `Couldn't save to ${x.a.label || x.a.provider}: ${msg}`, deletedAt: o.op === "delete" ? null : ev.deletedAt }).where(eq(calEvents.id, ev.id));
        await publishChanged(ctx, o.userId, { calendarIds: [x.c.id], eventIds: [ev.id], actor: "provider" });
      } else {
        await ctx.db.update(calOutbox).set({ attempts, lastError: msg, nextAttemptAt: new Date(now.getTime() + Math.min(3_600_000, 30_000 * 2 ** attempts)) }).where(eq(calOutbox.id, o.id));
      }
    }
  }
  return done;
}

/** Discard a failed/pending local change ("Couldn't save to Google → Discard"): resync from the provider. */
export async function discardPending(ctx: Ctx, userId: string, id: string) {
  if (!isUuid(id)) throw new HttpError(404, "not_found", "Event not found");
  const [ev] = await ctx.db.select().from(calEvents).where(and(eq(calEvents.id, id), eq(calEvents.userId, userId)));
  if (!ev) throw new HttpError(404, "not_found", "Event not found");
  await ctx.db.delete(calOutbox).where(eq(calOutbox.eventId, id));
  if (!ev.providerEventId) await softDelete(ctx, [id]);
  else {
    await ctx.db.update(calEvents).set({ syncState: "synced", syncError: null, deletedAt: null }).where(eq(calEvents.id, id));
    const { syncCalendar } = await import("./sync");
    await syncCalendar(ctx, ev.calendarId).catch(() => undefined);
  }
  await publishChanged(ctx, userId, { calendarIds: [ev.calendarId], eventIds: [id], actor: "user" });
}

export const _internal = { toWrite, resolveTimes, conflicts };
