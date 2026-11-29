// Calendar service (docs/TIME.md §3, lane A). Every function takes (ctx, userId, args, actor?) and is shared by the
// public routes (routes/calendar.ts, actor user), the internal agent routes (lane B routes/internal-time.ts, actor agent
// + sessionId) and automations (actor automation). Writes go provider first, then the mirror (mutate.ts).
import { CalendarPatch, type CalendarDto, type CalendarStatusDto, EventsQuery, RsvpBody } from "@hermes/protocol";
import { and, eq } from "drizzle-orm";
import type { Ctx } from "../../context";
import { calCalendars } from "../../db/schema";
import { HttpError } from "../../lib/errors";
import { parse } from "../../lib/validate";
import { ensureAccounts as ensure, setDefault } from "./accounts";
import { findTime as find } from "./find-time";
import { type Actor, createEvent as create, deleteEvent as del, rsvp as rsvpImpl, updateEvent as update } from "./mutate";
import { publishChanged } from "./notify";
import { getEvent as get, listEvents as list, type ListEventsResult } from "./read";
import { assertMirrorAccess, syncAiMirror } from "./mirror";
import { syncMorningBrief } from "./morning-brief";
import { getTimeSettings, patchTimeSettings as patchSettings } from "./settings";
import { accountDto, calendarDto, userCalendars } from "./store";
import { syncCalendar, syncNow as sync } from "./sync";
import "./undo";

export type { Actor } from "./mutate";
export type { ListEventsResult } from "./read";
export { registerAiOccurrences } from "./read";
export { onCalendarChange, type CalendarChangeEvent } from "./notify";
export { getTimeSettings, userTz } from "./settings";
export { syncAiMirror, syncAiMirrors, scheduleAiMirror, type AiMirrorResult } from "./mirror";
export { retryOutbox, discardPending } from "./mutate";
export { pollFallback, renewChannels, handleGoogleHook, handleGraphHook, syncCalendar } from "./sync";
export { addCaldavAccount, removeAccount } from "./accounts";
export { parseQuickAdd } from "./parse";
export { expand, instanceId, parseInstanceId } from "./expand";

export const USER: Actor = { kind: "user" };

export async function ensureAccounts(ctx: Ctx, userId: string, opts: { force?: boolean } = {}) {
  return ensure(ctx, userId, opts);
}

export async function listCalendars(ctx: Ctx, userId: string): Promise<CalendarDto[]> {
  await ensure(ctx, userId);
  return (await userCalendars(ctx, userId)).map((x) => calendarDto(x.c, x.a));
}

/** args: { from, to, calendars?: "id,id" | string[], q?, include?: "ai" }. */
export async function listEvents(ctx: Ctx, userId: string, args: unknown, _actor: Actor = USER): Promise<ListEventsResult> {
  const a = args as Record<string, unknown>;
  const q = parse(EventsQuery, { ...a, calendars: Array.isArray(a.calendars) ? a.calendars.join(",") : a.calendars });
  return list(ctx, userId, q);
}

export async function getEvent(ctx: Ctx, userId: string, id: string, _actor: Actor = USER) { return get(ctx, userId, id); }

/** body: EventInput. */
export async function createEvent(ctx: Ctx, userId: string, body: unknown, actor: Actor = USER) { return create(ctx, userId, body, actor); }

/** body: EventPatch (scope this|following|all, etag?). */
export async function updateEvent(ctx: Ctx, userId: string, id: string, body: unknown, actor: Actor = USER) { return update(ctx, userId, id, body, actor); }

export async function deleteEvent(ctx: Ctx, userId: string, id: string, args: { scope?: "this" | "following" | "all"; notifyGuests?: boolean } = {}, actor: Actor = USER) {
  return del(ctx, userId, id, args, actor);
}

/** body: RsvpBody { response, note?, notifyGuests? }. */
export async function rsvp(ctx: Ctx, userId: string, id: string, body: unknown, actor: Actor = USER) {
  return rsvpImpl(ctx, userId, id, parse(RsvpBody, body), actor);
}

/** body: FindTimeBody. */
export async function findTime(ctx: Ctx, userId: string, body: unknown, _actor: Actor = USER) { return find(ctx, userId, body); }

export async function syncNow(ctx: Ctx, userId: string, args: { calendarIds?: string[]; force?: boolean } = {}) { return sync(ctx, userId, args); }

export async function calendarStatus(ctx: Ctx, userId: string): Promise<CalendarStatusDto> {
  const accounts = await ensure(ctx, userId);
  const cals = await userCalendars(ctx, userId);
  return { accounts: accounts.map(accountDto), calendars: cals.map((x) => calendarDto(x.c, x.a)), settings: await getTimeSettings(ctx, userId) };
}

/** body: CalendarPatch { visible?, color?, isDefault?: true, name? }. */
export async function patchCalendar(ctx: Ctx, userId: string, id: string, body: unknown): Promise<CalendarDto> {
  const p = parse(CalendarPatch, body);
  const x = (await userCalendars(ctx, userId)).find((k) => k.c.id === id);
  if (!x) throw new HttpError(404, "not_found", "Calendar not found");
  if (p.isDefault) {
    if (x.c.access !== "owner" && x.c.access !== "writer") throw new HttpError(400, "invalid", "A read-only calendar can't be the default.");
    await setDefault(ctx, userId, id, true);
  }
  const set: Partial<typeof calCalendars.$inferInsert> = { updatedAt: new Date(ctx.clock.now()) };
  if (p.visible !== undefined) set.visible = p.visible;
  if (p.color) set.color = p.color;
  if (p.name) set.name = p.name;
  await ctx.db.update(calCalendars).set(set).where(and(eq(calCalendars.id, id), eq(calCalendars.userId, userId)));
  // Turning a calendar on syncs it now (hidden calendars aren't kept fresh).
  if (p.visible === true && x.a.provider !== "vixi") void syncCalendar(ctx, id).catch(() => undefined);
  await publishChanged(ctx, userId, { calendarIds: [id] });
  const y = (await userCalendars(ctx, userId)).find((k) => k.c.id === id)!;
  return calendarDto(y.c, y.a);
}

/**
 * body: CalendarSettingsPatch. Turning `mirrorAiToProvider` on needs Google with calendar_edit (403 needs_access first,
 * nothing saved) and creates + fills the "Vixi AI" calendar; turning it off deletes that calendar.
 */
export async function patchTimeSettings(ctx: Ctx, userId: string, body: unknown) {
  const want = (body as { mirrorAiToProvider?: unknown } | null)?.mirrorAiToProvider;
  const before = await getTimeSettings(ctx, userId);
  if (want === true && !before.mirrorAiToProvider) await assertMirrorAccess(ctx, userId);
  const s = await patchSettings(ctx, userId, body);
  const brief = (body as { morningBriefAt?: unknown } | null)?.morningBriefAt;
  if (brief !== undefined && brief !== before.morningBriefAt) {
    // The setting owns the "Morning brief" automation (morning-brief.ts). A plan limit says no: the setting goes back and
    // the toggle shows the reason (the same 4xx the Automations page gets).
    try { await syncMorningBrief(ctx, userId, s.morningBriefAt); } catch (e) {
      await patchSettings(ctx, userId, { morningBriefAt: before.morningBriefAt });
      throw e;
    }
  }
  if (typeof want === "boolean" && want !== before.mirrorAiToProvider) {
    // Best effort now; the 30-min job retries (e.g. Google down).
    await syncAiMirror(ctx, userId).catch((e) => ctx.log.warn({ err: String(e), userId }, "ai mirror toggle sync failed"));
  }
  return s;
}
