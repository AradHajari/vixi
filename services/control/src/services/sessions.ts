// Cross-device sessions: the account-level chat session index (docs/handoffs/cross-device-contract.md, Control section).
// The instance sidecar reports rows and deletes (POST /internal/instance/sessions); every device lists them (GET /v1/sessions).
// The index is a cache only the instance writes: the instance decides which chats exist and what they are called.
import { stripProtocolMarkers } from "@hermes/client";
import { and, desc, eq, inArray, isNotNull, isNull, or, sql } from "drizzle-orm";
import { type ApprovalWhat, approvalWhatText, isInternalSessionTitle, notifyEventOf, SessionOrigin, SessionRunState, type SessionActivityEvent, type SessionDeviceInfo, type SwarmAskAccountEvent, type SwarmAskDoneAccountEvent, VIEWING_TTL_S } from "@hermes/protocol";
import { z } from "zod";
import type { Ctx } from "../context";
import { automationRuns, automations, type ChatSessionDevice, chatSessions, devices } from "../db/schema";
import { CHANNEL_PREFIX } from "../lib/events";
import { devicesOnline, NODE_ONLINE_WINDOW_MS, sessionViewed } from "./device-presence";
import { sendPushDetailed } from "./push";
import { attendedDevices, chatNoticeAllowed } from "./notify-prefs";
import { inheritFork } from "./session-fork";
import { bumpWorkspacesForSessions, sessionWorkspaceFilter, workspacesForSessions } from "./workspaces";
import { redisKey } from "../lib/redis";

/** Shared with clients: packages/protocol/src/realtime.ts. */
export const Origin = SessionOrigin;
export type Origin = SessionOrigin;

export const SessionReport = z.object({
  id: z.string().min(1).max(200),
  title: z.string().max(500).nullable().optional(),
  origin: Origin.nullable().optional(),
  runState: SessionRunState,
  runId: z.string().max(200).nullable().optional(),
  lastSeq: z.number().int().min(0),
  lastActive: z.number().int().min(0),
  /** A forked chat's first report names the chat it was forked from: it joins that chat's workspace and project (session-fork.ts). */
  forkOf: z.string().min(1).max(200).optional(),
  /** The chat's devices (devices-live contract A/B); absent (older sidecars) = keep the stored value. */
  devices: z.array(z.object({
    deviceId: z.string().uuid().transform((x) => x.toLowerCase()),
    state: z.enum(["connected", "disconnected"]),
    isDefault: z.boolean(),
    lastUsedAt: z.number().int().min(0).nullable(),
  })).max(50).optional(),
});
/** One sidecar report: rows to upsert and ids the instance no longer has (deleted, archived or hidden). Old sidecars send rows only. */
export const SessionReports = z.object({
  sessions: z.array(SessionReport).max(100).default([]),
  deleted: z.array(z.string().min(1).max(200)).max(100).default([]),
}).refine((b) => b.sessions.length + b.deleted.length > 0, "empty report");
export type SessionReport = z.infer<typeof SessionReport>;
export type SessionReportBody = z.infer<typeof SessionReports>;

/** Online = the edge's presence key (services/device-presence.ts); this last_seen window is only its fallback. */
export { NODE_ONLINE_WINDOW_MS };

/** SQL twin of isInternalSessionTitle: rows stored before a sidecar knew to skip them stay out of every list. */
export const notInternalSession = sql`coalesce(${chatSessions.title}, '') !~* '^\\s*subagent\\s*:'`;

type Row = typeof chatSessions.$inferSelect;
const originOf = (r: Row): Origin => ({ kind: r.originKind, deviceId: r.originDeviceId, name: r.originName, os: (r.originOs as Origin["os"]) ?? null });

export type { SessionDeviceInfo };
interface DeviceFacts { name: string; os: string | null; online: boolean }

/** The reported devices; a node-origin row reported before session devices counts its origin as connected and default. */
function reportedDevices(r: Row): ChatSessionDevice[] {
  if (r.devices.length || r.originKind !== "node" || !r.originDeviceId) return r.devices;
  return [{ deviceId: r.originDeviceId, state: "connected", isDefault: true, lastUsedAt: null }];
}

/** name / os / online of every device the rows mention (origin or session devices), from the user's devices table. */
async function deviceFacts(ctx: Ctx, userId: string, rows: Row[]): Promise<Map<string, DeviceFacts>> {
  const ids = [...new Set(rows.flatMap((r) => [...reportedDevices(r).map((d) => d.deviceId), ...(r.originKind === "node" && r.originDeviceId ? [r.originDeviceId] : [])]))];
  const out = new Map<string, DeviceFacts>();
  if (!ids.length) return out;
  const ds = await ctx.db.select({ id: devices.id, name: devices.name, os: devices.os, lastSeenAt: devices.lastSeenAt }).from(devices)
    .where(and(eq(devices.userId, userId), inArray(devices.id, ids), isNull(devices.revokedAt)));
  const online = await devicesOnline(ctx, ds);
  for (const d of ds) out.set(d.id, { name: d.name, os: d.os ?? null, online: !!online.get(d.id) });
  return out;
}

function devicesOf(r: Row, facts: Map<string, DeviceFacts>): SessionDeviceInfo[] {
  return reportedDevices(r).flatMap((d) => {
    const f = facts.get(d.deviceId);
    return f ? [{ id: d.deviceId, name: f.name, os: f.os, online: f.online, state: d.state, isDefault: d.isDefault, lastUsedAt: d.lastUsedAt }] : [];
  });
}

/**
 * Applies one instance report for `userId`: upserts the reported rows (one `session.activity` event per applied row),
 * then removes the deleted ids (one `session.deleted` event per removed row). A report older than the stored row
 * (lastActive went backwards: reordered batches) is ignored. Origin is only written when reported, so a row reported
 * before its meta keeps "Vixi cloud" until the origin arrives. An id both reported and deleted ends up deleted.
 * No tombstones: the sidecar never reports a chat the instance answers 404 for, so a deleted row is not resurrected.
 */
export async function applySessionReport(ctx: Ctx, userId: string, body: SessionReportBody) {
  // Internal subagent chats are never indexed; one already stored (older sidecar) is removed like a deleted chat.
  const internal = body.sessions.filter((r) => isInternalSessionTitle(r.title)).map((r) => r.id);
  const gone = [...new Set([...body.deleted, ...internal])];
  const byId = new Map<string, SessionReport>();
  // Last one wins: one statement cannot touch a row twice. A title never carries the agent's out-of-band marker (QA-017).
  for (const r of body.sessions) if (!gone.includes(r.id)) byId.set(r.id, r.title ? { ...r, title: stripProtocolMarkers(r.title) || null } : r);
  const now = new Date(ctx.clock.now());
  // A computer removed (or never known) is not stored again just because the instance still lists it.
  const reportedIds = [...new Set([...byId.values()].flatMap((r) => (r.devices ?? []).map((d) => d.deviceId)))];
  const active = await activeDeviceIds(ctx, userId, reportedIds);
  for (const [id, r] of byId) if (r.devices?.some((d) => !active.has(d.deviceId))) byId.set(id, { ...r, devices: r.devices.filter((d) => active.has(d.deviceId)) });
  const value = (r: SessionReport) => ({
    userId, id: r.id, title: r.title ?? null, runState: r.runState, runId: r.runId ?? null, lastSeq: r.lastSeq, lastActive: new Date(r.lastActive), updatedAt: now,
    ...(r.origin ? { originKind: r.origin.kind, originDeviceId: r.origin.deviceId, originName: r.origin.name, originOs: r.origin.os } : {}),
    ...(r.devices ? { devices: r.devices, deviceIds: [...new Set(r.devices.map((d) => d.deviceId))] } : {}),
  });
  const base = {
    runState: sql`excluded.run_state`, runId: sql`excluded.run_id`, lastSeq: sql`excluded.last_seq`, lastActive: sql`excluded.last_active`, updatedAt: sql`excluded.updated_at`,
    // A report without a title (not named yet) must not erase one already known.
    title: sql`coalesce(excluded.title, ${chatSessions.title})`,
  };
  const origin = { originKind: sql`excluded.origin_kind`, originDeviceId: sql`excluded.origin_device_id`, originName: sql`excluded.origin_name`, originOs: sql`excluded.origin_os` };
  const devs = { devices: sql`excluded.devices`, deviceIds: sql`excluded.device_ids` };
  const setWhere = sql`excluded.last_active >= ${chatSessions.lastActive}`;
  const all = [...byId.values()];
  // Previous run states, to notify on transitions ("done" / "needs your input") once the upsert landed.
  const before = !all.length ? new Map<string, { runState: string; runId: string | null }>() : new Map((await ctx.db.select({ id: chatSessions.id, runState: chatSessions.runState, runId: chatSessions.runId }).from(chatSessions)
    .where(and(eq(chatSessions.userId, userId), inArray(chatSessions.id, all.map((r) => r.id))))).map((r) => [r.id, { runState: r.runState, runId: r.runId }]));
  const applied: Row[] = [];
  // Origin and devices are only written when reported: one statement per combination present.
  for (const [o, d] of [[true, true], [true, false], [false, true], [false, false]] as const) {
    const rows = all.filter((r) => !!r.origin === o && !!r.devices === d);
    if (!rows.length) continue;
    const set = { ...base, ...(o ? origin : {}), ...(d ? devs : {}) };
    applied.push(...await ctx.db.insert(chatSessions).values(rows.map(value))
      .onConflictDoUpdate({ target: [chatSessions.userId, chatSessions.id], set, setWhere }).returning());
  }
  const removed = gone.length ? await ctx.db.delete(chatSessions)
    .where(and(eq(chatSessions.userId, userId), inArray(chatSessions.id, gone))).returning({ id: chatSessions.id }) : [];
  // A fork seen for the first time takes its parent's workspace and project BEFORE the activity events below say where it is.
  for (const r of applied) {
    const parent = byId.get(r.id)?.forkOf;
    if (parent && !before.has(r.id)) await inheritFork(ctx, userId, r.id, parent).catch((err) => ctx.log.warn({ err: String(err), id: r.id }, "fork inherit failed"));
  }
  let sockets = 0;
  const facts = applied.length ? await deviceFacts(ctx, userId, applied) : new Map<string, DeviceFacts>();
  // Workspaces contract A: the chat's workspace rides on the activity event; its workspace's last_active follows the chat.
  const wsOf = applied.length ? await workspacesForSessions(ctx, userId, applied.map((r) => r.id)) : new Map();
  if (wsOf.size) await bumpWorkspacesForSessions(ctx, userId, [...wsOf.keys()]);
  // An agent's own runs: marked on the event (the chat list leaves them out) and told through the run's own notice.
  const bg = applied.length ? await backgroundSessions(ctx, userId, applied.map((r) => r.id)).catch(() => new Map<string, BackgroundRun>()) : new Map<string, BackgroundRun>();
  const batchEvents = [
    ...applied.map((r) => ({ kind: "session.activity" as const, body: activityBody(r, facts, wsOf.get(r.id), bg.has(r.id)) })),
    ...removed.map((r) => ({ kind: "session.deleted" as const, body: { sessionId: r.id } })),
  ];
  if (batchEvents.length) sockets = await ctx.events.eventBatch(userId, batchEvents);
  // A chat no longer waiting (or on a new run) has no open helper ask (§14.1): forget asks whose done was lost, before the
  // notices below look at them.
  await forgetSettledAsks(ctx, userId, applied.filter((r) => r.runState !== "waiting_for_approval" || (!!r.runId && !!before.get(r.id) && before.get(r.id)!.runId !== r.runId)).map((r) => r.id));
  // Push never blocks or fails the instance report.
  // "A chat is done" is not sent for an agent's own run: the run tells the person itself (or stays quiet when it has
  // nothing to say). A turn the person sends in that chat later (the run long over) is told like any chat.
  const ownRun = (id: string) => { const b = bg.get(id); return !!b && (b.active || (!!b.finishedAt && ctx.clock.now() - b.finishedAt.getTime() < BACKGROUND_QUIET_MS)); };
  const notices = applied.map((r) => sessionNotice(before.get(r.id)?.runState, r)).filter((n): n is SessionNotice => !!n && !(n.kind === "session_done" && ownRun(n.sessionId)));
  if (notices.length) void notifySessions(ctx, userId, notices).catch((err) => ctx.log.warn({ err: String(err) }, "session push failed"));
  return { applied: applied.length, deleted: removed.length, sockets };
}

/** The `session.activity` body of one stored row. */
function activityBody(r: Row, facts: Map<string, DeviceFacts>, workspace: unknown, background = false): SessionActivityEvent {
  return { ...(background ? { background: true } : {}), sessionId: r.id, runId: r.runId, runState: r.runState as SessionActivityEvent["runState"], lastSeq: r.lastSeq, title: r.title, origin: originOf(r), lastActive: r.lastActive.getTime(), devices: devicesOf(r, facts), workspace: workspace ?? null };
}

/** Of the reported device ids, the ones that are active devices of this user (unknown and removed ones are never stored). */
async function activeDeviceIds(ctx: Ctx, userId: string, ids: string[]): Promise<Set<string>> {
  if (!ids.length) return new Set();
  const rows = await ctx.db.select({ id: devices.id }).from(devices).where(and(eq(devices.userId, userId), inArray(devices.id, ids), isNull(devices.revokedAt)));
  return new Set(rows.map((r) => r.id.toLowerCase()));
}

/**
 * A computer was removed (QA-094): drop it from every chat's stored devices (so no chat keeps it connected or as its default)
 * and tell the owner's open clients each chat's new device list. One statement: every chat changes together or none does.
 * A later instance report cannot bring it back: applySessionReport stores active devices only.
 */
export async function removeDeviceFromSessions(ctx: Ctx, userId: string, deviceId: string) {
  const id = deviceId.toLowerCase();
  const rows = await ctx.db.update(chatSessions).set({
    devices: sql`coalesce((select jsonb_agg(e) from jsonb_array_elements(${chatSessions.devices}) e where lower(e->>'deviceId') <> ${id}), '[]'::jsonb)`,
    deviceIds: sql`array_remove(${chatSessions.deviceIds}, ${id})`,
  }).where(and(eq(chatSessions.userId, userId), sql`(${id} = any(${chatSessions.deviceIds}) or ${chatSessions.originDeviceId} = ${id}::uuid)`)).returning();
  if (!rows.length) return;
  const [facts, wsOf] = await Promise.all([deviceFacts(ctx, userId, rows), workspacesForSessions(ctx, userId, rows.map((r) => r.id))]);
  await ctx.events.eventBatch(userId, rows.map((u) => ({ kind: "session.activity" as const, body: activityBody(u, facts, wsOf.get(u.id)) })));
}

/** The index as the sidecar's reconcile needs it (ids, titles, activity), newest first; no device join. */
export async function indexForInstance(ctx: Ctx, userId: string, limit = 500) {
  const rows = await ctx.db.select({ id: chatSessions.id, title: chatSessions.title, lastActive: chatSessions.lastActive }).from(chatSessions)
    .where(and(eq(chatSessions.userId, userId), notInternalSession)).orderBy(desc(chatSessions.lastActive)).limit(limit);
  return rows.map((r) => ({ id: r.id, title: r.title, lastActive: r.lastActive.getTime() }));
}

// ---------- background runs (docs/AGENTS.md): an agent's own runs and tasks handed to Vixi ----------
const RUN_SESSION = /^vixiauto_([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;
const BACKGROUND_QUIET_MS = 120_000;
export interface BackgroundRun { active: boolean; finishedAt: Date | null }
const ownedByAgent = or(isNotNull(automations.agentId), isNotNull(automations.system));
/**
 * Of these chat ids, the ones that are the run chat (`vixiauto_<runId>`) of an agent, of one of its routines, or of a task
 * handed to Vixi. They are shown under Agents / Tasks (Activity, "Open chat"), not in the chat list.
 */
export async function backgroundSessions(ctx: Pick<Ctx, "db">, userId: string, ids: string[]): Promise<Map<string, BackgroundRun>> {
  const out = new Map<string, BackgroundRun>();
  const byRun = new Map(ids.flatMap((id) => { const m = RUN_SESSION.exec(id); return m ? [[m[1]!.toLowerCase(), id] as const] : []; }));
  if (!byRun.size) return out;
  const rows = await ctx.db.select({ id: automationRuns.id, status: automationRuns.status, finishedAt: automationRuns.finishedAt })
    .from(automationRuns).innerJoin(automations, eq(automations.id, automationRuns.automationId))
    .where(and(eq(automationRuns.userId, userId), inArray(automationRuns.id, [...byRun.keys()]), ownedByAgent));
  for (const r of rows) out.set(byRun.get(r.id.toLowerCase())!, { active: ["queued", "waking", "running", "needs_input"].includes(r.status), finishedAt: r.finishedAt });
  return out;
}
/** The newest background run chats of the person (see backgroundSessions), for clients that also list the instance's chats. */
export async function recentBackgroundSessionIds(ctx: Pick<Ctx, "db">, userId: string, limit = 300): Promise<string[]> {
  const rows = await ctx.db.select({ sessionId: automationRuns.sessionId }).from(automationRuns).innerJoin(automations, eq(automations.id, automationRuns.automationId))
    .where(and(eq(automationRuns.userId, userId), isNotNull(automationRuns.sessionId), ownedByAgent)).orderBy(desc(automationRuns.createdAt)).limit(limit);
  return rows.map((r) => r.sessionId!).filter(Boolean);
}

export type SessionNoticeKind = "session_input" | "session_done";
export interface SessionNotice { kind: SessionNoticeKind; sessionId: string; runId: string | null; title: string | null; failed: boolean }

/**
 * Which notice (if any) a run-state change deserves: into waiting_for_approval from anything else = "needs your input";
 * into completed/failed from running/waiting_for_approval = "done". Cancelled (the user stopped it) and idle never notify.
 */
export function sessionNotice(prev: string | undefined, r: Pick<Row, "id" | "runId" | "runState" | "title">): SessionNotice | null {
  const base = { sessionId: r.id, runId: r.runId, title: r.title, failed: r.runState === "failed" };
  if (r.runState === "waiting_for_approval" && prev !== "waiting_for_approval") return { kind: "session_input", ...base };
  if ((r.runState === "completed" || r.runState === "failed") && (prev === "running" || prev === "waiting_for_approval")) return { kind: "session_done", ...base };
  return null;
}

const SESSION_NOTICE_TTL_S = 7 * 86400;

/**
 * Sends one notice at most once per dedupe key, to every device of the user with notifications on.
 * - `sessionId` on screen on one of the user's devices (contract D): nothing is sent and the key is NOT taken.
 * - The key is taken first (SET NX, so two reports at once send one push) and given back when there were tokens but no
 *   provider accepted the notice, so a provider outage does not swallow it for the key's whole life.
 */
async function pushOnce(ctx: Ctx, key: string, ttlS: number, sessionId: string | null, m: Parameters<typeof sendPushDetailed>[1]): Promise<number> {
  return (await pushOnceDetailed(ctx, key, ttlS, sessionId, m)).sent;
}
/**
 * pushOnce with why nothing went out: `viewed` (that chat is on screen), `sent_before` (the key was taken) or `settled`
 * (`stillDue`, asked right before sending, said no: the key is released and nothing goes out).
 */
async function pushOnceDetailed(ctx: Ctx, key: string, ttlS: number, sessionId: string | null, m: Parameters<typeof sendPushDetailed>[1], stillDue?: () => Promise<boolean>): Promise<{ sent: number; skipped?: "viewed" | "sent_before" | "settled" | "muted" }> {
  if (sessionId && await sessionViewed(ctx, m.userId, sessionId)) return { sent: 0, skipped: "viewed" };
  // The person's notification settings (global, event type, workspace / project / chat): off = nothing, key not taken.
  const askKind = typeof m.data?.askKind === "string" ? m.data.askKind : null;
  if (!(await chatNoticeAllowed(ctx, m.userId, sessionId, m.kind, askKind))) return { sent: 0, skipped: "muted" };
  // At a device right now (a focused window on a chat): only that one is told, not every phone and tab (docs/NOTIFICATIONS.md).
  if (notifyEventOf(m.kind, askKind)) { const at = await attendedDevices(ctx, m.userId); if (at.length) m = { ...m, deviceIds: at }; }
  if ((await ctx.redis.set(key, "1", "EX", ttlS, "NX")) !== "OK") return { sent: 0, skipped: "sent_before" };
  if (stillDue && !(await stillDue().catch(() => true))) { await ctx.redis.del(key).catch(() => 0); return { sent: 0, skipped: "settled" }; }
  let out = { tokens: 0, accepted: 0 };
  let failed = false;
  try { out = await sendPushDetailed(ctx, m); } catch (err) { failed = true; ctx.log.warn({ err: String(err), kind: m.kind }, "push failed"); }
  if (failed || (out.tokens > 0 && out.accepted === 0)) await ctx.redis.del(key).catch(() => 0);
  return { sent: out.accepted };
}

/** Sends each notice once per (session, run, kind), to every device of the user with notifications on. */
export async function notifySessions(ctx: Ctx, userId: string, notices: SessionNotice[]) {
  if (ctx.env.PUSH_PROVIDER === "off") return 0;
  let sent = 0;
  for (const n of notices) {
    // A helper's ask makes the root chat report waiting_for_approval too (SWARM.md §14.1): its own push (helper_input,
    // which opens that helper) is the one notice for it, so "needs your input" is not sent on top.
    if (n.kind === "session_input" && await helperAskOpen(ctx, userId, n.sessionId)) {
      ctx.log.info({ userId, sessionId: n.sessionId }, "session_input push skipped: a helper's ask has its own");
      continue;
    }
    const key = redisKey("session-notice", userId, n.sessionId, n.runId ?? "-", n.kind);
    // Security audit 2026-11-11: a push shows on the lock screen, and a chat title can say a lot ("Divorce lawyer
    // questions"). The visible text is generic; the title travels in `data` for the app to show once it is open.
    const name = stripProtocolMarkers(n.title ?? "").trim();
    const body = n.kind === "session_input" ? "A chat needs your OK to continue" : n.failed ? "A chat stopped with an error" : "A chat is done";
    const pushed = await pushOnce(ctx, key, SESSION_NOTICE_TTL_S, n.sessionId, { userId, title: "Vixi AI", body, url: `/app?s=${encodeURIComponent(n.sessionId)}`, kind: n.kind, data: { sessionId: n.sessionId, runId: n.runId, ...(name ? { title: name } : {}) } });
    // A helper's ask reported just after this "needs your input" is covered by it (no second push for the same wait).
    if (pushed && n.kind === "session_input") await ctx.redis.set(needsYouKey(userId, n.sessionId), "1", "EX", NEEDS_YOU_WINDOW_S).catch(() => null);
    sent += pushed;
  }
  return sent;
}

// ---------- helper asks (SWARM.md §14.2) ----------
/** A helper's done marker and push dedupe are kept this long: far longer than any ask can wait. */
export const HELPER_ASK_TTL_S = 7 * 86400;
/**
 * An open ask counts this long after its last `swarm_ask` post (a re-post renews it): 3x the 600 s a helper's ask waits
 * (config_init APPROVAL_WAIT_S). So a lost `swarm_ask_done` silences the chat's own "needs your input" for at most this.
 */
export const HELPER_ASK_OPEN_MAX_S = 30 * 60;
/** A session report this much older than an ask may have left before the ask landed: it does not forget that ask. */
const ASK_REPORT_GRACE_S = 30;
/** One "needs you" push per chat in this window, whichever of session_input / helper_input came first. */
const NEEDS_YOU_WINDOW_S = 60;
const askKey = (userId: string, sessionId: string, requestId: string) => `${CHANNEL_PREFIX}:helper-ask:${userId}:${sessionId}:${requestId}`;
/** The chat's open helper asks: a sorted set of request ids scored by the time of their last post (ms). */
const openAsksKey = (userId: string, sessionId: string) => `${CHANNEL_PREFIX}:helper-asks-opened:${userId}:${sessionId}`;
const needsYouKey = (userId: string, sessionId: string) => `${CHANNEL_PREFIX}:needs-you-pushed:${userId}:${sessionId}`;

async function helperAskOpen(ctx: Ctx, userId: string, sessionId: string): Promise<boolean> {
  try { return (await ctx.redis.zcount(openAsksKey(userId, sessionId), ctx.clock.now() - HELPER_ASK_OPEN_MAX_S * 1000, "+inf")) > 0; } catch { return false; }
}

/** Drops the open asks of these chats posted before the grace (their root reported it is not waiting for them). */
async function forgetSettledAsks(ctx: Ctx, userId: string, sessionIds: string[]) {
  if (!sessionIds.length) return;
  const cutoff = ctx.clock.now() - ASK_REPORT_GRACE_S * 1000;
  const p = ctx.redis.pipeline();
  for (const id of sessionIds) p.zremrangebyscore(openAsksKey(userId, id), "-inf", cutoff);
  await p.exec().catch(() => null);
}

/**
 * Notes a helper's ask; false when that ask was already settled (`swarm_ask_done` came first: the two instance posts can
 * cross), so the caller neither publishes nor pushes a card that is already answered.
 */
export async function openHelperAsk(ctx: Ctx, userId: string, b: SwarmAskAccountEvent): Promise<boolean> {
  const key = openAsksKey(userId, b.sessionId);
  const now = ctx.clock.now();
  const r = await ctx.redis.multi()
    .exists(`${askKey(userId, b.sessionId, b.ask.request_id)}:done`)
    .zadd(key, now, b.ask.request_id)
    .zremrangebyscore(key, "-inf", now - HELPER_ASK_OPEN_MAX_S * 1000)
    .expire(key, HELPER_ASK_OPEN_MAX_S)
    .exec();
  if (r?.[0]?.[1] === 1) { await ctx.redis.zrem(key, b.ask.request_id); return false; }
  return true;
}
/** The ask is settled: off the open set, and marked done so a late `swarm_ask` copy never reopens it. */
export async function settleHelperAsk(ctx: Ctx, userId: string, b: SwarmAskDoneAccountEvent) {
  await ctx.redis.multi()
    .set(`${askKey(userId, b.sessionId, b.requestId)}:done`, b.outcome, "EX", HELPER_ASK_TTL_S)
    .zrem(openAsksKey(userId, b.sessionId), b.requestId)
    .exec();
}

/**
 * What a helper push says. Security audit 2026-11-11 (as for chat titles above): the lock screen shows generic words,
 * never the helper's task; its goal and what it wants travel in `data` for the app to show once it is open.
 */
export function helperPushCopy(kind: "approval" | "question"): { title: string; body: string } {
  return { title: "Vixi AI: a helper needs you", body: kind === "question" ? "A helper has a question for you." : "A helper needs your OK to continue." };
}
const clip = (v: unknown, n: number) => (typeof v === "string" && v.trim() ? stripProtocolMarkers(v).trim().slice(0, n) : undefined);

/** When a helper push was skipped because the chat was on screen, it is tried once more after this (the `viewing` claim
 * of a screen that went away without saying so has run out by then). Mutable for tests. */
export const helperPushRecheck = { ms: (VIEWING_TTL_S + 5) * 1000 };

/**
 * A helper's ask (instance event `swarm_ask`): pushed at most once per request (kind helper_input; opening it goes straight
 * to that helper), never while a screen shows that chat, and not when a "needs your input" for the same wait just went out.
 * Skipped because the chat was on screen: tried again when the instance re-posts the ask (no screen holds its card any
 * more), and once by itself after `helperPushRecheck.ms`; either way only while the ask is still open.
 */
export async function notifyHelperAsk(ctx: Ctx, userId: string, b: SwarmAskAccountEvent, o: { recheck?: boolean } = {}): Promise<{ sent: number; skipped?: "off" | "viewed" | "sent_before" | "covered" | "settled" | "muted" }> {
  if (ctx.env.PUSH_PROVIDER === "off") return { sent: 0, skipped: "off" };
  const a = b.ask;
  if (o.recheck && !(await helperAskStillOpen(ctx, userId, b.sessionId, a.request_id))) return { sent: 0, skipped: "settled" };
  if (await ctx.redis.exists(needsYouKey(userId, b.sessionId)).catch(() => 0)) return { sent: 0, skipped: "covered" };
  const url = `/app?s=${encodeURIComponent(b.sessionId)}&helper=${encodeURIComponent(a.swarm_run_id)}:${encodeURIComponent(a.member_id)}`;
  const goal = clip(a.goal, 120) ?? clip((a.path as Array<{ goal?: unknown }> | undefined)?.at?.(-1)?.goal, 120);
  // `what` is the card's headline ({id, target}: its English line), or plain text from older instances.
  const what = (a.what && typeof a.what === "object" && typeof (a.what as ApprovalWhat).id === "string" ? clip(approvalWhatText(a.what as ApprovalWhat), 120) : clip(a.what, 120))
    ?? clip(a.description, 120) ?? clip(a.command, 120);
  const out = await pushOnceDetailed(ctx, `${askKey(userId, b.sessionId, a.request_id)}:pushed`, HELPER_ASK_TTL_S, b.sessionId, {
    userId, ...helperPushCopy(a.kind), url, kind: "helper_input",
    data: { sessionId: b.sessionId, requestId: a.request_id, swarmRunId: a.swarm_run_id, memberId: a.member_id, askKind: a.kind, ...(goal ? { goal } : {}), ...(what ? { what } : {}) },
  }, () => helperAskStillOpen(ctx, userId, b.sessionId, a.request_id)); // the done can land while this was on its way
  if (out.sent) await ctx.redis.set(needsYouKey(userId, b.sessionId), "1", "EX", NEEDS_YOU_WINDOW_S).catch(() => null);
  if (out.skipped === "viewed" && !o.recheck) {
    const t = setTimeout(() => void notifyHelperAsk(ctx, userId, b, { recheck: true }).then(
      (r) => ctx.log.info({ userId, sessionId: b.sessionId, requestId: a.request_id, recheck: true, ...r }, "helper_input push"),
      (err) => ctx.log.warn({ err: String(err) }, "helper ask push failed"),
    ), helperPushRecheck.ms);
    t.unref?.();
  }
  return out;
}

/** Not settled (no done marker) and still on the chat's open list (not aged out, not forgotten by a session report). */
async function helperAskStillOpen(ctx: Ctx, userId: string, sessionId: string, requestId: string): Promise<boolean> {
  const r = await ctx.redis.multi()
    .exists(`${askKey(userId, sessionId, requestId)}:done`)
    .zscore(openAsksKey(userId, sessionId), requestId)
    .exec();
  const score = r?.[1]?.[1];
  return r?.[0]?.[1] !== 1 && score != null && Number(score) >= ctx.clock.now() - HELPER_ASK_OPEN_MAX_S * 1000;
}

/** Without a call id one approval nudge cannot be told from the next: at most one push per minute then. */
const NODE_APPROVAL_NOTICE_TTL_S = 60;

/**
 * A computer is waiting for the person's OK (`node_approval` nudge with pending > 0): pushed like "needs your input", so it
 * is not silent when no app is open. Same rules: not while the chat is on screen, once per approval (`callId`; without one,
 * once a minute per chat).
 */
export async function notifyNodeApproval(ctx: Ctx, userId: string, b: { pending: number; sessionId?: string | null; callId?: string | null }) {
  if (ctx.env.PUSH_PROVIDER === "off" || b.pending <= 0) return 0;
  const sessionId = b.sessionId ?? null;
  const key = redisKey("node-approval-notice", userId, sessionId ?? "-", b.callId ?? "-");
  return pushOnce(ctx, key, b.callId ? SESSION_NOTICE_TTL_S : NODE_APPROVAL_NOTICE_TTL_S, sessionId, {
    userId, title: "Vixi AI", body: "Vixi needs your OK to continue on your computer",
    url: sessionId ? `/app?s=${encodeURIComponent(sessionId)}` : "/app", kind: "node_approval",
    data: { ...(sessionId ? { sessionId } : {}), ...(b.callId ? { callId: b.callId } : {}), pending: b.pending },
  });
}

/**
 * The user's sessions, newest first, with `origin.online` (node: its devices row is live; cloud: always true) and the
 * chat's `devices` and `workspace`. `device`: a device id = chats that used that device (or started on it); `cloud` = chats
 * with none. `workspace`: a workspace id = chats in it; `none` = chats in no workspace (combinable with `device`).
 */
export async function listSessions(ctx: Ctx, userId: string, limit: number, device?: string, workspace?: string) {
  const filter = !device ? undefined
    // `cloud` = chats with no device left: never had one, or its only computer (also a node origin) was removed since.
    : device === "cloud" ? sql`cardinality(${chatSessions.deviceIds}) = 0 and (${chatSessions.originKind} = 'cloud' or ${chatSessions.originDeviceId} is null
        or not exists (select 1 from ${devices} where ${devices.id} = ${chatSessions.originDeviceId} and ${devices.userId} = ${chatSessions.userId} and ${devices.revokedAt} is null))`
    : sql`(${chatSessions.deviceIds} @> array[${device.toLowerCase()}]::text[] or ${chatSessions.originDeviceId} = ${device}::uuid)`;
  const wsFilter = workspace ? sessionWorkspaceFilter(workspace, chatSessions.userId, chatSessions.id) : undefined;
  const rows = await ctx.db.select().from(chatSessions).where(and(eq(chatSessions.userId, userId), notInternalSession, filter, wsFilter))
    .orderBy(desc(chatSessions.lastActive)).limit(limit);
  const facts = await deviceFacts(ctx, userId, rows);
  const wsOf = await workspacesForSessions(ctx, userId, rows.map((r) => r.id));
  const bg = await backgroundSessions(ctx, userId, rows.map((r) => r.id));
  return rows.map((r) => ({
    ...(bg.has(r.id) ? { background: true } : {}),
    id: r.id, title: r.title,
    origin: { ...originOf(r), online: r.originKind === "cloud" ? true : !!(r.originDeviceId && facts.get(r.originDeviceId)?.online) },
    runState: r.runState, runId: r.runId, lastSeq: r.lastSeq, lastActive: r.lastActive.getTime(),
    devices: devicesOf(r, facts),
    workspace: wsOf.get(r.id) ?? null,
  }));
}
