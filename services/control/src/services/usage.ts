// Settings → Usage (docs/BILLING.md "Usage and cost"): each person's metered cost by kind of work, day, chat/automation
// and model tier, for themselves and (with `usage.read`) for everyone in their organization.
//
// Truth source: every model call (chat, helpers, automations, image generation, embeddings) goes through the LiteLLM
// proxy on the person's own virtual key, so LiteLLM's spend logs hold all metered usage. The `usage-sync` job copies them
// into `usage_events` (0072) with our own cost (model-costs.ts, exact tokens) and the friendly tier; reads aggregate in
// Postgres (index on user_id, occurred_at). A chat call is refined when read: a session the instance reported as a
// helper → helpers; a session an automation run recorded (or upstream's `cron_…` ids) → automations.
import { IMAGE_MODELS, UNMETERED_CATEGORIES, USAGE_CATEGORIES, isUsageCategory, type OrgUsageMember, type UsageCategory, type UsageCostDay, type UsageCostTotals, type UsageItem, type UsageRange, type UsageSlice, type UsageSummary, type UsageTier, type UsageTopItem } from "@hermes/protocol";
import { and, eq, inArray, notLike, sql } from "drizzle-orm";
import type { Ctx } from "../context";
import { automationRuns, automations, chatSessions, usageEvents, usageSessions, usageSync, users } from "../db/schema";
import { cadRates } from "./fx";
import { rowUser, spendLogs, type SpendLogRow } from "./litellm";
import { costUsd, priceKey, uncachedInput, usageOf } from "./model-costs";

const SOURCE = "litellm";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** First copy reaches back this far. */
const BACKFILL_DAYS = 95;
/** Re-read from a little before the cursor: LiteLLM writes spend logs in batches, a row can land after newer ones. */
const OVERLAP_MS = 15 * 60_000;
/** Price of one gemini-nano-banana-2.1 image at 1K (Google list price, Standard tier, read 2026-11-27: 1K $0.0336, 2K $0.0504,
 *  4K $0.113) (services/model-proxy/config.yaml) when LiteLLM gives no spend. */
const IMAGE_USD = 0.0336;
const EMBED_USD_PER_MTOK = 0.02;

// ---------------------------------------------------------------- classify one spend-log row

export interface ClassifiedRow {
  id: string; userId: string; occurredAt: Date; category: UsageCategory; tier: UsageTier; sessionId: string | null;
  inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number; units: number; costMicros: number;
}

export function tierOf(model: string | null): UsageTier {
  if (!model) return "other";
  if (IMAGE_MODELS.some((m) => model.includes(m)) || /stability|sd3|image/i.test(model)) return "image";
  if (/embed/i.test(model)) return "embed";
  const k = priceKey(model);
  if (k?.includes("flash") || k?.includes("hydrogen")) return "fast";
  if (k?.includes("carbon") || k?.includes("neon") || k?.includes("pro")) return "smart";
  return "other";
}

/**
 * The session a call is billed to. The instance tags a helper's or an automation run's own calls with
 * `x-litellm-spend-logs-metadata: {"vixi":{kind,session}}` (images patch p21), because LiteLLM's session id is the ROOT chat
 * for a whole delegate tree: that tag wins, so the helper's id matches `usage_sessions` and `vixiauto_<run>` matches
 * `automation_runs.session_id`.
 */
export function sessionOf(r: SpendLogRow): string | null {
  const m = (r.metadata ?? {}) as Record<string, unknown>;
  const tag = (m.spend_logs_metadata as { vixi?: { session?: unknown } } | null | undefined)?.vixi?.session;
  const v = (typeof tag === "string" && tag.trim() ? tag : null) ?? (r as { session_id?: unknown }).session_id ?? m.litellm_session_id ?? m.session_id;
  return typeof v === "string" && v.trim() ? v.trim().slice(0, 200) : null;
}

/** A LiteLLM spend-log row as a usage event, or null (no request id / person / time). */
export function classify(r: SpendLogRow): ClassifiedRow | null {
  const userId = rowUser(r);
  if (!r.request_id || !userId || !UUID.test(userId) || !r.startTime) return null;
  const at = new Date(r.startTime);
  if (Number.isNaN(at.getTime())) return null;
  const model = r.model_group || r.model || null;
  const callType = String((r as { call_type?: unknown }).call_type ?? "");
  const tier = /image/i.test(callType) ? "image" : /embed/i.test(callType) ? "embed" : tierOf(model);
  const u = usageOf(r);
  const spend = typeof r.spend === "number" && Number.isFinite(r.spend) && r.spend > 0 ? r.spend : 0;
  let usd: number; let units = 0;
  if (tier === "image") { usd = spend || IMAGE_USD; units = 1; }
  else if (tier === "embed") usd = (u.promptTokens * EMBED_USD_PER_MTOK) / 1e6 || spend;
  else usd = costUsd(model, u, at) ?? spend;
  return {
    id: `${SOURCE}:${r.request_id}`, userId: userId.toLowerCase(), occurredAt: at,
    category: tier === "image" ? "images" : tier === "embed" ? "files" : "chat", tier, sessionId: sessionOf(r),
    inputTokens: uncachedInput(u), outputTokens: u.outputTokens, cacheReadTokens: u.cacheReadTokens, cacheWriteTokens: u.cacheWriteTokens,
    units, costMicros: Math.round(usd * 1e6),
  };
}

// ---------------------------------------------------------------- copy from LiteLLM

/** One LiteLLM spend/logs read covers this much (the endpoint has no paging: a whole backfill in one read timed out). */
const CHUNK_MS = 86_400_000;
/** How long one sync keeps reading days; a first backfill that needs longer finishes on the next ticks (every 5 min). */
const SYNC_BUDGET_MS = 20_000;

/** A deleted account's tombstone address (services/account-deletion.ts DELETED_DOMAIN). */
const DELETED_EMAILS = "%@deleted.invalid";

/** Per-user reads running at once when the whole-window read fails. */
const USER_READ_PARALLEL = 8;

/**
 * One window of LiteLLM spend logs. LiteLLM has no paging and filters by whole days, so a busy day (QA load: 15.7k rows,
 * ~12 MB+) can answer 502 / time out for ever, and the cursor could never pass it. When the whole read fails it is
 * retried per person (the endpoint takes `user_id`), which is small; a person whose read still fails is skipped with an
 * error log ("usage-sync skipped") and the cursor moves on. Only when EVERY per-person read fails (proxy down) does it
 * throw, so an outage never skips a window. Rows are keyed by request id, so re-reads never double count.
 */
export async function readWindow(ctx: Ctx, from: Date, to: Date): Promise<SpendLogRow[]> {
  try { return await spendLogs(ctx, from, to); } catch (first) {
    ctx.log.warn({ err: String(first), from, to }, "usage-sync: window read failed, retrying per person");
    const people = (await ctx.db.select({ id: users.id }).from(users).where(notLike(users.email, DELETED_EMAILS))).map((u) => u.id);
    if (!people.length) throw first;
    const out: SpendLogRow[] = [];
    const failed: string[] = [];
    for (let i = 0; i < people.length; i += USER_READ_PARALLEL) {
      await Promise.all(people.slice(i, i + USER_READ_PARALLEL).map(async (id) => {
        try { out.push(...await spendLogs(ctx, from, to, id)); } catch { failed.push(id); }
      }));
    }
    if (failed.length === people.length) throw first;
    if (failed.length) ctx.log.error({ from, to, skipped: failed.length, users: failed.slice(0, 20) }, "usage-sync skipped: spend logs unreadable for these people in this window");
    return out;
  }
}

/** Copies new spend-log rows into usage_events (idempotent: the id is LiteLLM's request id), one day at a time from the
 *  cursor; the cursor moves after each day, so a slow or failed read never loses or repeats work. Returns rows inserted. */
export async function syncUsage(ctx: Ctx): Promise<number> {
  const now = ctx.clock.now();
  const [cur] = await ctx.db.select().from(usageSync).where(eq(usageSync.source, SOURCE));
  let start = cur ? cur.cursor.getTime() : now - BACKFILL_DAYS * 86_400_000;
  let inserted = 0;
  const began = Date.now();
  for (let n = 0; start < now && (n === 0 || Date.now() - began < SYNC_BUDGET_MS); n++) {
    const end = Math.min(now, start + CHUNK_MS);
    const from = new Date(Math.max(0, start - (cur || n > 0 ? OVERLAP_MS : 0)));
    const raw = await readWindow(ctx, from, new Date(end));
    const rows = raw.map(classify).filter((r): r is ClassifiedRow => r !== null);
    if (rows.length) {
      // Only people we know (the FK); a deleted account's leftover rows are skipped. Its tombstone keeps the users row, so
      // without the email filter the BACKFILL/OVERLAP re-reads put its usage back after the deletion removed it.
      const ids = [...new Set(rows.map((r) => r.userId))];
      const known = new Set((await ctx.db.select({ id: users.id }).from(users).where(and(inArray(users.id, ids), notLike(users.email, DELETED_EMAILS)))).map((u) => u.id));
      const keep = rows.filter((r) => known.has(r.userId));
      for (let i = 0; i < keep.length; i += 500) {
        const res = await ctx.db.insert(usageEvents).values(keep.slice(i, i + 500).map((r) => ({ ...r, source: SOURCE })))
          .onConflictDoNothing({ target: usageEvents.id }).returning({ id: usageEvents.id });
        inserted += res.length;
      }
    }
    const cursor = new Date(end), syncedAt = new Date(now);
    await ctx.db.insert(usageSync).values({ source: SOURCE, cursor, syncedAt })
      .onConflictDoUpdate({ target: usageSync.source, set: { cursor, syncedAt } });
    start = end;
  }
  return inserted;
}

const FRESH_MS = 10_000;
let inflight: Promise<unknown> | null = null;
/** How long a read waits for a fresh copy before answering with what is already copied. */
const READ_WAIT_MS = 3_000;
/** Before a read: copy again when the last copy is over 10 s old (one at a time per process; a run's helper spend
 *  must show within seconds, not minutes). A failure or a slow copy
 *  never fails or holds the read for long: it answers from the ledger and the copy finishes in the background. */
export async function freshen(ctx: Ctx): Promise<Date | null> {
  const [cur] = await ctx.db.select().from(usageSync).where(eq(usageSync.source, SOURCE));
  if (cur && ctx.clock.now() - cur.syncedAt.getTime() < FRESH_MS) return cur.syncedAt;
  inflight ??= syncUsage(ctx).catch((e) => { ctx.log.warn({ err: e }, "usage sync failed"); }).finally(() => { inflight = null; });
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([inflight, new Promise((r) => { timer = setTimeout(r, READ_WAIT_MS); })]);
  clearTimeout(timer);
  const [after] = await ctx.db.select().from(usageSync).where(eq(usageSync.source, SOURCE));
  return after?.syncedAt ?? null;
}

// ---------------------------------------------------------------- instance reports (helper sessions)

export interface UsageSessionReport { id: string; kind: "helper"; parentId?: string | null; runId?: string | null; label?: string | null }

export async function recordUsageSessions(ctx: Ctx, userId: string, sessions: UsageSessionReport[]) {
  if (!sessions.length) return { recorded: 0 };
  const rows = sessions.map((s) => ({ userId, sessionId: s.id, kind: s.kind, parentSessionId: s.parentId ?? null, runId: s.runId ?? null, label: s.label ?? null }));
  await ctx.db.insert(usageSessions).values(rows).onConflictDoNothing();
  return { recorded: rows.length };
}

// ---------------------------------------------------------------- ranges

export function validTz(tz: string | undefined): string {
  if (!tz) return "UTC";
  try { new Intl.DateTimeFormat("en", { timeZone: tz }); return tz.length <= 64 ? tz : "UTC"; } catch { return "UTC"; }
}

/** [from, to) of a range in `tz`; `period` starts at `periodStart` (the billing period) or the month's start. */
export async function rangeBounds(ctx: Ctx, range: UsageRange, tz: string, periodStart: Date | null): Promise<{ from: Date; to: Date }> {
  const now = new Date(ctx.clock.now());
  const q = async (expr: ReturnType<typeof sql>) => {
    const res = await ctx.db.execute<{ t: string }>(sql`select (${expr})::timestamptz::text as t`);
    return new Date((res as unknown as Array<{ t: string }>)[0]!.t);
  };
  const local = sql`(${now.toISOString()}::timestamptz at time zone ${tz})`;
  const dayStart = (back: number) => q(sql`(date_trunc('day', ${local}) - make_interval(days => ${back})) at time zone ${tz}`);
  switch (range) {
    case "7d": return { from: await dayStart(6), to: now };
    case "30d": return { from: await dayStart(29), to: now };
    case "90d": return { from: await dayStart(89), to: now };
    case "last_month": return {
      from: await q(sql`(date_trunc('month', ${local}) - interval '1 month') at time zone ${tz}`),
      to: await q(sql`date_trunc('month', ${local}) at time zone ${tz}`),
    };
    case "period": if (periodStart && periodStart.getTime() < now.getTime()) return { from: periodStart, to: now };
    // falls through: no billing period → this month
    case "this_month": default: return { from: await q(sql`date_trunc('month', ${local}) at time zone ${tz}`), to: now };
  }
}

// ---------------------------------------------------------------- aggregate

interface Agg {
  userId: string; date: string; category: UsageCategory; tier: UsageTier; sessionId: string | null; lastAt: Date;
  requests: number; inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number; units: number; costUsd: number;
}
interface Ref { kind: "chat" | "automation" | "helpers" | "none"; id: string | null; title: string | null }

/** Per person × local day × category × tier × session, with the category refined and each session's chat/automation. */
async function aggregate(ctx: Ctx, userIds: string[], from: Date, to: Date, tz: string): Promise<Array<Agg & { ref: Ref }>> {
  if (!userIds.length) return [];
  const day = sql<string>`to_char(${usageEvents.occurredAt} at time zone ${tz}, 'YYYY-MM-DD')`;
  const rows = await ctx.db.select({
    userId: usageEvents.userId, date: day, category: usageEvents.category, tier: usageEvents.tier, sessionId: usageEvents.sessionId,
    lastAt: sql<string>`max(${usageEvents.occurredAt})::text`,
    requests: sql<number>`sum(${usageEvents.requests})::float8`, inputTokens: sql<number>`sum(${usageEvents.inputTokens})::float8`,
    outputTokens: sql<number>`sum(${usageEvents.outputTokens})::float8`, cacheReadTokens: sql<number>`sum(${usageEvents.cacheReadTokens})::float8`,
    cacheWriteTokens: sql<number>`sum(${usageEvents.cacheWriteTokens})::float8`, units: sql<number>`sum(${usageEvents.units})::float8`,
    costMicros: sql<number>`sum(${usageEvents.costMicros})::float8`,
  }).from(usageEvents)
    .where(and(inArray(usageEvents.userId, userIds), sql`${usageEvents.occurredAt} >= ${from.toISOString()}::timestamptz`, sql`${usageEvents.occurredAt} < ${to.toISOString()}::timestamptz`))
    .groupBy(sql`1, 2, 3, 4, 5`); // by position: the day expression carries a bound tz parameter

  const sessions = [...new Set(rows.map((r) => r.sessionId).filter((s): s is string => !!s))];
  const helperOf = new Map<string, { parent: string | null; runId: string | null }>();
  const autoOf = new Map<string, { id: string; name: string | null }>();
  const titleOf = new Map<string, string | null>();
  const key = (u: string, s: string) => `${u} ${s}`;
  for (let i = 0; i < sessions.length; i += 1000) {
    const chunk = sessions.slice(i, i + 1000);
    const [hs, as, cs] = await Promise.all([
      ctx.db.select().from(usageSessions).where(and(inArray(usageSessions.userId, userIds), inArray(usageSessions.sessionId, chunk))),
      ctx.db.select({ userId: automationRuns.userId, sessionId: automationRuns.sessionId, id: automations.id, name: automations.name })
        .from(automationRuns).innerJoin(automations, eq(automations.id, automationRuns.automationId))
        .where(and(inArray(automationRuns.userId, userIds), inArray(automationRuns.sessionId, chunk))),
      ctx.db.select({ userId: chatSessions.userId, id: chatSessions.id, title: chatSessions.title }).from(chatSessions)
        .where(and(inArray(chatSessions.userId, userIds), inArray(chatSessions.id, chunk))),
    ]);
    for (const h of hs) helperOf.set(key(h.userId, h.sessionId), { parent: h.parentSessionId, runId: h.runId });
    for (const a of as) if (a.sessionId) autoOf.set(key(a.userId, a.sessionId), { id: a.id, name: a.name });
    for (const c of cs) titleOf.set(key(c.userId, c.id), c.title);
  }
  // A helper whose parent chat is an automation's still counts as helpers (the work kind), titled by its parent chat.
  return rows.map((r) => {
    let category = (isUsageCategory(r.category) ? r.category : "other") as UsageCategory;
    let ref: Ref = { kind: "none", id: null, title: null };
    const s = r.sessionId;
    if (s && category === "chat") {
      const h = helperOf.get(key(r.userId, s));
      const a = autoOf.get(key(r.userId, s));
      if (h) { category = "helpers"; const parent = h.parent ?? s; ref = { kind: "helpers", id: h.runId ?? parent, title: titleOf.get(key(r.userId, parent)) ?? null }; }
      else if (a) { category = "automations"; ref = { kind: "automation", id: a.id, title: a.name }; }
      else if (s.startsWith("cron_")) { category = "automations"; ref = { kind: "automation", id: s.split("_")[1] ?? s, title: null }; }
      else ref = { kind: "chat", id: s, title: titleOf.get(key(r.userId, s)) ?? null };
    } else if (s) ref = { kind: "chat", id: s, title: titleOf.get(key(r.userId, s)) ?? null };
    return {
      userId: r.userId, date: r.date, category, tier: (r.tier as UsageTier) ?? "other", sessionId: s, lastAt: new Date(r.lastAt),
      requests: r.requests, inputTokens: r.inputTokens, outputTokens: r.outputTokens, cacheReadTokens: r.cacheReadTokens,
      cacheWriteTokens: r.cacheWriteTokens, units: r.units, costUsd: r.costMicros / 1e6, ref,
    };
  });
}

/** CAD per USD (Bank of Canada), or null → amounts stay in USD. */
async function fx(ctx: Ctx): Promise<{ currency: "CAD" | "USD"; rate: number }> {
  try { const r = (await cadRates(ctx)).USD; if (r && r > 0) return { currency: "CAD", rate: r }; } catch { /* below */ }
  return { currency: "USD", rate: 1 };
}

const money = (n: number) => Math.round(n * 1e4) / 1e4;
const emptyTotals = (): UsageCostTotals => ({ cost: 0, requests: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, units: 0 });

function localDays(from: Date, to: Date, tz: string): string[] {
  const f = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" });
  const out: string[] = [];
  const last = f.format(new Date(to.getTime() - 1));
  for (let t = from.getTime(); out.length < 400; t += 86_400_000) {
    const d = f.format(new Date(t));
    if (out.at(-1) !== d) out.push(d);
    if (d >= last) break;
  }
  return out;
}

export interface ReportInput { userIds: string[]; range: UsageRange; tz: string; periodStart: Date | null }

export async function usageSummary(ctx: Ctx, i: ReportInput): Promise<UsageSummary & { _rows: Array<Agg & { ref: Ref }>; _rate: number }> {
  const syncedAt = await freshen(ctx);
  const { from, to } = await rangeBounds(ctx, i.range, i.tz, i.periodStart);
  const span = Math.max(1, to.getTime() - from.getTime());
  const [rows, prevRows, { currency, rate }] = await Promise.all([
    aggregate(ctx, i.userIds, from, to, i.tz),
    i.userIds.length ? ctx.db.select({ c: sql<number>`coalesce(sum(${usageEvents.costMicros}),0)::float8` }).from(usageEvents)
      .where(and(inArray(usageEvents.userId, i.userIds), sql`${usageEvents.occurredAt} >= ${new Date(from.getTime() - span).toISOString()}::timestamptz`, sql`${usageEvents.occurredAt} < ${from.toISOString()}::timestamptz`))
      : Promise.resolve([{ c: 0 }]),
    fx(ctx),
  ]);
  const totals = emptyTotals();
  const cat = new Map<UsageCategory, { cost: number; requests: number }>();
  const tier = new Map<UsageTier, { cost: number; requests: number }>();
  const days = new Map<string, UsageCostDay>(localDays(from, to, i.tz).map((d) => [d, { date: d, cost: 0, requests: 0, byCategory: {} }]));
  const top = new Map<string, UsageTopItem>();
  for (const r of rows) {
    const c = r.costUsd * rate;
    totals.cost += c; totals.requests += r.requests; totals.inputTokens += r.inputTokens; totals.outputTokens += r.outputTokens;
    totals.cacheReadTokens += r.cacheReadTokens; totals.cacheWriteTokens += r.cacheWriteTokens; totals.units += r.units;
    const cs = cat.get(r.category) ?? { cost: 0, requests: 0 }; cs.cost += c; cs.requests += r.requests; cat.set(r.category, cs);
    const ts = tier.get(r.tier) ?? { cost: 0, requests: 0 }; ts.cost += c; ts.requests += r.requests; tier.set(r.tier, ts);
    const d = days.get(r.date) ?? { date: r.date, cost: 0, requests: 0, byCategory: {} };
    d.cost += c; d.requests += r.requests; d.byCategory[r.category] = (d.byCategory[r.category] ?? 0) + c; days.set(r.date, d);
    if (r.ref.kind === "chat" || r.ref.kind === "automation") {
      const k = `${r.ref.kind}:${r.userId}:${r.ref.id}`;
      const t = top.get(k) ?? { kind: r.ref.kind, id: r.ref.id!, title: r.ref.title, cost: 0, requests: 0, lastAt: r.lastAt.toISOString() };
      t.cost += c; t.requests += r.requests; if (r.lastAt.toISOString() > t.lastAt) t.lastAt = r.lastAt.toISOString();
      top.set(k, t);
    }
  }
  const share = (c: number) => (totals.cost > 0 ? Math.round((c / totals.cost) * 1000) / 1000 : 0);
  const slice = <K extends string>(key: K, v: { cost: number; requests: number } | undefined): UsageSlice<K> =>
    ({ key, cost: money(v?.cost ?? 0), requests: v?.requests ?? 0, share: share(v?.cost ?? 0) });
  const tops = [...top.values()].map((t) => ({ ...t, cost: money(t.cost) })).sort((a, b) => b.cost - a.cost);
  return {
    range: { key: i.range, from: from.toISOString(), to: to.toISOString(), days: days.size, tz: i.tz },
    currency,
    totals: { ...totals, cost: money(totals.cost) },
    previous: { cost: money((prevRows[0]?.c ?? 0) / 1e6 * rate) },
    byCategory: USAGE_CATEGORIES.map((k) => slice(k, cat.get(k))),
    byTier: [...tier.entries()].map(([k, v]) => slice(k, v)).sort((a, b) => b.cost - a.cost),
    daily: [...days.values()].sort((a, b) => a.date.localeCompare(b.date)).map((d) => ({
      ...d, cost: money(d.cost), byCategory: Object.fromEntries(Object.entries(d.byCategory).map(([k, v]) => [k, money(v)])),
    })),
    top: { chats: tops.filter((t) => t.kind === "chat").slice(0, 5), automations: tops.filter((t) => t.kind === "automation").slice(0, 5) },
    unmetered: [...UNMETERED_CATEGORIES],
    syncedAt: syncedAt?.toISOString() ?? null,
    _rows: rows, _rate: rate,
  };
}

/** Strips the internal fields before sending. */
export function publicSummary<T extends { _rows?: unknown; _rate?: unknown }>(s: T): Omit<T, "_rows" | "_rate"> {
  const { _rows: _r, _rate: _x, ...rest } = s;
  return rest;
}

/** The detail table: newest day first, most expensive first within a day; offset cursor. */
export async function usageItems(ctx: Ctx, i: ReportInput & { cursor?: string | null; limit?: number; withUser?: boolean }) {
  await freshen(ctx);
  const { from, to } = await rangeBounds(ctx, i.range, i.tz, i.periodStart);
  const [rows, { currency, rate }] = await Promise.all([aggregate(ctx, i.userIds, from, to, i.tz), fx(ctx)]);
  // Same chat/automation on the same day and tier → one line (a session can have several stored categories only in theory).
  const items: UsageItem[] = rows.map((r) => ({
    date: r.date, category: r.category, tier: r.tier, ref: r.ref,
    requests: r.requests, inputTokens: r.inputTokens, outputTokens: r.outputTokens, cacheReadTokens: r.cacheReadTokens,
    cacheWriteTokens: r.cacheWriteTokens, units: r.units, cost: money(r.costUsd * rate),
    ...(i.withUser ? { userId: r.userId } : {}),
  })).sort((a, b) => b.date.localeCompare(a.date) || b.cost - a.cost);
  const offset = Math.max(0, Number.parseInt(i.cursor ?? "0", 10) || 0);
  const limit = Math.min(1000, Math.max(1, i.limit ?? 200));
  const page = items.slice(offset, offset + limit);
  return { items: page, currency, nextCursor: offset + limit < items.length ? String(offset + limit) : null };
}

/** One line per member from the summary's rows (members with no usage included, most expensive first). */
export function memberLines(rows: Array<Agg>, rate: number, people: Array<Omit<OrgUsageMember, "cost" | "requests" | "share" | "byCategory">>): OrgUsageMember[] {
  const per = new Map<string, { cost: number; requests: number; byCategory: Partial<Record<UsageCategory, number>> }>();
  let total = 0;
  for (const r of rows) {
    const c = r.costUsd * rate; total += c;
    const p = per.get(r.userId) ?? { cost: 0, requests: 0, byCategory: {} };
    p.cost += c; p.requests += r.requests; p.byCategory[r.category] = money((p.byCategory[r.category] ?? 0) + c);
    per.set(r.userId, p);
  }
  return people.map((m) => {
    const p = per.get(m.userId);
    return { ...m, cost: money(p?.cost ?? 0), requests: p?.requests ?? 0, share: total > 0 ? Math.round(((p?.cost ?? 0) / total) * 1000) / 1000 : 0, byCategory: p?.byCategory ?? {} };
  }).sort((a, b) => b.cost - a.cost || a.name.localeCompare(b.name));
}
