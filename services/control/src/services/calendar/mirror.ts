// "Mirror Vixi AI tasks to my Google calendar" (CalendarSettings.mirrorAiToProvider): a secondary Google calendar
// "Vixi AI" holding the next 30 days of automation occurrences (from the AI occurrences provider, read.ts). Each mirror
// event carries extendedProperties.private.{vixiAutomationId, vixiKey}; read.ts hides that calendar and any marked event
// from our own listing (the AI layer already shows them). Turning the option off deletes the calendar.
// Runs: on the settings toggle, every 30 min (reaper `calendar-ai-mirror` → syncAiMirrors) and on automation.changed
// (lane B calls scheduleAiMirror / syncAiMirror).
import type { AiOccurrenceDto } from "@hermes/protocol";
import { and, eq, isNull, sql } from "drizzle-orm";
import type { Ctx } from "../../context";
import { calAccounts, calCalendars, timeSettings } from "../../db/schema";
import { CHANNEL_PREFIX } from "../../lib/events";
import { HttpError } from "../../lib/errors";
import { adapterFor, assertCanWrite } from "./accounts";
import { publishChanged } from "./notify";
import { type GoogleCalendar, VIXI_AI_MARK } from "./providers/google";
import { aiOccurrences } from "./read";
import { getTimeSettings, userTz } from "./settings";
import type { AccountRow, CalendarRow } from "./store";

export const AI_MIRROR_DAYS = 30;
export const AI_MIRROR_EVERY_MS = 30 * 60_000;
export const AI_MIRROR_NAME = "Vixi AI";
const LOCK_MS = 120_000;

export interface AiMirrorResult {
  state: "off" | "no_account" | "needs_access" | "synced" | "busy";
  calendarId?: string; created?: number; updated?: number; deleted?: number;
}

type G = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

async function googleAccount(ctx: Ctx, userId: string): Promise<AccountRow | null> {
  const [a] = await ctx.db.select().from(calAccounts).where(and(eq(calAccounts.userId, userId), eq(calAccounts.provider, "google"), eq(calAccounts.key, "")));
  return a ?? null;
}

async function mirrorRows(ctx: Ctx, userId: string) {
  return ctx.db.select({ c: calCalendars, a: calAccounts }).from(calCalendars).innerJoin(calAccounts, eq(calAccounts.id, calCalendars.accountId))
    .where(and(eq(calCalendars.userId, userId), eq(calCalendars.kind, "vixi_ai"), eq(calAccounts.provider, "google"), isNull(calCalendars.deletedAt)));
}

const keyOf = (o: AiOccurrenceDto) => `${o.automationId}|${new Date(o.at).toISOString()}`;

function bodyOf(o: AiOccurrenceDto, tz: string): G {
  const start = new Date(o.at);
  const end = new Date(start.getTime() + Math.max(5, o.durationMin || 15) * 60_000);
  return {
    summary: o.name,
    description: `${o.triggerText ? `${o.triggerText}\n\n` : ""}Scheduled by Vixi AI. Change it in Vixi; edits here are replaced.`,
    start: { dateTime: start.toISOString(), timeZone: tz }, end: { dateTime: end.toISOString(), timeZone: tz },
    transparency: "transparent", reminders: { useDefault: false, overrides: [] },
    extendedProperties: { private: { vixiAutomationId: o.automationId, vixiKey: keyOf(o) } },
  };
}

const differs = (cur: G, want: G) =>
  cur.summary !== want.summary || (cur.description ?? "") !== want.description
  || Date.parse(cur.start?.dateTime ?? "") !== Date.parse(want.start.dateTime) || Date.parse(cur.end?.dateTime ?? "") !== Date.parse(want.end.dateTime);

/** Throws needs_access (403) when the Google grant lacks calendar_edit; reauth_required when disconnected. */
export async function assertMirrorAccess(ctx: Ctx, userId: string) {
  const a = await googleAccount(ctx, userId);
  if (!a) throw new HttpError(400, "invalid", "Connect Google Calendar first to mirror Vixi AI tasks there.", { connection: "google" });
  await assertCanWrite(ctx, a, { access: "owner" } as CalendarRow);
  return a;
}

/** Finds (ours, by description mark) or creates the "Vixi AI" Google calendar and its cal_calendars row. */
async function ensureMirrorCalendar(ctx: Ctx, userId: string, a: AccountRow, g: GoogleCalendar): Promise<CalendarRow> {
  const [have] = await mirrorRows(ctx, userId);
  if (have) return have.c;
  const found = (await g.listCalendars()).find((c) => c.kind === "vixi_ai");
  const pc = found ?? await g.createCalendar(AI_MIRROR_NAME, await userTz(ctx, userId));
  const now = new Date(ctx.clock.now());
  // Not "visible": the mirror is never synced into cal_events, polled or watched (we are its only writer).
  const [row] = await ctx.db.insert(calCalendars).values({
    userId, accountId: a.id, providerCalendarId: pc.providerCalendarId, name: AI_MIRROR_NAME, color: "#e6553a", tz: pc.tz, access: "owner", isPrimary: false, visible: false, kind: "vixi_ai",
  }).onConflictDoUpdate({ target: [calCalendars.accountId, calCalendars.providerCalendarId], set: { deletedAt: null, kind: "vixi_ai", visible: false, isDefault: false, updatedAt: now } }).returning();
  await publishChanged(ctx, userId, { calendarIds: [row!.id] });
  return row!;
}

/** Deletes the mirror calendar at Google and locally. */
async function removeMirror(ctx: Ctx, userId: string): Promise<void> {
  const rows = await mirrorRows(ctx, userId);
  for (const { c, a } of rows) {
    const g = (await adapterFor(ctx, a, c)) as GoogleCalendar;
    await g.deleteCalendar(c.providerCalendarId);
    await ctx.db.delete(calCalendars).where(eq(calCalendars.id, c.id));
  }
  if (rows.length) await publishChanged(ctx, userId, { calendarIds: rows.map((r) => r.c.id) });
}

/**
 * Brings the user's "Vixi AI" Google calendar in line with their AI occurrences for the next 30 days (or removes it when
 * the option is off). Safe to call often: one runner per user, writes only differences.
 */
export async function syncAiMirror(ctx: Ctx, userId: string): Promise<AiMirrorResult> {
  const lock = `${CHANNEL_PREFIX}:cal:aimirror:${userId}`;
  if ((await ctx.redis.set(lock, "1", "PX", LOCK_MS, "NX").catch(() => "OK")) !== "OK") return { state: "busy" };
  try {
    const settings = await getTimeSettings(ctx, userId);
    if (!settings.mirrorAiToProvider) { await removeMirror(ctx, userId); return { state: "off" }; }
    let a: AccountRow;
    try { a = await assertMirrorAccess(ctx, userId); }
    catch (e) {
      if (e instanceof HttpError && e.code === "invalid") return { state: "no_account" };
      if (e instanceof HttpError) return { state: "needs_access" };
      throw e;
    }
    const g = (await adapterFor(ctx, a, {} as CalendarRow)) as GoogleCalendar;
    const cal = await ensureMirrorCalendar(ctx, userId, a, g);
    const tz = await userTz(ctx, userId);
    const now = ctx.clock.now();
    const from = new Date(now), to = new Date(now + AI_MIRROR_DAYS * 86_400_000);
    const want = new Map((await aiOccurrences(ctx, userId, from, to)).map((o) => [keyOf(o), bodyOf(o, tz)]));
    const have = new Map<string, G>();
    let deleted = 0, created = 0, updated = 0;
    for (const e of await g.listWindow(cal.providerCalendarId, new Date(now - 3_600_000), new Date(to.getTime() + 86_400_000))) {
      const k = e.extendedProperties?.private?.vixiKey as string | undefined;
      if (!k || have.has(k)) {
        // Unmarked (someone added it by hand) stays; a duplicate of a key goes.
        if (k) { await g.remove({ providerCalendarId: cal.providerCalendarId, syncToken: null, deltaLink: null, tz: null }, String(e.id), { notifyGuests: false }); deleted++; }
        continue;
      }
      have.set(k, e);
    }
    for (const [k, body] of want) {
      const cur = have.get(k);
      if (!cur) { await g.insertRaw(cal.providerCalendarId, body); created++; }
      else if (differs(cur, body)) { await g.patchRaw(cal.providerCalendarId, String(cur.id), body); updated++; }
    }
    for (const [k, e] of have) {
      if (want.has(k)) continue;
      // Past ones stay as a record; only upcoming stale ones go.
      if (Date.parse(e.end?.dateTime ?? e.end?.date ?? "") <= now) continue;
      await g.remove({ providerCalendarId: cal.providerCalendarId, syncToken: null, deltaLink: null, tz: null }, String(e.id), { notifyGuests: false });
      deleted++;
    }
    await ctx.db.update(calCalendars).set({ lastSyncAt: new Date(now), syncError: null }).where(eq(calCalendars.id, cal.id));
    return { state: "synced", calendarId: cal.id, created, updated, deleted };
  } finally {
    await ctx.redis.del(lock).catch(() => undefined);
  }
}

/** Job (30 min): every user with the option on, plus users who turned it off while Google was unreachable. */
export async function syncAiMirrors(ctx: Ctx, limit = 200): Promise<number> {
  const on = await ctx.db.select({ userId: timeSettings.userId }).from(timeSettings).where(sql`${timeSettings.data} ->> 'mirrorAiToProvider' = 'true'`).limit(limit);
  const leftovers = await ctx.db.selectDistinct({ userId: calCalendars.userId }).from(calCalendars).where(and(eq(calCalendars.kind, "vixi_ai"), isNull(calCalendars.deletedAt))).limit(limit);
  let n = 0;
  for (const userId of new Set([...on, ...leftovers].map((r) => r.userId))) {
    try { const r = await syncAiMirror(ctx, userId); if (r.state === "synced" || r.state === "off") n++; }
    catch (e) { ctx.log.warn({ err: String(e), userId }, "ai mirror sync failed"); }
  }
  return n;
}

const pending = new Map<string, NodeJS.Timeout>();
/** automation.changed hook for lane B: debounced (bursts of edits → one sync). No-op when the option is off and nothing is mirrored. */
export function scheduleAiMirror(ctx: Ctx, userId: string, delayMs = 5_000) {
  if (pending.has(userId)) return;
  const t = setTimeout(() => {
    pending.delete(userId);
    void syncAiMirror(ctx, userId).catch((e) => ctx.log.warn({ err: String(e), userId }, "ai mirror sync failed"));
  }, delayMs);
  t.unref();
  pending.set(userId, t);
}
