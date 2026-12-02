// AutomationEngine (TIME.md §5.2): validation + plan limits, next_run_at (tz/DST via schedule.ts), BullMQ queue
// `automations` with one delayed job per next occurrence (jobId `auto:<id>:<scheduledForMs>`, dedupe), runs rows
// (dedupe_key unique), missed-run policy (per automation `catch_up`), reschedule after every fire, cancel of live runs,
// minutely sweep for lost jobs / stuck runs.
import {
  AUTOMATION_LIMITS, AutomationInput, defaultCatchUp, describeTrigger, isTimeTrigger, LIVE_RUN_STATUSES, ONE_TIME_CATCH_UP_MS, Trigger, type AutomationAction, type AutomationDto, type AutomationRunDto,
  type AutomationRunStatus, type AutomationTestResult, type ChangeActor,
} from "@hermes/protocol";
import { Queue, Worker, type Job } from "bullmq";
import { and, desc, eq, gte, inArray, isNull, lt, lte, ne, sql } from "drizzle-orm";
import { Redis } from "ioredis";
import type { Ctx } from "../../context";
import { automationRuns, automations, changes, conditionState, userAgents } from "../../db/schema";
import { randomToken, sha256 } from "../../lib/crypto";
import { CHANNEL_PREFIX } from "../../lib/events";
import { forbidden, HttpError, invalid, notFound } from "../../lib/errors";
import { assertSafeTarget, UnsafeUrlError } from "../../lib/safe-fetch";
import { effectivePlan } from "../plan";
import { graceMs, InvalidTriggerError, nextFire, nextFires, periodMin, validateTrigger } from "./schedule";
import { userTime } from "./user-time";

export type AutomationRow = typeof automations.$inferSelect;
export type RunRow = typeof automationRuns.$inferSelect;
export interface AutoActor { actor: ChangeActor; sessionId?: string | null; memberId?: string | null }

// ───────────── run events + hooks (personal agents, docs/AGENTS.md) ─────────────

/** What a run's `automation.run` frame carries besides the automation's id, name and agent. */
export interface RunEvent { runId: string; status: AutomationRunStatus; sessionId?: string | null; summary?: string | null }
/**
 * Called after every status change of a run whose automation belongs to an agent or is a carrier (`system`): the
 * user-agents service settles the task the run was for and tells the clients the agent changed. Registered at runtime
 * (no import cycle).
 */
export type RunHook = (ctx: Ctx, a: AutomationRow, e: RunEvent) => Promise<unknown>;
let runHook: RunHook | null = null;
export function setRunHook(f: RunHook | null) { runHook = f; }
/** Every `automation.run` frame goes out here: the body gains `agentId`, and agent / carrier runs reach the run hook. */
export async function emitRun(ctx: Ctx, a: AutomationRow, e: RunEvent) {
  await ctx.events.event(a.userId, "automation.run", { id: a.id, name: a.name, agentId: a.agentId ?? null, ...e });
  if (runHook && (a.agentId || a.system)) await runHook(ctx, a, e).catch((err) => ctx.log.warn({ err: String(err), runId: e.runId }, "agent run hook failed"));
}

export const AUTOMATION_QUEUE = "automations";
const now = (ctx: Pick<Ctx, "clock">) => new Date(ctx.clock.now());

// ───────────── DTOs ─────────────

export function webhookUrl(ctx: Ctx, id: string, secret: string) {
  return `${ctx.env.HERMES_API_URL.replace(/\/$/, "")}/v1/hooks/a/${id}/${secret}`;
}
/** AutomationDto + `legacyJobId` (additive, lane D's cronjob shim resolves legacy ids from it). */
export function automationDto(a: AutomationRow, extra: { webhookUrl?: string | null } = {}): AutomationDto & { legacyJobId: string | null } {
  return {
    legacyJobId: a.legacyJobId,
    id: a.id, name: a.name, icon: a.icon, kind: a.kind, trigger: a.trigger, action: a.action, state: a.state, triggerText: safeDescribe(a.trigger),
    showOnCalendar: a.showOnCalendar, color: a.color, nextRunAt: a.nextRunAt?.toISOString() ?? null, lastRunAt: a.lastRunAt?.toISOString() ?? null,
    lastStatus: (a.lastStatus as AutomationRunStatus | null) ?? null, lastSummary: a.lastSummary, runCount: a.runCount, maxRuns: a.maxRuns,
    endsAt: a.endsAt?.toISOString() ?? null, cooldownMin: a.cooldownMin, dailyCap: a.dailyCap, catchUp: a.catchUp, createdBy: a.createdBy, sourceSessionId: a.sourceSessionId,
    memberId: a.memberId, agentId: a.agentId, ...(extra.webhookUrl !== undefined ? { webhookUrl: extra.webhookUrl } : {}), error: a.error, createdAt: a.createdAt.toISOString(), updatedAt: a.updatedAt.toISOString(),
  };
}
function safeDescribe(t: Trigger): string { try { return describeTrigger(t); } catch { return t.type; } }
export function runDto(r: RunRow): AutomationRunDto {
  return {
    id: r.id, automationId: r.automationId, scheduledFor: r.scheduledFor?.toISOString() ?? null, firedAt: r.firedAt?.toISOString() ?? null, finishedAt: r.finishedAt?.toISOString() ?? null,
    status: r.status, reason: r.reason, sessionId: r.sessionId, swarmRunId: r.swarmRunId, summary: r.summary, error: r.error, costCents: r.costCents,
  };
}

// ───────────── queue ─────────────

interface Runtime { prefix: string; queue: Queue | null; conn: Redis | null; ownsConn: boolean; inline: boolean; keys: string }
const runtimes = new WeakMap<object, Runtime>();
/** Tests: private prefix; `inline` = no Redis queue, jobs are only recorded (tests drive fire()/executeRun by hand). */
export function configureAutomations(ctx: Ctx, o: { prefix?: string; inline?: boolean }) {
  runtimes.set(ctx, { prefix: o.prefix ?? `${CHANNEL_PREFIX}-bull`, queue: null, conn: null, ownsConn: false, inline: !!o.inline, keys: o.prefix ?? CHANNEL_PREFIX });
}
/**
 * Prefix for the automation lane's own Redis keys (held pushes, reminder sweep marks). The shared one in production; a
 * test's private queue prefix keeps its keys apart from other test apps on the same Redis (and from interrupted runs).
 */
export function automationKeys(ctx: Ctx): string { return runtime(ctx).keys; }
function runtime(ctx: Ctx): Runtime {
  let r = runtimes.get(ctx);
  if (!r) { r = { prefix: `${CHANNEL_PREFIX}-bull`, queue: null, conn: null, ownsConn: false, inline: false, keys: CHANNEL_PREFIX }; runtimes.set(ctx, r); }
  return r;
}
function queueOf(ctx: Ctx): Queue | null {
  const r = runtime(ctx);
  if (r.inline) return null;
  if (!r.queue) {
    if (ctx.bullRedis) {
      r.conn = ctx.bullRedis();
      r.ownsConn = false;
    } else {
      r.conn = new Redis(ctx.env.REDIS_URL, { maxRetriesPerRequest: null });
      r.conn.on("error", (err) => ctx.log.warn({ err: String(err) }, "automation queue redis error"));
      r.ownsConn = true;
    }
    r.queue = new Queue(AUTOMATION_QUEUE, { connection: r.conn, prefix: r.prefix });
  }
  return r.queue;
}
/** Jobs recorded in inline mode (tests). */
export const inlineJobs: Array<{ name: string; data: Record<string, unknown>; delay: number; jobId?: string }> = [];

export const fireJobId = (id: string, at: number) => `auto:${id}:${at}`;
async function addJob(ctx: Ctx, name: "fire" | "run" | "poll" | "release", data: Record<string, unknown>, opts: { delay?: number; jobId?: string; attempts?: number } = {}) {
  const q = queueOf(ctx);
  if (!q) { inlineJobs.push({ name, data, delay: opts.delay ?? 0, jobId: opts.jobId }); return; }
  try {
    await q.add(name, data, { delay: Math.max(0, opts.delay ?? 0), ...(opts.jobId ? { jobId: opts.jobId } : {}), attempts: opts.attempts ?? 1, removeOnComplete: true, removeOnFail: 200 });
  } catch (err) { ctx.log.warn({ err: String(err), name }, "automation enqueue failed"); }
}
/** Quiet hours: one delayed `release` job per user and window end (run.ts delivers the held pushes). */
export async function enqueueRelease(ctx: Ctx, userId: string, at: number) { await addJob(ctx, "release", { userId }, { delay: at - ctx.clock.now(), jobId: `quiet:${userId}:${at}` }); }
export async function enqueueRun(ctx: Ctx, runId: string, delayMs = 0) { await addJob(ctx, "run", { runId }, { delay: delayMs, jobId: `run:${runId}:${ctx.clock.now() + delayMs}` }); }

export interface EngineHandlers {
  executeRun: (ctx: Ctx, runId: string) => Promise<unknown>; poll?: (ctx: Ctx, automationId: string) => Promise<unknown>; release?: (ctx: Ctx, userId: string) => Promise<unknown>;
  /** Stops a cancelled run's work on the instance (its agent turn and any team run); run.ts registers it. */
  stopWork?: (ctx: Ctx, a: AutomationRow, r: RunRow) => Promise<unknown>;
  /** A run stuck while waking (its worker died): retried like any start that could not reach the instance. */
  retryStart?: (ctx: Ctx, runId: string, why: string) => Promise<unknown>;
}
let handlers: EngineHandlers | null = null;
/** run.ts / pollers.ts register themselves (import-cycle free). */
export function setEngineHandlers(h: Partial<EngineHandlers>) { handlers = { ...handlers, ...h } as EngineHandlers; }

export function startAutomationWorker(ctx: Ctx, o: { concurrency?: number } = {}) {
  const conn = new Redis(ctx.env.REDIS_URL, { maxRetriesPerRequest: null });
  conn.on("error", (err) => ctx.log.warn({ err: String(err) }, "automation worker redis error"));
  const worker = new Worker(AUTOMATION_QUEUE, async (job: Job<{ automationId?: string; scheduledFor?: number; runId?: string; userId?: string }>) => {
    if (job.name === "fire" && job.data.automationId && job.data.scheduledFor) return fireScheduled(ctx, job.data.automationId, job.data.scheduledFor);
    if (job.name === "run" && job.data.runId) return handlers?.executeRun(ctx, job.data.runId);
    if (job.name === "poll" && job.data.automationId) return handlers?.poll?.(ctx, job.data.automationId);
    if (job.name === "release" && job.data.userId) return handlers?.release?.(ctx, job.data.userId);
    return null;
  }, { connection: conn, prefix: runtime(ctx).prefix, concurrency: o.concurrency ?? 8, lockDuration: 120_000 });
  worker.on("failed", (job, err) => ctx.log.warn({ job: job?.name, err: String(err) }, "automation job failed"));
  worker.on("error", (err) => ctx.log.warn({ err: String(err) }, "automation worker error"));
  return { worker, async close() { await worker.close(); conn.disconnect(); const r = runtimes.get(ctx); if (r?.queue) { await r.queue.close().catch(() => undefined); if (r.ownsConn) r.conn?.disconnect(); r.queue = null; r.conn = null; r.ownsConn = false; } } };
}

// ───────────── plan limits ─────────────

export async function limitsFor(ctx: Ctx, userId: string) {
  const plan = await effectivePlan(ctx.db, userId, ctx.clock.now());
  return plan === "free" ? AUTOMATION_LIMITS.free : AUTOMATION_LIMITS.paid;
}

const limitErr = (m: string, d: Record<string, unknown>) => new HttpError(403, "upgrade_required", m, d);

/** Create/update-time guard: monitored URLs must be public (re-checked, with DNS, on every fetch too). */
async function assertMonitorUrl(t: Trigger) {
  const url = t.type === "web_change" ? t.url : t.type === "smart" && t.source.kind === "url" ? t.source.url : null;
  if (url == null) return;
  try { await assertSafeTarget(url, { what: "Monitor URL", allowHttp: true }); } catch (e) { if (e instanceof UnsafeUrlError) throw invalid(e.message); throw e; }
}

async function checkLimits(ctx: Ctx, userId: string, a: { kind: string; trigger: Trigger; active: boolean; createdAt: number; tz: string }, excludeId?: string) {
  const L = await limitsFor(ctx, userId);
  if (a.active) {
    const [{ n }] = await ctx.db.select({ n: sql<number>`count(*)::int` }).from(automations)
      .where(and(eq(automations.userId, userId), eq(automations.state, "active"), isNull(automations.deletedAt), isNull(automations.system), ...(excludeId ? [ne(automations.id, excludeId)] : []))) as [{ n: number }];
    if (n >= L.active) throw limitErr(`Your plan allows ${L.active} active automations. Pause one or upgrade.`, { limit: L.active });
  }
  const t = a.trigger;
  if (t.type === "web_change" || t.type === "smart") {
    if (t.everyMin < L.checkMin) throw limitErr(`Your plan checks at most every ${L.checkMin} minutes.`, { minIntervalMin: L.checkMin });
  } else if (isTimeTrigger(t.type)) {
    const p = periodMin(t, { tz: a.tz, createdAt: a.createdAt });
    if (p !== null && p < L.minIntervalMin) throw limitErr(`Your plan runs automations at most every ${L.minIntervalMin} minutes.`, { minIntervalMin: L.minIntervalMin });
  }
}

/** Agent runs this calendar month (plan monthlyAgentRuns). */
export async function monthlyAgentRuns(ctx: Ctx, userId: string): Promise<number> {
  const d = now(ctx); const start = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1));
  const [{ n }] = await ctx.db.select({ n: sql<number>`count(*)::int` }).from(automationRuns).innerJoin(automations, eq(automations.id, automationRuns.automationId))
    .where(and(eq(automationRuns.userId, userId), gte(automationRuns.createdAt, start), ne(automations.kind, "reminder"), inArray(automationRuns.status, ["running", "ok", "silent", "needs_input", "failed", "waking"]))) as [{ n: number }];
  return n;
}

// ───────────── CRUD ─────────────

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** A malformed id is simply not found (postgres would fail the uuid cast with a 500). */
export const isUuid = (id: string) => UUID.test(id);

/** 400 with a plain message for a trigger that cannot be scheduled (bad cron / repeat rule), before any plan check. */
function checkTrigger(t: Trigger) {
  try { validateTrigger(t); } catch (e) { if (e instanceof InvalidTriggerError) throw invalid(e.message); throw e; }
}

export async function getAutomation(ctx: Ctx, userId: string, id: string): Promise<AutomationRow> {
  if (!isUuid(id)) throw notFound("No such automation");
  const [a] = await ctx.db.select().from(automations).where(and(eq(automations.id, id), eq(automations.userId, userId), isNull(automations.deletedAt)));
  if (!a) throw notFound("No such automation");
  return a;
}
/** For the routes a person or the agent edits an automation through: a carrier (`system`) is not one of theirs. */
export async function getVisibleAutomation(ctx: Ctx, userId: string, id: string): Promise<AutomationRow> {
  const a = await getAutomation(ctx, userId, id);
  if (a.system) throw notFound("No such automation");
  return a;
}
/** The automations a person sees: carriers (`system`) are left out; `agentId` narrows to one agent's routines. */
export async function listAutomations(ctx: Ctx, userId: string, q: { state?: string; agentId?: string } = {}): Promise<AutomationDto[]> {
  if (q.agentId && !isUuid(q.agentId)) return [];
  const rows = await ctx.db.select().from(automations).where(and(eq(automations.userId, userId), isNull(automations.deletedAt), isNull(automations.system),
    ...(q.state ? [eq(automations.state, q.state as AutomationRow["state"])] : []), ...(q.agentId ? [eq(automations.agentId, q.agentId)] : [])))
    .orderBy(desc(automations.createdAt)).limit(500);
  return rows.map((r) => automationDto(r));
}

/** The agent a routine is attached to (must be the user's and not deleted). */
async function routineAgent(ctx: Ctx, userId: string, agentId: string | null | undefined) {
  if (!agentId) return null;
  const [g] = isUuid(agentId) ? await ctx.db.select({ id: userAgents.id, state: userAgents.state }).from(userAgents).where(and(eq(userAgents.id, agentId), eq(userAgents.userId, userId), isNull(userAgents.deletedAt))) : [];
  if (!g) throw notFound("No such agent");
  return g;
}

async function logChange(ctx: Ctx, userId: string, a: AutoActor, op: string, id: string, before: AutomationDto | null, after: AutomationDto | null, summary: string) {
  const [c] = await ctx.db.insert(changes).values({ userId, entity: "automation", entityId: id, op, actor: a.actor, sessionId: a.sessionId ?? null, summary: summary.slice(0, 300),
    before: before as unknown as Record<string, unknown> | null, after: after as unknown as Record<string, unknown> | null }).returning({ id: changes.id });
  return c!.id;
}
export async function publishChanged(ctx: Ctx, userId: string, id: string, deleted = false) {
  await ctx.events.event(userId, "automation.changed", { id, ...(deleted ? { deleted: true } : {}) });
  invalidateUser(userId);
  mirrorHook?.(ctx, userId);
}

/** Lane A2's "Vixi AI" Google calendar mirror (calendar/mirror.ts scheduleAiMirror, debounced); wired in wireAutomations. */
let mirrorHook: ((ctx: Ctx, userId: string) => void) | null = null;
export function setMirrorHook(f: typeof mirrorHook) { mirrorHook = f; }

/** Router index invalidation hook (router.ts sets it). */
let invalidateUser: (userId: string) => void = () => {};
export function setInvalidator(f: (userId: string) => void) { invalidateUser = f; }

export interface CreateOpts extends AutoActor { legacyJobId?: string | null; sourceSessionId?: string | null; state?: AutomationRow["state"] }

export async function createAutomation(ctx: Ctx, userId: string, raw: unknown, a: CreateOpts): Promise<{ dto: AutomationDto; row: AutomationRow }> {
  const p = AutomationInput.safeParse(raw);
  if (!p.success) throw invalid(p.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
  const b = p.data;
  checkTrigger(b.trigger);
  const { tz } = await userTime(ctx, userId);
  const owner = await routineAgent(ctx, userId, b.agentId);
  // A paused agent's new routine waits with it (resume starts it).
  const held = owner?.state === "paused" && !b.paused && !a.state;
  const state = a.state ?? (b.paused || held ? "paused" : "active");
  await assertMonitorUrl(b.trigger);
  await checkLimits(ctx, userId, { kind: b.kind, trigger: b.trigger, active: state === "active", createdAt: ctx.clock.now(), tz });
  const secret = b.trigger.type === "webhook" ? randomToken(24) : null;
  const [row] = await ctx.db.insert(automations).values({
    userId, name: b.name, icon: b.icon ?? null, kind: b.kind, trigger: b.trigger, action: b.action, state, tz: b.trigger.tz ?? tz,
    showOnCalendar: b.showOnCalendar ?? isTimeTrigger(b.trigger.type), color: b.color ?? null, maxRuns: b.maxRuns ?? null, endsAt: b.endsAt ? new Date(b.endsAt) : null,
    cooldownMin: b.cooldownMin ?? 0, dailyCap: b.dailyCap ?? null, catchUp: b.catchUp ?? defaultCatchUp(b.trigger.type), createdBy: a.actor === "user" ? "user" : "agent",
    sourceSessionId: a.sourceSessionId ?? a.sessionId ?? null, memberId: a.memberId ?? null, legacyJobId: a.legacyJobId ?? null, secretHash: secret ? sha256(secret) : null,
    agentId: owner?.id ?? null, heldByAgent: held,
    createdAt: now(ctx), updatedAt: now(ctx), // `every` is anchored on createdAt: same clock as the scheduler
  }).returning();
  const scheduled = await schedule(ctx, row!);
  const dto = automationDto(scheduled, secret ? { webhookUrl: webhookUrl(ctx, row!.id, secret) } : {});
  const changeId = await logChange(ctx, userId, a, "create", row!.id, null, dto, `Created automation “${b.name}”`);
  await publishChanged(ctx, userId, row!.id);
  return { dto: { ...dto, changeId }, row: scheduled };
}

export async function updateAutomation(ctx: Ctx, userId: string, id: string, patch: Record<string, unknown>, a: AutoActor): Promise<AutomationDto> {
  const before = await getVisibleAutomation(ctx, userId, id);
  const merged = {
    name: before.name, icon: before.icon, kind: before.kind, trigger: before.trigger, action: before.action, showOnCalendar: before.showOnCalendar, color: before.color,
    maxRuns: before.maxRuns, endsAt: before.endsAt?.toISOString() ?? null, cooldownMin: before.cooldownMin, dailyCap: before.dailyCap ?? undefined, agentId: before.agentId,
    ...patch, ...(patch.action ? { action: { ...before.action, ...(patch.action as Partial<AutomationAction>) } } : {}),
  };
  const p = AutomationInput.safeParse(merged);
  if (!p.success) throw invalid(p.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
  const b = p.data;
  checkTrigger(b.trigger);
  const { tz } = await userTime(ctx, userId);
  const owner = (b.agentId ?? null) !== before.agentId ? await routineAgent(ctx, userId, b.agentId) : null;
  if (patch.trigger) await assertMonitorUrl(b.trigger);
  const triggerChanged = JSON.stringify(b.trigger) !== JSON.stringify(before.trigger);
  // Changing the trigger of a finished / failed automation turns it active again: that counts against the plan's active limit.
  const reactivates = triggerChanged && (before.state === "done" || before.state === "error");
  if (patch.trigger || reactivates) await checkLimits(ctx, userId, { kind: b.kind, trigger: b.trigger, active: reactivates, createdAt: ctx.clock.now(), tz }, id);
  let secretHash = before.secretHash, secret: string | null = null;
  if (b.trigger.type === "webhook" && !secretHash) { secret = randomToken(24); secretHash = sha256(secret); }
  // An explicit choice wins; otherwise a policy still on its default follows the new trigger's default (cron → at skips).
  const catchUp = typeof patch.catchUp === "boolean" ? patch.catchUp
    : before.catchUp === defaultCatchUp(before.trigger.type) ? defaultCatchUp(b.trigger.type) : before.catchUp;
  const [row] = await ctx.db.update(automations).set({
    name: b.name, icon: b.icon ?? null, trigger: b.trigger, action: b.action, showOnCalendar: b.showOnCalendar ?? before.showOnCalendar, color: b.color ?? null,
    maxRuns: b.maxRuns ?? null, endsAt: b.endsAt ? new Date(b.endsAt) : null, cooldownMin: b.cooldownMin ?? 0, dailyCap: b.dailyCap ?? null, catchUp, secretHash,
    tz: b.trigger.tz ?? before.tz ?? tz, updatedAt: now(ctx), ...(triggerChanged ? { error: null, ...(reactivates ? { state: "active" as const } : {}) } : {}),
    // Moved to another agent (or detached): it follows the new owner; a hold by the old one no longer applies.
    ...((b.agentId ?? null) !== before.agentId ? { agentId: owner?.id ?? null, heldByAgent: false } : {}),
  }).where(eq(automations.id, id)).returning();
  if (triggerChanged) await ctx.db.delete(conditionState).where(eq(conditionState.automationId, id));
  const scheduled = await schedule(ctx, row!);
  const dto = automationDto(scheduled, secret ? { webhookUrl: webhookUrl(ctx, id, secret) } : {});
  const changeId = await logChange(ctx, userId, a, "update", id, automationDto(before), dto, `Edited automation “${b.name}”`);
  await publishChanged(ctx, userId, id);
  return { ...dto, changeId };
}

/** Issues a new webhook address (the old one stops working at once). The URL is returned once, like on create. */
export async function rotateWebhook(ctx: Ctx, userId: string, id: string): Promise<AutomationDto> {
  const before = await getVisibleAutomation(ctx, userId, id);
  if (before.trigger.type !== "webhook") throw invalid("Only a webhook automation has a webhook address.");
  const secret = randomToken(24);
  const [row] = await ctx.db.update(automations).set({ secretHash: sha256(secret), updatedAt: now(ctx) }).where(eq(automations.id, id)).returning();
  await publishChanged(ctx, userId, id);
  return automationDto(row!, { webhookUrl: webhookUrl(ctx, id, secret) });
}

export async function setPaused(ctx: Ctx, userId: string, id: string, paused: boolean, a: AutoActor, reason?: string): Promise<AutomationDto> {
  const before = await getVisibleAutomation(ctx, userId, id);
  if (!paused) {
    const { tz } = await userTime(ctx, userId);
    await checkLimits(ctx, userId, { kind: before.kind, trigger: before.trigger, active: true, createdAt: before.createdAt.getTime(), tz }, id);
  }
  const [row] = await ctx.db.update(automations).set({ state: paused ? "paused" : "active", error: paused ? (reason ?? null) : null, heldByAgent: false, updatedAt: now(ctx) }).where(eq(automations.id, id)).returning();
  if (!paused) await ctx.db.update(conditionState).set({ failures: 0, nextCheckAt: now(ctx) }).where(eq(conditionState.automationId, id));
  let scheduled = row!;
  // A one-time automation whose time passed while it was paused: run it once now (within its catch-up window) or leave a
  // visible "missed" run, never a silent Done (fireScheduled applies the automation's missed-run policy).
  if (!paused && row!.trigger.type === "at" && row!.runCount === 0 && Date.parse(row!.trigger.at) <= ctx.clock.now()) {
    const at = Date.parse(row!.trigger.at);
    const [slot] = await ctx.db.update(automations).set({ nextRunAt: new Date(at) }).where(eq(automations.id, id)).returning();
    await fireScheduled(ctx, id, at);
    scheduled = (await ctx.db.select().from(automations).where(eq(automations.id, id)))[0] ?? slot!;
  } else scheduled = await schedule(ctx, row!);
  const dto = automationDto(scheduled);
  const changeId = await logChange(ctx, userId, a, paused ? "pause" : "resume", id, automationDto(before), dto, `${paused ? "Paused" : "Resumed"} “${before.name}”`);
  await publishChanged(ctx, userId, id);
  return { ...dto, changeId };
}

export async function deleteAutomation(ctx: Ctx, userId: string, id: string, a: AutoActor): Promise<string> {
  const before = await getVisibleAutomation(ctx, userId, id);
  await ctx.db.update(automations).set({ deletedAt: now(ctx), state: "paused", nextRunAt: null, updatedAt: now(ctx) }).where(eq(automations.id, id));
  await removeScheduled(ctx, before);
  await cancelRuns(ctx, before, null); // deleting an automation stops its live run (upstream: delete cancels the run)
  const changeId = await logChange(ctx, userId, a, "delete", id, automationDto(before), null, `Deleted automation “${before.name}”`);
  await publishChanged(ctx, userId, id, true);
  return changeId;
}

/** Undo for automation changes (registered with lane A's changes service). */
export async function undoAutomationChange(ctx: Ctx, userId: string, c: { op: string; entityId: string; before: Record<string, unknown> | null }) {
  const a: AutoActor = { actor: "user" };
  if (c.op === "create") { await deleteAutomation(ctx, userId, c.entityId, a).catch(() => undefined); return; }
  const b = c.before as unknown as AutomationDto | null;
  if (!b) return;
  if (c.op === "delete") {
    await ctx.db.update(automations).set({ deletedAt: null, state: b.state, updatedAt: now(ctx) }).where(and(eq(automations.id, c.entityId), eq(automations.userId, userId)));
  } else {
    await ctx.db.update(automations).set({ name: b.name, icon: b.icon, trigger: b.trigger, action: b.action, state: b.state, showOnCalendar: b.showOnCalendar, color: b.color,
      maxRuns: b.maxRuns, endsAt: b.endsAt ? new Date(b.endsAt) : null, cooldownMin: b.cooldownMin, dailyCap: b.dailyCap,
      ...(typeof b.catchUp === "boolean" ? { catchUp: b.catchUp } : {}), updatedAt: now(ctx) })
      .where(and(eq(automations.id, c.entityId), eq(automations.userId, userId)));
  }
  const [row] = await ctx.db.select().from(automations).where(eq(automations.id, c.entityId));
  if (row) await schedule(ctx, row);
  await publishChanged(ctx, userId, c.entityId);
}

// ───────────── scheduling ─────────────

/** calendar_relative next fire (calendar.ts registers the lookup to keep lane A's import out of the engine core). */
export type CalendarNext = (ctx: Ctx, a: AutomationRow, afterMs: number) => Promise<{ at: number; reason: Record<string, unknown> } | null>;
let calendarNext: CalendarNext | null = null;
export function setCalendarNext(f: CalendarNext | null) { calendarNext = f; }

function finished(a: AutomationRow, at: number | null): boolean {
  if (a.maxRuns !== null && a.runCount >= a.maxRuns) return true;
  if (a.endsAt && (at === null ? false : at > a.endsAt.getTime())) return true;
  return false;
}

async function removeScheduled(ctx: Ctx, a: AutomationRow) {
  const q = queueOf(ctx);
  if (q && a.nextRunAt) await q.remove(fireJobId(a.id, a.nextRunAt.getTime())).catch(() => undefined);
}

async function hasInFlightRun(ctx: Ctx, automationId: string): Promise<boolean> {
  const [r] = await ctx.db.select({ id: automationRuns.id }).from(automationRuns)
    .where(and(eq(automationRuns.automationId, automationId), inArray(automationRuns.status, ["queued", "waking", "running"]))).limit(1);
  return !!r;
}

/** A run ended: an active one-shot (or one at its maxRuns) that was held open for it is finished now. */
export async function settleAutomation(ctx: Ctx, automationId: string): Promise<void> {
  const [a] = await ctx.db.select().from(automations).where(eq(automations.id, automationId));
  if (a && a.state === "active" && !a.deletedAt && a.nextRunAt === null && isTimeTrigger(a.trigger.type)) await schedule(ctx, a);
}

/**
 * Recomputes next_run_at and (re)enqueues its delayed job. Event triggers polled by control (web_change/smart/email)
 * get a condition_state row with next_check_at instead. Returns the stored row.
 */
export async function schedule(ctx: Ctx, a: AutomationRow, afterMs?: number): Promise<AutomationRow> {
  const after = afterMs ?? ctx.clock.now();
  const tz = a.tz ?? "UTC";
  let next: number | null = null;
  let state = a.state;
  if (a.state === "active" && !a.deletedAt) {
    if (isTimeTrigger(a.trigger.type)) next = nextFire(a.trigger, after, { tz, createdAt: a.createdAt.getTime() });
    else if (a.trigger.type === "calendar_relative" && calendarNext) next = (await calendarNext(ctx, a, after).catch(() => null))?.at ?? null;
    // A one-shot whose time has passed is over whether it ran or its run was skipped as missed.
    // ...but it stays active while its run is still starting or running (queued under capacity pressure, waking): the run's
    // finish settles it (settleAutomation), so the list never says Done before the work happened.
    if (finished(a, next) || (a.trigger.type === "at" && next === null)) { next = null; if (!(await hasInFlightRun(ctx, a.id))) state = "done"; }
    if (a.trigger.type === "web_change" || a.trigger.type === "smart" || a.trigger.type === "email") {
      await ctx.db.insert(conditionState).values({ automationId: a.id, key: "", nextCheckAt: new Date(after) })
        .onConflictDoNothing();
    }
  }
  if (a.nextRunAt && a.nextRunAt.getTime() !== next) await removeScheduled(ctx, a);
  const [row] = await ctx.db.update(automations).set({ nextRunAt: next === null ? null : new Date(next), state }).where(eq(automations.id, a.id)).returning();
  // A fire / run that moved next_run_at (or ended the automation) changes the AI layer: refresh the mirror.
  if ((a.nextRunAt?.getTime() ?? null) !== next || state !== a.state) mirrorHook?.(ctx, a.userId);
  if (next !== null) await addJob(ctx, "fire", { automationId: a.id, scheduledFor: next }, { delay: next - ctx.clock.now(), jobId: fireJobId(a.id, next) });
  return row!;
}

// ───────────── runs ─────────────

/** `manual`: a "Run now" outside the trigger; it does not count toward runCount / maxRuns (upstream: never consumes a one-shot). */
export async function createRun(ctx: Ctx, a: AutomationRow, o: { scheduledFor?: number | null; reason?: Record<string, unknown> | null; dedupeKey: string; status?: RunRow["status"]; manual?: boolean }): Promise<RunRow | null> {
  const [r] = await ctx.db.insert(automationRuns).values({
    automationId: a.id, userId: a.userId, scheduledFor: o.scheduledFor ? new Date(o.scheduledFor) : null, reason: o.reason ?? null, dedupeKey: o.dedupeKey.slice(0, 500),
    status: o.status ?? "queued", ...(o.status && o.status !== "queued" ? { finishedAt: now(ctx) } : {}),
  }).onConflictDoNothing().returning();
  if (!r) return null;
  if (r.status === "queued") {
    await ctx.db.update(automations).set({ ...(o.manual ? {} : { runCount: sql`${automations.runCount} + 1` }), lastRunAt: now(ctx), lastStatus: "queued" }).where(eq(automations.id, a.id));
  } else {
    await ctx.db.update(automations).set({ lastStatus: r.status }).where(eq(automations.id, a.id));
    await emitRun(ctx, a, { runId: r.id, status: r.status });
  }
  return r;
}

/**
 * Latest moment a run of `a` for the slot `scheduledFor` may still start (docs/TIME.md addendum F).
 * Skip (`catchUp` false): the grace window. Catch up: recurring schedules any time (older slots collapse into one run);
 * a one-time run up to 12 h late; a meeting-relative run before the meeting ("10 min before") until the meeting starts
 * (its end with `anchor: "end"`), one after it up to 12 h late. A "before the meeting" run never starts once the
 * meeting has started, whatever the policy.
 */
export function catchUpUntil(a: Pick<AutomationRow, "trigger" | "catchUp" | "tz" | "createdAt">, scheduledFor: number, reason?: Record<string, unknown> | null): number {
  const t = a.trigger;
  const soft = scheduledFor + graceMs(t, { tz: a.tz ?? "UTC", createdAt: a.createdAt.getTime() });
  if (t.type === "calendar_relative" && t.offsetMin < 0) {
    const anchor = Date.parse(String(reason?.[t.anchor === "end" ? "end" : "start"] ?? ""));
    if (Number.isFinite(anchor)) return a.catchUp ? anchor : Math.min(soft, anchor);
  }
  if (!a.catchUp) return soft;
  if (t.type === "at" || t.type === "calendar_relative") return Math.max(soft, scheduledFor + ONE_TIME_CATCH_UP_MS);
  return Infinity;
}

/** BullMQ `fire` job: one occurrence of a time / calendar_relative trigger. Stale jobs (rescheduled since) are ignored. */
export async function fireScheduled(ctx: Ctx, automationId: string, scheduledFor: number): Promise<RunRow | null> {
  const [a] = await ctx.db.select().from(automations).where(eq(automations.id, automationId));
  if (!a || a.deletedAt || a.state !== "active") return null;
  if (!a.nextRunAt || a.nextRunAt.getTime() !== scheduledFor) return null;
  const nowMs = ctx.clock.now();
  if (scheduledFor > nowMs + 5_000) { await addJob(ctx, "fire", { automationId, scheduledFor }, { delay: scheduledFor - nowMs, jobId: fireJobId(automationId, scheduledFor) + "r" }); return null; }
  const late = nowMs - scheduledFor;
  const grace = graceMs(a.trigger, { tz: a.tz ?? "UTC", createdAt: a.createdAt.getTime() });
  let reason: Record<string, unknown> = { source: "schedule", scheduledFor: new Date(scheduledFor).toISOString() };
  if (a.trigger.type === "calendar_relative" && calendarNext) {
    const n = await calendarNext(ctx, a, scheduledFor - 1).catch(() => null);
    if (n && n.at === scheduledFor) reason = { ...reason, ...n.reason };
  }
  // Missed-run policy (addendum F): past the grace window a catch-up automation runs once now (older slots collapse into
  // this run, schedule() below plans from now) until catchUpUntil; past that, or past grace when it skips, it is missed.
  const missed = nowMs > catchUpUntil(a, scheduledFor, reason);
  if (late > grace && !missed) reason = { ...reason, caughtUp: true, lateMin: Math.round(late / 60_000) };
  const run = await createRun(ctx, a, { scheduledFor, reason, dedupeKey: `${a.id}:${new Date(scheduledFor).toISOString()}`, ...(missed ? { status: "missed" as const } : {}) });
  // An earlier slot whose run is still waiting to retry its start (the instance was unreachable) is replaced by this one:
  // one run when Vixi is back, not one per slot. A run continuing a failed turn has work in its chat and is left alone.
  if (run?.status === "queued") {
    const old = await ctx.db.update(automationRuns).set({ status: "missed", finishedAt: now(ctx), nextAttemptAt: null, error: "Vixi's computer could not be reached in time; the next run replaced this one." })
      .where(and(eq(automationRuns.automationId, a.id), eq(automationRuns.status, "queued"), sql`${automationRuns.attempts} > 0`, eq(automationRuns.turnAttempts, 0), ne(automationRuns.id, run.id))).returning({ id: automationRuns.id });
    for (const o of old) await emitRun(ctx, a, { runId: o.id, status: "missed" });
  }
  const [fresh] = await ctx.db.select().from(automations).where(eq(automations.id, automationId));
  if (fresh) await schedule(ctx, fresh, Math.max(scheduledFor, nowMs)); // a long outage leaves one missed run, not a burst
  if (run?.status === "queued") await kickRun(ctx, run.id);
  return run;
}

/** Runs a queued run now (worker job, or inline in inline mode via the registered handler). */
export async function kickRun(ctx: Ctx, runId: string) {
  if (runtime(ctx).inline) { inlineJobs.push({ name: "run", data: { runId }, delay: 0 }); return; }
  await enqueueRun(ctx, runId);
}

export async function listRuns(ctx: Ctx, userId: string, automationId: string, limit = 50): Promise<AutomationRunDto[]> {
  await getAutomation(ctx, userId, automationId);
  const rows = await ctx.db.select().from(automationRuns).where(and(eq(automationRuns.automationId, automationId), eq(automationRuns.userId, userId))).orderBy(desc(automationRuns.createdAt)).limit(Math.min(limit, 200));
  return rows.map(runDto);
}

/** Run now (manual): a run outside the schedule. */
export async function runNow(ctx: Ctx, userId: string, id: string, a: AutoActor): Promise<AutomationRunDto> {
  const row = await getVisibleAutomation(ctx, userId, id);
  if (row.state === "error") throw forbidden("Fix this automation before running it");
  const r = await createRun(ctx, row, { reason: { source: "manual", actor: a.actor }, dedupeKey: `${id}:manual:${ctx.clock.now()}:${randomToken(4)}`, manual: true });
  await kickRun(ctx, r!.id);
  return runDto(r!);
}

// ───────────── cancel ─────────────

const LIVE = LIVE_RUN_STATUSES as unknown as RunRow["status"][];

/**
 * Marks the automation's live runs (all, or `runIds`) cancelled and stops their work on the instance. Only live runs
 * change (terminal ones stay as they are), so it is idempotent; a watcher report that lands later is ignored
 * (finishRun keeps terminal statuses). A queued / waking run is stopped by executeRun's status guards.
 */
export async function cancelRuns(ctx: Ctx, a: AutomationRow, runIds: string[] | null): Promise<RunRow[]> {
  if (runIds && !runIds.length) return [];
  const rows = await ctx.db.update(automationRuns).set({ status: "cancelled", finishedAt: now(ctx), error: null })
    .where(and(eq(automationRuns.automationId, a.id), inArray(automationRuns.status, LIVE), ...(runIds ? [inArray(automationRuns.id, runIds)] : []))).returning();
  if (!rows.length) return [];
  await ctx.db.update(automations).set({ lastStatus: "cancelled", updatedAt: now(ctx) }).where(eq(automations.id, a.id));
  await settleAutomation(ctx, a.id);
  for (const r of rows) {
    await emitRun(ctx, a, { runId: r.id, status: "cancelled", sessionId: r.sessionId });
    if (r.sessionId && handlers?.stopWork) await handlers.stopWork(ctx, a, r).catch((err) => ctx.log.warn({ err: String(err), runId: r.id }, "automation run stop failed"));
  }
  return rows;
}

/** POST /v1/automations/:id/runs/:runId/cancel: stops one run; a finished run comes back unchanged. */
export async function cancelRun(ctx: Ctx, userId: string, id: string, runId: string): Promise<AutomationRunDto> {
  const a = await getAutomation(ctx, userId, id);
  if (!isUuid(runId)) throw notFound("No such run");
  const [cur] = await ctx.db.select().from(automationRuns).where(and(eq(automationRuns.id, runId), eq(automationRuns.automationId, id), eq(automationRuns.userId, userId)));
  if (!cur) throw notFound("No such run");
  const [done] = await cancelRuns(ctx, a, [runId]);
  if (done) return runDto(done);
  const [now_] = await ctx.db.select().from(automationRuns).where(eq(automationRuns.id, runId));
  return runDto(now_ ?? cur);
}

/** POST /v1/automations/:id/cancel (and the agent's automation_cancel): stops whatever run is live; none = no-op. */
export async function cancelLiveRuns(ctx: Ctx, userId: string, id: string): Promise<{ cancelled: number; runs: AutomationRunDto[] }> {
  const rows = await cancelRuns(ctx, await getAutomation(ctx, userId, id), null);
  return { cancelled: rows.length, runs: rows.map(runDto) };
}

/** Dry run: next 5 times for time triggers; for event triggers, matches from recent data when the router can tell. */
export type TestHook = (ctx: Ctx, userId: string, t: Trigger) => Promise<AutomationTestResult | null>;
let testHook: TestHook | null = null;
export function setTestHook(h: TestHook | null) { testHook = h; }
export async function testTrigger(ctx: Ctx, userId: string, raw: unknown): Promise<AutomationTestResult> {
  const p = Trigger.safeParse(raw);
  if (!p.success) return { ok: false, error: p.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ") };
  const t = p.data;
  const { tz } = await userTime(ctx, userId);
  if (isTimeTrigger(t.type)) {
    try { return { ok: true, nextRuns: nextFires(t, ctx.clock.now(), 5, { tz: t.tz ?? tz, createdAt: ctx.clock.now() }).map((x) => new Date(x).toISOString()) }; }
    catch (e) { return { ok: false, error: String((e as Error).message ?? e) }; }
  }
  if (testHook) { const r = await testHook(ctx, userId, t).catch((e) => ({ ok: false, error: String(e) })); if (r) return r; }
  return { ok: true, matches: [] };
}

// ───────────── sweep ─────────────

const RUN_TIMEOUT_MS = 30 * 60_000;
const WAKE_TIMEOUT_MS = 10 * 60_000;

/** Minutely: lost fire jobs, stuck runs (timeouts → failed). */
export async function sweepAutomations(ctx: Ctx): Promise<{ refired: number; timedOut: number }> {
  const nowMs = ctx.clock.now();
  const due = await ctx.db.select().from(automations).where(and(eq(automations.state, "active"), isNull(automations.deletedAt), lte(automations.nextRunAt, new Date(nowMs - 30_000)))).limit(200);
  for (const a of due) await fireScheduled(ctx, a.id, a.nextRunAt!.getTime()).catch((err) => ctx.log.warn({ err: String(err), automationId: a.id }, "automation refire failed"));
  const timeout = ctx.env.AUTOMATION_RUN_TIMEOUT_MS || RUN_TIMEOUT_MS;
  const stuck = await ctx.db.select().from(automationRuns).where(and(inArray(automationRuns.status, ["queued", "waking", "running"]),
    lt(automationRuns.createdAt, new Date(nowMs - Math.min(timeout, WAKE_TIMEOUT_MS))))).limit(200);
  let timedOut = 0;
  for (const r of stuck) {
    // A run waiting to retry its start: only a lost retry job is kicked again (never earlier than its backoff).
    if (r.status === "queued" && r.nextAttemptAt) { if (r.nextAttemptAt.getTime() < nowMs - 60_000) await kickRun(ctx, r.id); continue; }
    const started = (r.firedAt ?? r.createdAt).getTime();
    const limit = r.status === "running" ? timeout : WAKE_TIMEOUT_MS;
    if (nowMs - started < limit) continue;
    if (r.status === "queued" && nowMs - r.createdAt.getTime() < WAKE_TIMEOUT_MS * 2) { await kickRun(ctx, r.id); continue; }
    if (r.status === "waking" && handlers?.retryStart) { await handlers.retryStart(ctx, r.id, "wake did not finish"); continue; }
    timedOut++;
    await finishHook?.(ctx, r.id, { status: "failed", error: r.status === "running" ? "timed out" : "never started" });
  }
  return { refired: due.length, timedOut };
}
/** run.ts registers finishRun here (sweep → failed). */
let finishHook: ((ctx: Ctx, runId: string, b: { status: AutomationRunStatus; error?: string }) => Promise<unknown>) | null = null;
export function setFinishHook(f: typeof finishHook) { finishHook = f; }
