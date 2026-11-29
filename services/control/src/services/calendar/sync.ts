// Provider → mirror sync: initial (full), incremental (Google syncToken, Graph deltaLink, CalDAV ctag), full resync on
// 410, push channels (Google events.watch, Graph subscriptions) with renewal, 10-min poll fallback, on-demand sync.
import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { and, eq, inArray, isNotNull, isNull, lt, lte, ne, or, sql } from "drizzle-orm";
import type { Ctx } from "../../context";
import { calAccounts, calCalendars, calChannels, calEvents } from "../../db/schema";
import { CHANNEL_PREFIX } from "../../lib/events";
import { adapterFor, ensureAccounts, markAccountError, refreshCalendarList } from "./accounts";
import { type CalendarChangeEvent, emitChanges, publishChanged } from "./notify";
import { GoogleCalendar } from "./providers/google";
import { MicrosoftCalendar, WINDOW_AHEAD_MS } from "./providers/microsoft";
import { ProviderAuthError, SyncTokenGone } from "./providers/types";
import { userTz } from "./settings";
import { type AccountRow, type CalendarRow, eventDto, linkSeries, softDelete, upsertEvent } from "./store";

export const POLL_EVERY_MS = 10 * 60_000;
const GOOGLE_CHANNEL_TTL_MS = 7 * 86_400_000;
const RENEW_BEFORE_MS = 48 * 3_600_000;
const SYNC_LOCK_MS = 120_000;

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
function sameHash(a: string, b: string) { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && timingSafeEqual(x, y); }

/** Public base for provider webhooks; push is on only when it is https (providers refuse plain http). */
export function hookBase(ctx: Ctx): string | null {
  if (process.env.CALENDAR_PUSH === "0") return null;
  const base = (process.env.CALENDAR_HOOK_BASE_URL || ctx.env.HERMES_API_URL || "").replace(/\/$/, "");
  return base.startsWith("https://") ? base : null;
}

async function loadCal(ctx: Ctx, calendarId: string) {
  const [r] = await ctx.db.select({ c: calCalendars, a: calAccounts }).from(calCalendars).innerJoin(calAccounts, eq(calAccounts.id, calCalendars.accountId)).where(eq(calCalendars.id, calendarId));
  return r ?? null;
}

export interface SyncOutcome { calendarId: string; changed: number; full: boolean; error?: string }

/** Syncs one calendar (one runner at a time per calendar; a second caller returns immediately). */
export async function syncCalendar(ctx: Ctx, calendarId: string, opts: { full?: boolean } = {}): Promise<SyncOutcome> {
  const lockKey = `${CHANNEL_PREFIX}:cal:sync:${calendarId}`;
  const got = await ctx.redis.set(lockKey, "1", "PX", SYNC_LOCK_MS, "NX").catch(() => "OK");
  if (got !== "OK") return { calendarId, changed: 0, full: false };
  try { return await syncLocked(ctx, calendarId, opts); }
  finally { await ctx.redis.del(lockKey).catch(() => undefined); }
}

async function syncLocked(ctx: Ctx, calendarId: string, opts: { full?: boolean }): Promise<SyncOutcome> {
  const x = await loadCal(ctx, calendarId);
  if (!x || x.c.deletedAt || x.a.provider === "vixi") return { calendarId, changed: 0, full: false };
  let { c } = x;
  const a = x.a;
  const now = new Date(ctx.clock.now());
  // Graph window rolls forward: restart the delta when its end is getting close.
  const windowStale = a.provider === "microsoft" && (!c.syncWindowEnd || c.syncWindowEnd.getTime() < now.getTime() + WINDOW_AHEAD_MS - 30 * 86_400_000);
  if (opts.full || windowStale) c = { ...c, syncToken: null, deltaLink: null };
  const tz = await userTz(ctx, c.userId);
  try {
    const ad = await adapterFor(ctx, a, c);
    const cref = { providerCalendarId: c.providerCalendarId, syncToken: c.syncToken, deltaLink: c.deltaLink, tz: c.tz, isPrimary: c.isPrimary };
    let res;
    try { res = await ad.sync(cref, { now }); }
    catch (e) {
      if (!(e instanceof SyncTokenGone)) throw e;
      // 410 Gone: the token expired; start over with a full sync.
      res = await ad.sync({ ...cref, syncToken: null, deltaLink: null }, { now });
    }
    const changes: CalendarChangeEvent[] = [];
    const seen = new Set<string>();
    const existing = new Map((await ctx.db.select({ id: calEvents.id, pid: calEvents.providerEventId, upd: calEvents.providerUpdatedAt, etag: calEvents.etag, status: calEvents.status, deletedAt: calEvents.deletedAt })
      .from(calEvents).where(and(eq(calEvents.calendarId, c.id), isNotNull(calEvents.providerEventId)))).map((r) => [r.pid!, r]));
    // Masters first so exceptions link in the same pass.
    const ordered = [...res.events].sort((p, q) => Number(!!p.seriesProviderId) - Number(!!q.seriesProviderId));
    for (const pe of ordered) {
      seen.add(pe.providerEventId);
      const prev = existing.get(pe.providerEventId);
      if (pe.deleted) {
        if (prev && !prev.deletedAt) {
          await softDelete(ctx, [prev.id]);
          changes.push({ userId: c.userId, kind: "cancelled", event: null, eventId: prev.id, calendarId: c.id, actor: "provider" });
        }
        continue;
      }
      if (prev && !prev.deletedAt && prev.etag && prev.etag === pe.etag) continue;
      // Pending local edits win until the outbox lands them.
      if (prev) {
        const [p] = await ctx.db.select({ s: calEvents.syncState }).from(calEvents).where(eq(calEvents.id, prev.id));
        if (p?.s === "pending") continue;
      }
      const row = await upsertEvent(ctx, c, pe, tz);
      const invited = !prev && pe.attendees.some((at) => at.self) && pe.organizer && !pe.organizer.self;
      changes.push({ userId: c.userId, kind: !prev || prev.deletedAt ? (invited ? "invited" : "created") : pe.status === "cancelled" && prev.status !== "cancelled" ? "cancelled" : "updated", event: eventDto(row, c, a), eventId: row.id, calendarId: c.id, actor: "provider" });
    }
    if (res.full) {
      // Anything the provider no longer returns is gone (pending creates have no provider id and stay).
      const gone = [...existing.values()].filter((r) => !r.deletedAt && !seen.has(r.pid!)).map((r) => r.id);
      if (gone.length) await softDelete(ctx, gone);
      for (const id of gone) changes.push({ userId: c.userId, kind: "cancelled", event: null, eventId: id, calendarId: c.id, actor: "provider" });
    }
    await linkSeries(ctx, c.id);
    await ctx.db.update(calCalendars).set({
      ...(a.provider === "microsoft" ? { deltaLink: res.cursor } : { syncToken: res.cursor }),
      ...(res.windowEnd ? { syncWindowEnd: res.windowEnd } : {}), lastSyncAt: now, syncError: null, updatedAt: now,
    }).where(eq(calCalendars.id, c.id));
    await ctx.db.update(calAccounts).set({ lastSyncAt: now, ...(a.status === "error" || a.status === "syncing" ? { status: "ok", error: null } : {}) }).where(eq(calAccounts.id, a.id));
    if (changes.length) {
      await publishChanged(ctx, c.userId, { calendarIds: [c.id], eventIds: changes.map((ch) => ch.eventId).slice(0, 200), actor: "provider" });
      await emitChanges(ctx, changes);
    }
    return { calendarId: c.id, changed: changes.length, full: res.full };
  } catch (e) {
    const msg = String((e as Error)?.message ?? e).slice(0, 500);
    await ctx.db.update(calCalendars).set({ syncError: msg, lastSyncAt: now }).where(eq(calCalendars.id, c.id));
    if (e instanceof ProviderAuthError) await markAccountError(ctx, a.id, e);
    ctx.log.warn({ err: msg, calendarId: c.id, provider: a.provider }, "calendar sync failed");
    return { calendarId: c.id, changed: 0, full: false, error: msg };
  }
}

/** Sync every visible provider calendar of a user (debounced 30 s unless `force`). */
export async function syncNow(ctx: Ctx, userId: string, args: { calendarIds?: string[]; force?: boolean } = {}): Promise<{ results: SyncOutcome[]; skipped?: boolean }> {
  if (!args.force) {
    const ok = await ctx.redis.set(`${CHANNEL_PREFIX}:cal:syncnow:${userId}`, "1", "PX", 30_000, "NX").catch(() => "OK");
    if (ok !== "OK") return { results: [], skipped: true };
  }
  await ensureAccounts(ctx, userId, { force: !!args.force });
  const cals = await ctx.db.select({ c: calCalendars, a: calAccounts }).from(calCalendars).innerJoin(calAccounts, eq(calAccounts.id, calCalendars.accountId))
    .where(and(eq(calCalendars.userId, userId), isNull(calCalendars.deletedAt), ne(calAccounts.provider, "vixi"), ne(calAccounts.status, "needs_auth"),
      args.calendarIds?.length ? inArray(calCalendars.id, args.calendarIds) : eq(calCalendars.visible, true)));
  const results: SyncOutcome[] = [];
  for (const x of cals) results.push(await syncCalendar(ctx, x.c.id));
  // Push channels for anything new (best effort).
  void ensureChannels(ctx, userId).catch((e) => ctx.log.warn({ err: String(e), userId }, "calendar channel setup failed"));
  return { results };
}

/** Initial sync right after an account appears (connect flow / first open). */
export async function initialSync(ctx: Ctx, userId: string) {
  return syncNow(ctx, userId, { force: true });
}

// ───────────────────────────── push channels

export async function ensureChannels(ctx: Ctx, userId: string) {
  const base = hookBase(ctx);
  if (!base) return;
  const now = new Date(ctx.clock.now());
  const rows = await ctx.db.select({ c: calCalendars, a: calAccounts }).from(calCalendars).innerJoin(calAccounts, eq(calAccounts.id, calCalendars.accountId))
    .where(and(eq(calCalendars.userId, userId), isNull(calCalendars.deletedAt), eq(calCalendars.visible, true), inArray(calAccounts.provider, ["google", "microsoft"]), eq(calAccounts.status, "ok")));
  const chans = await ctx.db.select().from(calChannels).where(eq(calChannels.userId, userId));
  for (const { c, a } of rows) {
    if (a.provider !== "google") continue;
    if (chans.some((ch) => ch.calendarId === c.id && ch.expiresAt.getTime() > now.getTime() + RENEW_BEFORE_MS)) continue;
    await openGoogleChannel(ctx, a, c, base).catch((e) => ctx.log.warn({ err: String(e), calendarId: c.id }, "google watch failed"));
  }
  for (const a of new Map(rows.filter((r) => r.a.provider === "microsoft").map((r) => [r.a.id, r.a])).values()) {
    if (chans.some((ch) => ch.accountId === a.id && ch.expiresAt.getTime() > now.getTime() + 24 * 3_600_000)) continue;
    await openGraphSubscription(ctx, a, base).catch((e) => ctx.log.warn({ err: String(e), accountId: a.id }, "graph subscribe failed"));
  }
}

async function openGoogleChannel(ctx: Ctx, a: AccountRow, c: CalendarRow, base: string) {
  const g = (await adapterFor(ctx, a, c)) as GoogleCalendar;
  const channelId = randomUUID();
  const token = randomBytes(24).toString("base64url");
  const r = await g.watch({ providerCalendarId: c.providerCalendarId, syncToken: null, deltaLink: null, tz: c.tz }, `${base}/v1/hooks/calendar/google`, channelId, token, GOOGLE_CHANNEL_TTL_MS);
  const old = await ctx.db.select().from(calChannels).where(eq(calChannels.calendarId, c.id));
  await ctx.db.insert(calChannels).values({ userId: a.userId, accountId: a.id, calendarId: c.id, provider: "google", channelId, resourceId: r.resourceId, tokenHash: sha(token), expiresAt: r.expiresAt, renewedAt: new Date(ctx.clock.now()) });
  for (const o of old) { if (o.resourceId) await g.stopChannel(o.channelId, o.resourceId); await ctx.db.delete(calChannels).where(eq(calChannels.id, o.id)); }
}

async function openGraphSubscription(ctx: Ctx, a: AccountRow, base: string) {
  const m = (await adapterFor(ctx, a, {} as CalendarRow)) as MicrosoftCalendar;
  const secret = randomBytes(24).toString("base64url");
  const sub = await m.subscribe(`${base}/v1/hooks/calendar/microsoft`, secret, new Date(ctx.clock.now()));
  const old = await ctx.db.select().from(calChannels).where(and(eq(calChannels.accountId, a.id), eq(calChannels.provider, "microsoft")));
  await ctx.db.insert(calChannels).values({ userId: a.userId, accountId: a.id, calendarId: null, provider: "microsoft", channelId: sub.id, tokenHash: sha(secret), expiresAt: sub.expiresAt, renewedAt: new Date(ctx.clock.now()) });
  for (const o of old) { await m.unsubscribe(o.channelId); await ctx.db.delete(calChannels).where(eq(calChannels.id, o.id)); }
}

/** Job: renew channels expiring within 48 h (Google: new channel; Graph: PATCH expiration) and open missing ones. */
export async function renewChannels(ctx: Ctx): Promise<number> {
  const base = hookBase(ctx);
  if (!base) return 0;
  const now = ctx.clock.now();
  const due = await ctx.db.select().from(calChannels).where(lt(calChannels.expiresAt, new Date(now + RENEW_BEFORE_MS))).limit(200);
  let n = 0;
  for (const ch of due) {
    try {
      const [a] = await ctx.db.select().from(calAccounts).where(eq(calAccounts.id, ch.accountId));
      if (!a) { await ctx.db.delete(calChannels).where(eq(calChannels.id, ch.id)); continue; }
      if (ch.provider === "google" && ch.calendarId) {
        const x = await loadCal(ctx, ch.calendarId);
        if (!x || x.c.deletedAt || !x.c.visible) { await ctx.db.delete(calChannels).where(eq(calChannels.id, ch.id)); continue; }
        await openGoogleChannel(ctx, a, x.c, base);
      } else if (ch.provider === "microsoft") {
        const m = (await adapterFor(ctx, a, {} as CalendarRow)) as MicrosoftCalendar;
        try {
          const exp = await m.renew(ch.channelId, new Date(now));
          await ctx.db.update(calChannels).set({ expiresAt: exp, renewedAt: new Date(now) }).where(eq(calChannels.id, ch.id));
        } catch { await openGraphSubscription(ctx, a, base); }
      }
      n++;
    } catch (e) { ctx.log.warn({ err: String(e), channel: ch.channelId }, "calendar channel renew failed"); }
  }
  // Users with provider calendars but no channel yet.
  const users = await ctx.db.selectDistinct({ userId: calAccounts.userId }).from(calAccounts)
    .where(and(inArray(calAccounts.provider, ["google", "microsoft"]), eq(calAccounts.status, "ok"), sql`not exists (select 1 from cal_channels ch where ch.account_id = ${calAccounts.id})`)).limit(100);
  for (const u of users) await ensureChannels(ctx, u.userId).catch(() => undefined);
  return n;
}

/** Job (10 min): sync calendars that have no live channel (or no push at all) and haven't synced in 10 min. */
export async function pollFallback(ctx: Ctx, limit = 50): Promise<number> {
  const now = ctx.clock.now();
  const stale = new Date(now - POLL_EVERY_MS + 5_000);
  const rows = await ctx.db.select({ id: calCalendars.id }).from(calCalendars).innerJoin(calAccounts, eq(calAccounts.id, calCalendars.accountId))
    .where(and(isNull(calCalendars.deletedAt), eq(calCalendars.visible, true), ne(calAccounts.provider, "vixi"), inArray(calAccounts.status, ["ok", "error", "needs_write"]),
      or(isNull(calCalendars.lastSyncAt), lte(calCalendars.lastSyncAt, stale)),
      // Calendars with a live Google channel are pushed; Graph pushes per account.
      // Parenthesized (drizzle does not wrap raw sql inside and()), and the time as text: a Date param failed every run.
      sql`(not exists (select 1 from cal_channels ch where (ch.calendar_id = ${calCalendars.id} or (ch.calendar_id is null and ch.account_id = ${calCalendars.accountId})) and ch.expires_at > now())
        or ${calCalendars.lastSyncAt} < ${new Date(now - 6 * 3_600_000).toISOString()}::timestamptz)`))
    .orderBy(calCalendars.lastSyncAt).limit(limit);
  for (const r of rows) await syncCalendar(ctx, r.id);
  // Calendar lists drift too (new shared calendars): relist accounts daily.
  const accts = await ctx.db.select().from(calAccounts).where(and(ne(calAccounts.provider, "vixi"), eq(calAccounts.status, "ok"), or(isNull(calAccounts.lastFullSyncAt), lt(calAccounts.lastFullSyncAt, new Date(now - 86_400_000))))).limit(20);
  for (const a of accts) {
    try { await refreshCalendarList(ctx, a, await adapterFor(ctx, a, {} as CalendarRow)); } catch (e) { await markAccountError(ctx, a.id, e); }
  }
  return rows.length;
}

// ───────────────────────────── webhooks

/** Google push: headers X-Goog-Channel-ID / -Token / -Resource-State. Always 200 for unknown channels (stop retries). */
export async function handleGoogleHook(ctx: Ctx, headers: Record<string, unknown>): Promise<{ status: number }> {
  const channelId = String(headers["x-goog-channel-id"] ?? "");
  const token = String(headers["x-goog-channel-token"] ?? "");
  const state = String(headers["x-goog-resource-state"] ?? "");
  if (!channelId) return { status: 400 };
  const [ch] = await ctx.db.select().from(calChannels).where(eq(calChannels.channelId, channelId));
  if (!ch || !ch.calendarId) return { status: 200 };
  if (!token || !sameHash(sha(token), ch.tokenHash)) return { status: 401 };
  if (state === "sync") return { status: 200 }; // the handshake right after watch
  scheduleSync(ctx, ch.calendarId);
  return { status: 200 };
}

/** Graph change notifications: validationToken echo is handled by the route; here clientState is checked per item. */
export async function handleGraphHook(ctx: Ctx, body: unknown): Promise<{ status: number }> {
  const items = (body as { value?: Array<Record<string, unknown>> })?.value ?? [];
  let bad = 0;
  for (const it of items) {
    const subId = String(it.subscriptionId ?? "");
    const [ch] = await ctx.db.select().from(calChannels).where(eq(calChannels.channelId, subId));
    if (!ch) continue;
    if (!it.clientState || !sameHash(sha(String(it.clientState)), ch.tokenHash)) { bad++; continue; }
    const lifecycle = String(it.lifecycleEvent ?? "");
    if (lifecycle === "reauthorizationRequired" || lifecycle === "subscriptionRemoved") {
      await ctx.db.update(calChannels).set({ expiresAt: new Date(ctx.clock.now()) }).where(eq(calChannels.id, ch.id)); // renew job picks it up
      continue;
    }
    const cals = await ctx.db.select({ id: calCalendars.id }).from(calCalendars).where(and(eq(calCalendars.accountId, ch.accountId), eq(calCalendars.visible, true), isNull(calCalendars.deletedAt)));
    for (const c of cals) scheduleSync(ctx, c.id);
  }
  return { status: bad && bad === items.length ? 401 : 202 };
}

const pendingSyncs = new Map<string, NodeJS.Timeout>();
/** Debounced background sync (providers often send bursts). */
function scheduleSync(ctx: Ctx, calendarId: string, delayMs = 1500) {
  if (pendingSyncs.has(calendarId)) return;
  const t = setTimeout(() => {
    pendingSyncs.delete(calendarId);
    void syncCalendar(ctx, calendarId).catch((e) => ctx.log.warn({ err: String(e), calendarId }, "pushed sync failed"));
  }, delayMs);
  t.unref();
  pendingSyncs.set(calendarId, t);
}
