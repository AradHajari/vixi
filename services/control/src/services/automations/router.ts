// ConditionRouter (TIME.md §5.2): personal events from calendar sync, todos, email, connection webhooks, devices and
// locations are matched against the user's active automations (in-memory index per user, invalidated on change),
// gated by filters / activeHours / cooldown / dailyCap / maxRuns / endsAt, and turned into automation_runs.
// Loop guard: an event caused by a run carries causedBy=<runId>; its depth is the parent's + 1, deeper than 2 is dropped.
import type { Attendee, EventDto, Trigger } from "@hermes/protocol";
import { and, eq, gte, inArray, isNull, sql } from "drizzle-orm";
import { createHash } from "node:crypto";
import type { Ctx } from "../../context";
import { automationRuns, automations } from "../../db/schema";
import { type AutomationRow, createRun, kickRun, schedule, setInvalidator, type RunRow } from "./engine";
import { inWindow, localDate, startOfLocalDay } from "./tz";

export type PersonalSource = "calendar" | "todo" | "email" | "connection" | "location" | "device" | "webhook" | "smart" | "web";
export interface PersonalEvent { source: PersonalSource; kind: string; data: Record<string, unknown>; causedBy?: string | null }

export const MAX_DEPTH = 2;

// ───────────── index ─────────────

const INDEX_TTL_MS = 30_000;
const index = new Map<string, { at: number; rows: AutomationRow[] }>();
setInvalidator((userId) => { index.delete(userId); });

async function activeFor(ctx: Ctx, userId: string): Promise<AutomationRow[]> {
  const hit = index.get(userId);
  if (hit && Date.now() - hit.at < INDEX_TTL_MS) return hit.rows;
  const rows = await ctx.db.select().from(automations).where(and(eq(automations.userId, userId), eq(automations.state, "active"), isNull(automations.deletedAt)));
  index.set(userId, { at: Date.now(), rows });
  return rows;
}

/** Does the user have an active automation listening to this source? (cached index; cheap for hot paths like presence). */
export async function hasActiveSource(ctx: Ctx, userId: string, source: PersonalSource): Promise<boolean> {
  return (await activeFor(ctx, userId)).some((a) => SOURCE_OF[a.trigger.type] === source);
}

// ───────────── matching (pure) ─────────────

const SOURCE_OF: Partial<Record<Trigger["type"], PersonalSource>> = {
  calendar_change: "calendar", todo: "todo", email: "email", connection_event: "connection", location: "location", device: "device",
};

const lc = (s: unknown) => (typeof s === "string" ? s.toLowerCase() : "");
const domainOf = (e: string) => e.split("@")[1]?.toLowerCase() ?? "";

/** Calendar filter on an event (calendar_change / calendar_relative). `ownDomain` = the user's email domain. */
export function eventMatches(f: { calendarIds?: string[]; titleContains?: string; externalAttendees?: boolean; hasVideo?: boolean; minAttendees?: number } | undefined, e: Pick<EventDto, "calendarId" | "title" | "attendees" | "conferenceUrl">, ownDomain?: string | null): boolean {
  if (!f) return true;
  if (f.calendarIds?.length && !f.calendarIds.includes(e.calendarId)) return false;
  if (f.titleContains && !lc(e.title).includes(lc(f.titleContains))) return false;
  if (f.hasVideo !== undefined && !!e.conferenceUrl !== f.hasVideo) return false;
  const others = (e.attendees ?? []).filter((x: Attendee) => !x.self);
  if (f.minAttendees !== undefined && others.length < f.minAttendees) return false;
  if (f.externalAttendees !== undefined) {
    const ext = others.some((x) => !ownDomain || domainOf(x.email) !== ownDomain);
    if (ext !== f.externalAttendees) return false;
  }
  return true;
}

/** Does this trigger care about the event? (filters only; gates are separate). */
export function triggerMatches(t: Trigger, ev: PersonalEvent, o: { ownDomain?: string | null; automationId?: string } = {}): boolean {
  const d = ev.data;
  switch (t.type) {
    case "calendar_change": {
      if (ev.source !== "calendar" || !t.on.includes(ev.kind as never)) return false;
      const e = (d.event ?? d) as EventDto;
      return eventMatches(t.filter, e, o.ownDomain);
    }
    case "todo": {
      if (ev.source !== "todo" || ev.kind !== t.on) return false;
      const todo = (d.todo ?? d) as { listId?: string };
      return !t.listId || todo.listId === t.listId;
    }
    case "email": {
      if (ev.source !== "email") return false;
      if (t.provider && d.provider && d.provider !== t.provider) return false;
      if (t.from && !lc(d.from).includes(lc(t.from))) return false;
      if (t.subjectContains && !lc(d.subject).includes(lc(t.subjectContains))) return false;
      if (t.hasAttachment !== undefined && !!d.hasAttachment !== t.hasAttachment) return false;
      if (t.query) {
        // Simple query terms: every word must appear in from/subject/snippet (Gmail-style operators are applied by the poller).
        const hay = `${lc(d.from)} ${lc(d.subject)} ${lc(d.snippet)}`;
        const words = t.query.toLowerCase().split(/\s+/).filter((w) => w && !w.includes(":"));
        if (!words.every((w) => hay.includes(w))) return false;
      }
      return true;
    }
    case "connection_event": {
      if (ev.source !== "connection" || lc(d.connection) !== lc(t.connection) || lc(ev.kind) !== lc(t.event)) return false;
      for (const [k, v] of Object.entries(t.filter ?? {})) {
        const got = k.split(".").reduce<unknown>((acc, p) => (acc && typeof acc === "object" ? (acc as Record<string, unknown>)[p] : undefined), d.payload ?? d);
        if (lc(String(got ?? "")) !== lc(v)) return false;
      }
      return true;
    }
    case "location": {
      if (ev.source !== "location" || ev.kind !== t.on) return false;
      if (d.automationId) return d.automationId === o.automationId;
      const lat = Number(d.lat), lng = Number(d.lng);
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) return false;
      return haversineM(lat, lng, t.place.lat, t.place.lng) <= t.place.radiusM;
    }
    case "device": {
      if (ev.source !== "device" || ev.kind !== t.on) return false;
      return !t.deviceId || d.deviceId === t.deviceId;
    }
    default: return false;
  }
}

export function haversineM(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6_371_000, toR = (x: number) => (x * Math.PI) / 180;
  const a = Math.sin(toR(lat2 - lat1) / 2) ** 2 + Math.cos(toR(lat1)) * Math.cos(toR(lat2)) * Math.sin(toR(lng2 - lng1) / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

/** Stable key for an event payload (dedupe). */
export function eventKey(ev: PersonalEvent): string {
  const d = ev.data as Record<string, unknown> & { event?: { id?: string; updatedAt?: string }; todo?: { id?: string } };
  const id = (d.id as string | undefined) ?? d.event?.id ?? d.todo?.id ?? d.messageId ?? d.deliveryId;
  const ver = (d.event?.updatedAt as string | undefined) ?? (d.version as string | undefined) ?? "";
  if (id) return `${ev.source}:${ev.kind}:${id}${ver ? `@${ver}` : ""}`;
  return `${ev.source}:${ev.kind}:${createHash("sha256").update(JSON.stringify(d)).digest("hex").slice(0, 24)}`;
}

// ───────────── gates ─────────────

export interface GateResult { ok: boolean; why?: string }

export async function gates(ctx: Ctx, a: AutomationRow, nowMs: number): Promise<GateResult> {
  const tz = a.tz ?? "UTC";
  if (a.endsAt && nowMs > a.endsAt.getTime()) return { ok: false, why: "ended" };
  if (a.maxRuns !== null && a.runCount >= a.maxRuns) return { ok: false, why: "max_runs" };
  const ah = a.trigger.activeHours;
  if (ah && !inWindow(nowMs, tz, ah)) return { ok: false, why: "active_hours" };
  if (a.cooldownMin > 0 && a.lastRunAt && nowMs - a.lastRunAt.getTime() < a.cooldownMin * 60_000) return { ok: false, why: "cooldown" };
  if (a.dailyCap) {
    const start = new Date(startOfLocalDay(localDate(nowMs, tz), tz));
    const [{ n }] = await ctx.db.select({ n: sql<number>`count(*)::int` }).from(automationRuns)
      .where(and(eq(automationRuns.automationId, a.id), gte(automationRuns.createdAt, start), inArray(automationRuns.status, ["queued", "waking", "running", "ok", "silent", "needs_input", "failed"]))) as [{ n: number }];
    if (n >= a.dailyCap) return { ok: false, why: "daily_cap" };
  }
  return { ok: true };
}

async function depthOf(ctx: Ctx, causedBy: string | null | undefined): Promise<number> {
  if (!causedBy) return 0;
  const [r] = await ctx.db.select({ reason: automationRuns.reason }).from(automationRuns).where(eq(automationRuns.id, causedBy));
  if (!r) return 1;
  return Number((r.reason as { depth?: number } | null)?.depth ?? 0) + 1;
}

// ───────────── entry points ─────────────

/** Fires one automation for an event (used by the router, pollers, webhooks and signals). null = gated/duplicate. */
export async function fireFor(ctx: Ctx, a: AutomationRow, ev: PersonalEvent, depth = 0, dedupe?: string): Promise<RunRow | null> {
  const nowMs = ctx.clock.now();
  const g = await gates(ctx, a, nowMs);
  if (!g.ok) { ctx.log.debug({ automationId: a.id, why: g.why }, "automation gated"); return null; }
  const run = await createRun(ctx, a, { reason: { source: ev.source, kind: ev.kind, data: ev.data, depth, ...(ev.causedBy ? { causedBy: ev.causedBy } : {}) }, dedupeKey: `${a.id}:${dedupe ?? eventKey(ev)}` });
  if (!run) return null;
  index.delete(a.userId); // runCount/lastRunAt changed
  await kickRun(ctx, run.id);
  // Finished conditions ("until it happens once").
  if (a.maxRuns !== null && a.runCount + 1 >= a.maxRuns) {
    await ctx.db.update(automations).set({ state: "done", nextRunAt: null }).where(eq(automations.id, a.id));
    await ctx.events.event(a.userId, "automation.changed", { id: a.id });
  }
  return run;
}

/**
 * The single entry for personal events. Also re-plans calendar_relative automations on calendar changes.
 * Returns the runs created.
 */
export async function emitPersonal(ctx: Ctx, userId: string, ev: PersonalEvent): Promise<RunRow[]> {
  const depth = await depthOf(ctx, ev.causedBy);
  if (depth > MAX_DEPTH) { ctx.log.info({ userId, source: ev.source, causedBy: ev.causedBy }, "automation loop guard: dropped"); return []; }
  const rows = await activeFor(ctx, userId);
  const out: RunRow[] = [];
  let ownDomain: string | null | undefined;
  for (const a of rows) {
    if (ev.source === "calendar" && a.trigger.type === "calendar_relative") { await schedule(ctx, a).catch(() => undefined); continue; }
    if (SOURCE_OF[a.trigger.type] !== ev.source) continue;
    if (ownDomain === undefined && a.trigger.type === "calendar_change") ownDomain = await userDomain(ctx, userId);
    if (!triggerMatches(a.trigger, ev, { ownDomain, automationId: a.id })) continue;
    const r = await fireFor(ctx, a, ev, depth).catch((err) => { ctx.log.warn({ err: String(err), automationId: a.id }, "automation fire failed"); return null; });
    if (r) out.push(r);
  }
  return out;
}

async function userDomain(ctx: Ctx, userId: string): Promise<string | null> {
  const r = await ctx.db.execute<{ email: string }>(sql`select email from users where id = ${userId}`);
  const e = (r as unknown as Array<{ email: string }>)[0]?.email;
  return e ? domainOf(e) : null;
}

/** The automation run a session belongs to (loop guard for changes made from automation sessions). */
export async function runForSession(ctx: Ctx, userId: string, sessionId: string | null | undefined): Promise<string | null> {
  if (!sessionId) return null;
  const [r] = await ctx.db.select({ id: automationRuns.id }).from(automationRuns).where(and(eq(automationRuns.userId, userId), eq(automationRuns.sessionId, sessionId))).limit(1);
  return r?.id ?? null;
}
