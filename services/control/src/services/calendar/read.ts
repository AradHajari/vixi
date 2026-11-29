// Range reads: singles/instances/exceptions by overlap + recurring masters expanded in their tz; AI layer merge.
import type { AiOccurrenceDto, EventDto } from "@hermes/protocol";
import { and, eq, gt, ilike, inArray, isNotNull, isNull, lt, or, sql } from "drizzle-orm";
import type { Ctx } from "../../context";
import { calEvents } from "../../db/schema";
import { HttpError } from "../../lib/errors";
import { ensureAccounts } from "./accounts";
import { expand, isOccurrence, occurrenceStart, originalKey, parseInstanceId } from "./expand";
import { getTimeSettings } from "./settings";
import { type AccountRow, type CalendarRow, type EventRow, eventDto, isUuid, userCalendars } from "./store";

export interface ListEventsArgs { from: string | Date; to: string | Date; calendars?: string[] | string | null; q?: string | null; include?: string | null }
export interface ListEventsResult { events: EventDto[]; occurrences?: AiOccurrenceDto[] }

type AiFn = (ctx: Ctx, userId: string, from: Date, to: Date) => Promise<AiOccurrenceDto[]>;
let aiFn: AiFn | null = null;
/** Lane B: `registerAiOccurrences(occurrences)` from services/automations/occurrences.ts. */
export function registerAiOccurrences(fn: AiFn) { aiFn = fn; }

export async function aiOccurrences(ctx: Ctx, userId: string, from: Date, to: Date): Promise<AiOccurrenceDto[]> {
  try {
    if (!aiFn) {
      // Source tree (dev/tests): load lane B's module if present. Computed specifier: the bundle falls back to the registry.
      const spec = ["..", "automations", "occurrences"].join("/");
      const m = await import(/* @vite-ignore */ spec).catch(() => null) as { occurrences?: AiFn } | null;
      if (m?.occurrences) aiFn = m.occurrences;
    }
    return aiFn ? await aiFn(ctx, userId, from, to) : [];
  } catch (e) {
    ctx.log.warn({ err: String(e), userId }, "ai occurrences failed");
    return [];
  }
}

const toDate = (v: string | Date) => (v instanceof Date ? v : new Date(v));
const MAX_RANGE_MS = 400 * 86_400_000;

/** Instance DTO for one occurrence of a master. */
export function instanceDto(m: EventRow, c: CalendarRow, a: AccountRow, key: string): EventDto {
  const o = occurrenceStart(m, key);
  return eventDto(m, c, a, {
    id: `${m.id}~${key}`, start: o.start.toISOString(), end: o.end.toISOString(),
    ...(m.allDay ? { startDate: o.startDate, endDate: o.endDate } : {}),
    recurringEventId: m.id, originalStart: key, providerEventId: null,
  });
}

export async function listEvents(ctx: Ctx, userId: string, args: ListEventsArgs): Promise<ListEventsResult> {
  const from = toDate(args.from), to = toDate(args.to);
  if (!(from < to) || Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) throw new HttpError(400, "invalid", "from must be before to");
  if (to.getTime() - from.getTime() > MAX_RANGE_MS) throw new HttpError(400, "invalid", "Range is limited to 400 days");
  await ensureAccounts(ctx, userId);
  const settings = await getTimeSettings(ctx, userId);
  const wanted = typeof args.calendars === "string" ? args.calendars.split(",").map((s) => s.trim()).filter(Boolean) : args.calendars ?? null;
  // The "Vixi AI" mirror calendar (mirror.ts) duplicates the AI layer: never listed as events.
  const cals = (await userCalendars(ctx, userId)).filter((x) => (wanted?.length ? wanted.includes(x.c.id) : x.c.visible) && x.c.access !== "freebusy" && x.c.kind !== "vixi_ai");
  const byId = new Map(cals.map((x) => [x.c.id, x]));
  const ids = [...byId.keys()];
  const events: EventDto[] = [];
  if (ids.length) {
    const qf = args.q ? ilike(calEvents.title, `%${args.q.replace(/[%_]/g, "\\$&")}%`) : undefined;
    const base = [eq(calEvents.userId, userId), inArray(calEvents.calendarId, ids), isNull(calEvents.deletedAt),
      // Mirror copies of AI tasks that ended up in another calendar (moved by the user) stay hidden too.
      sql`(${calEvents.raw} -> 'extendedProperties' -> 'private' ->> 'vixiAutomationId') is null`];
    const singles = await ctx.db.select().from(calEvents).where(and(...base, isNull(calEvents.rrule),
      // Index condition for cal_events_user_range_gist (user_id, tstzrange '[]'); the exact bounds follow.
      sql`tstzrange(${calEvents.startAt}, ${calEvents.endAt}, '[]') && tstzrange(${from.toISOString()}::timestamptz, ${to.toISOString()}::timestamptz, '[]')`,
      lt(calEvents.startAt, to), or(gt(calEvents.endAt, from), and(eq(calEvents.startAt, calEvents.endAt), gt(calEvents.startAt, new Date(from.getTime() - 1)))), qf));
    const masters = await ctx.db.select().from(calEvents).where(and(...base, isNotNull(calEvents.rrule), lt(calEvents.startAt, to), qf));
    const exKeys = new Map<string, Set<string>>();
    if (masters.length) {
      const ex = await ctx.db.select({ r: calEvents.recurringEventId, o: calEvents.originalStart, allDay: calEvents.allDay }).from(calEvents)
        .where(and(inArray(calEvents.recurringEventId, masters.map((m) => m.id)), isNull(calEvents.deletedAt), isNotNull(calEvents.originalStart)));
      for (const e of ex) {
        const s = exKeys.get(e.r!) ?? new Set<string>();
        s.add(originalKey(e.allDay, e.o!));
        exKeys.set(e.r!, s);
      }
    }
    for (const r of singles) {
      if (r.status === "cancelled") continue;
      const x = byId.get(r.calendarId)!;
      events.push(eventDto(r, x.c, x.a));
    }
    for (const m of masters) {
      if (m.status === "cancelled") continue;
      const x = byId.get(m.calendarId)!;
      for (const o of expand(m, from, to, exKeys.get(m.id))) events.push(instanceDto(m, x.c, x.a, o.originalStart));
    }
  }
  const visibleEvents = settings.showDeclined ? events : events.filter((e) => e.myResponse !== "declined");
  visibleEvents.sort((a, b) => a.start.localeCompare(b.start) || a.end.localeCompare(b.end));
  const include = new Set((args.include ?? "").split(",").map((s) => s.trim()));
  if (include.has("ai") && settings.showAiLayer) return { events: visibleEvents, occurrences: await aiOccurrences(ctx, userId, from, to) };
  return { events: visibleEvents };
}

export interface Target {
  /** The stored row the write addresses (master for instances). */
  row: EventRow; c: CalendarRow; a: AccountRow;
  /** Set when addressing one occurrence of a recurring master (instance id). */
  instanceKey: string | null;
  /** For exception rows: their master. */
  master: EventRow | null;
}

export async function resolveTarget(ctx: Ctx, userId: string, id: string): Promise<Target> {
  const inst = parseInstanceId(id);
  const rowId = inst ? inst.masterId : id;
  if (!isUuid(rowId)) throw new HttpError(404, "not_found", "Event not found");
  const cals = await userCalendars(ctx, userId);
  const [row] = await ctx.db.select().from(calEvents).where(and(eq(calEvents.id, rowId), eq(calEvents.userId, userId), isNull(calEvents.deletedAt)));
  if (!row) throw new HttpError(404, "not_found", "Event not found");
  const x = cals.find((k) => k.c.id === row.calendarId);
  if (!x) throw new HttpError(404, "not_found", "Event not found");
  if (inst) {
    if (!row.rrule || !isOccurrence(row, inst.originalStart)) throw new HttpError(404, "not_found", "Event not found");
    // An occurrence that already has an exception row is addressed through that row.
    const exRows = await ctx.db.select().from(calEvents).where(and(eq(calEvents.recurringEventId, row.id), isNull(calEvents.deletedAt)));
    const hit = exRows.find((e) => e.originalStart && originalKey(e.allDay, e.originalStart) === inst.originalStart);
    if (hit) return { row: hit, c: x.c, a: x.a, instanceKey: null, master: row };
    return { row, c: x.c, a: x.a, instanceKey: inst.originalStart, master: null };
  }
  let master: EventRow | null = null;
  if (row.recurringEventId) {
    const [m] = await ctx.db.select().from(calEvents).where(eq(calEvents.id, row.recurringEventId));
    master = m ?? null;
  }
  return { row, c: x.c, a: x.a, instanceKey: null, master };
}

export function targetDto(t: Target): EventDto {
  return t.instanceKey ? instanceDto(t.row, t.c, t.a, t.instanceKey) : eventDto(t.row, t.c, t.a);
}

export async function getEvent(ctx: Ctx, userId: string, id: string): Promise<EventDto> {
  return targetDto(await resolveTarget(ctx, userId, id));
}
