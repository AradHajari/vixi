// Idle reaper (every 5 min) and cron scheduler (W3.4, HANDOFF B4).
import { randomUUID } from "node:crypto";
import { syncUsage } from "./usage";
import { type ActivitySnapshot, CRON_GUARD_MS, hasFeature, isStale, liveSubagents, nextFire, STALE_AFTER_MS } from "@hermes/protocol";
import { sweepExports } from "./account-export";
import { effectivePlan } from "./plan";
import { and, eq, inArray, isNotNull, isNull, lt, lte } from "drizzle-orm";
import type { Ctx } from "../context";
import type { Env } from "../env";
import { activity, instances, settings, users } from "../db/schema";
import { DriverNotFound } from "../drivers/types";
import { CHANNEL_PREFIX } from "../lib/events";
import { raiseAlert } from "./audit";
import { reconcileBilling, startAuditExportWorker } from "@closed";
import { reconcileOnce } from "./payments";
import { RETRY_WAKE_ACTOR, RUNNER_GRACE_MS, sleepHibernates, type InstanceRow } from "./orchestrator";
import { isTestAccount } from "./capacity";
import { checkAgentBudgets, deliverQueuedTasks, runDigests, sweepOrphanedTasks } from "./agents";
import { rollupOnce } from "./analytics";
import { expireApprovals } from "./approvals";
import { purgeAuditRetention, purgePersonalAudit } from "./trust";
import { purgeExpiredRows, purgeUsageHistory } from "./retention";
import { startWorkflowWorker, sweepRuns } from "./workflows/queue";
import { retrySwarmReplies } from "./swarm";
import { runGuardianDigests } from "./edu/school";
import { runMeetingAutoJoin } from "../integrations/meetings/service";
import { sweepLostCodingTasks } from "./shopify/coding";
import { expireConnectionFlows } from "./connections";
import { purgeFileLinks } from "./file-links";
import { sweepAvailableRequests } from "../routes/connector-requests";
import { automationDaily, automationMinutely, startAutomationJobs } from "./automations"; // docs/TIME.md lane B
import { userAgentsMinutely, wireUserAgents } from "./user-agents/wire"; // docs/AGENTS.md: personal agents, AI-owned tasks
import { rolloverOnce } from "./todos"; // docs/TIME.md lane B
import { syncAllTodos } from "./todos/sync"; // docs/TIME.md lane B

// Defaults of the control env knobs of the same names (env.ts; docs/handoffs/subagent-tree/substrate.md R1).
export const CRON_WAKE_LEAD_MS = 60_000;
/** Scheduled wakes are spread over this much extra lead per user, so every 09:00 cron doesn't wake on the same tick. */
export const CRON_WAKE_SPREAD_MS = 4 * 60_000;
/** A timed wake_me is a precise time: a short lead (one scheduler tick + a cold wake + margin) and a small spread. */
export const WAKE_ME_LEAD_MS = 45_000;
export const WAKE_ME_SPREAD_MS = 15_000;
export type WakeLeads = { CRON_WAKE_LEAD_MS: number; CRON_WAKE_SPREAD_MS: number; WAKE_ME_LEAD_MS: number; WAKE_ME_SPREAD_MS: number };
const DEFAULT_LEADS: WakeLeads = { CRON_WAKE_LEAD_MS, CRON_WAKE_SPREAD_MS, WAKE_ME_LEAD_MS, WAKE_ME_SPREAD_MS };
/**
 * How early this user's instance wakes for its next fire: the kind's lead plus a stable per-user share of its spread
 * (whole seconds). `cron` 1-5 min by default (crons cluster at round times), `wake_me` (a chat's timed wake-up) 45-60 s.
 */
export function wakeLeadMs(userId: string, kind: "cron" | "wake_me" = "cron", e: WakeLeads = DEFAULT_LEADS): number {
  const [lead, spread] = kind === "wake_me" ? [e.WAKE_ME_LEAD_MS, e.WAKE_ME_SPREAD_MS] : [e.CRON_WAKE_LEAD_MS, e.CRON_WAKE_SPREAD_MS];
  const buckets = Math.floor(spread / 1000);
  if (buckets <= 0) return lead;
  let h = 0;
  for (const c of userId) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return lead + (h % buckets) * 1000;
}
/** How early this user's instance wakes for a cron (default knobs): CRON_WAKE_LEAD_MS plus a share of the spread. */
export const cronWakeLeadMs = (userId: string) => wakeLeadMs(userId, "cron");
/** Wake actors that start an instance with nobody around (a cron fire or timed wake_me, an automation run). */
export const BACKGROUND_WAKES = new Set(["system:scheduler", "system:automation"]);
/** A background wake counts as activity this long; after that only real activity, runs or a due fire keep it up. */
export const BACKGROUND_WAKE_GRACE_MS = 10 * 60_000;
/**
 * The idle knobs sleepDecision reads from the control env (defaults: the protocol guard, the 10 min grace, parked swarm
 * helpers keep the instance awake). `parkedMaySleep`: the sleep that follows (`reason`: the reaper's "stale" or
 * make-room's "make_room") hibernates, so parked helpers survive it (sleepHibernates; false on the default driver).
 */
export type IdleKnobs = { cronGuardMs?: number; backgroundGraceMs?: number; parkedMaySleep?: boolean };
export const idleKnobs = (e: Pick<Env, "CRON_GUARD_MS" | "BACKGROUND_WAKE_GRACE_MS" | "HIBERNATE_ENABLED" | "INSTANCE_DRIVER">, reason = "stale"): IdleKnobs =>
  ({ cronGuardMs: e.CRON_GUARD_MS, backgroundGraceMs: e.BACKGROUND_WAKE_GRACE_MS, parkedMaySleep: sleepHibernates(e, reason) });
export const WAKING_TIMEOUT_MS = 5 * 60_000;
const ACTIVITY_RETENTION_MS = 7 * 24 * 3600_000;

/** An activity snapshot older than this no longer proves the instance is busy (a dead container never clears activeRuns). */
export const SNAPSHOT_EXPIRY_MS = 15 * 60_000;

/** Pure decision: may this running instance sleep now? */
export function sleepDecision(row: Pick<InstanceRow, "lastSnapshot" | "lastForegroundAt" | "wokeAt" | "id"> & { lastSnapshotAt?: Date | null; wokeBy?: string | null }, keepAwakeUntil: string | null, now: number, staleAfterMs?: number, knobs: IdleKnobs = {}) {
  const expired = !!row.lastSnapshotAt && now - row.lastSnapshotAt.getTime() > SNAPSHOT_EXPIRY_MS;
  const snap: ActivitySnapshot = (!expired && (row.lastSnapshot as ActivitySnapshot | null)) || {
    instanceId: row.id, at: new Date(now).toISOString(), lastUserActivityAt: null, activeRuns: 0, activeSubagents: 0,
    backgroundProcesses: 0, kanbanRunning: 0, browserBusy: false, voiceOpen: false, nextCronFireAt: null, pinnedAwakeUntil: null,
  };
  // Foreground `seen` from the edge counts as user activity; wokeAt stands in when nothing was ever recorded. A client
  // left open in the foreground (a test device, a desktop app nobody looks at) pings forever, so foreground alone extends
  // the last real activity (a message, or the wake) by at most one idle window: then the instance sleeps (QA: a staging
  // test account stayed awake 2 d 19 h on presence alone).
  const window = staleAfterMs ?? STALE_AFTER_MS;
  // A wake by a cron fire or an automation (nobody asked) holds the instance only for a short grace: the run itself keeps
  // it up through activeRuns, a due cron through cron_due (QA: every cron wake idled the full 30 min after a seconds-long run).
  const wokeAt = row.wokeAt?.getTime() ?? 0;
  const grace = knobs.backgroundGraceMs ?? BACKGROUND_WAKE_GRACE_MS;
  const wokeCredit = wokeAt && row.wokeBy && BACKGROUND_WAKES.has(row.wokeBy) ? wokeAt - window + Math.min(window, grace) : wokeAt;
  const real = Math.max(snap.lastUserActivityAt ? Date.parse(snap.lastUserActivityAt) : 0, wokeCredit);
  const fg = row.lastForegroundAt?.getTime() ?? 0;
  const seen = Math.max(real ? Math.min(fg, real + window) : fg, wokeCredit) || null;
  const { reasons } = isStale(snap, now, seen, staleAfterMs, knobs.cronGuardMs ?? CRON_GUARD_MS, { parkedMaySleep: knobs.parkedMaySleep });
  if (keepAwakeUntil && Date.parse(keepAwakeUntil) > now) reasons.push("keep_awake_setting");
  return { sleep: reasons.length === 0, reasons };
}

/**
 * sleepDecision for a real row: a pin from an account without the Pro "keep awake" feature is ignored (PATCH /v1/settings
 * answers 403 on lower plans; the agent's own hold_awake tool writes the same pin). Shared by the reaper and make-room;
 * `reason` is the sleep that would follow (idleKnobs).
 */
export async function idleDecision(ctx: Pick<Ctx, "db" | "env">, i: InstanceRow, keepAwakeUntil: string | null, now: number, staleAfterMs: number, reason: "stale" | "make_room" = "stale") {
  let row: InstanceRow = i;
  const pin = (i.lastSnapshot as ActivitySnapshot | null)?.pinnedAwakeUntil;
  if (pin && Date.parse(pin) > now && !hasFeature(await effectivePlan(ctx.db, i.userId, now), "keepAwake")) row = { ...i, lastSnapshot: { ...(i.lastSnapshot as ActivitySnapshot), pinnedAwakeUntil: null } };
  return sleepDecision(row, keepAwakeUntil, now, staleAfterMs, idleKnobs(ctx.env, reason));
}

/** Services already scaled to 0 for an errored instance in this process (a wake clears the error, so it is forgotten on restart anyway). */
const stoppedErrored = new Set<string>();

export async function reapOnce(ctx: Ctx): Promise<{ slept: string[]; kept: Record<string, string[]> }> {
  const now = ctx.clock.now();
  const rows = await ctx.db.select({ i: instances, s: settings.data, email: users.email }).from(instances)
    .leftJoin(settings, eq(settings.userId, instances.userId)).leftJoin(users, eq(users.id, instances.userId)).where(eq(instances.status, "running"));
  const slept: string[] = [];
  const kept: Record<string, string[]> = {};
  for (const { i, s, email } of rows) {
    const keep = (s as { keepAwakeUntil?: string | null } | null)?.keepAwakeUntil ?? null;
    // A "running" row whose service is gone or scaled to 0 (tunnel lost, container died) must not keep counting against capacity.
    // "failed" too: swarm gives up after RestartPolicy.MaxAttempts (5) crashes, e.g. repeated sandbox OOMs (docs/perf/user-limits.md);
    // the row then said "running" with no container until the 5 h idle sleep. Asleep, the next request wakes a fresh task.
    const st = await ctx.driver.status(i.serviceName).catch(() => null);
    if (st && (st.state === "stopped" || st.state === "missing" || st.state === "failed") && i.wokeAt && now - i.wokeAt.getTime() > WAKING_TIMEOUT_MS) {
      await ctx.db.update(instances).set({ status: "asleep", tokenHash: null, node: null, statusChangedAt: new Date(now) }).where(eq(instances.id, i.id));
      ctx.orchestrator.reclaimExited(i.userId);
      slept.push(i.userId);
      continue;
    }
    // Throwaway QA/eval accounts never hold memory for the real users' idle window (5 h on prod).
    const staleAfter = isTestAccount(ctx.env, email) ? ctx.env.TEST_ACCOUNT_STALE_AFTER_MS : ctx.env.STALE_AFTER_MS;
    const d = await idleDecision(ctx, i, keep, now, staleAfter);
    if (!d.sleep) {
      kept[i.userId] = d.reasons;
      // Why something stays up far past its idle window (pins, a stuck run, a cron loop), for the capacity logs.
      if (i.wokeAt && now - i.wokeAt.getTime() > 2 * staleAfter) ctx.log.info({ userId: i.userId, reasons: d.reasons, awakeMs: now - i.wokeAt.getTime() }, "instance kept awake");
      continue;
    }
    try {
      await ctx.orchestrator.sleep(i.userId, { force: true, actor: "system:reaper", reason: "stale" });
      slept.push(i.userId);
    } catch (err) {
      ctx.log.error({ err: String(err), userId: i.userId }, "reaper sleep failed");
    }
  }
  // Finish drains whose background completion was lost (e.g. control restarted mid-drain).
  const draining = await ctx.db.select().from(instances).where(eq(instances.status, "draining"));
  for (const r of draining) await ctx.orchestrator.finishDrain(r.userId, 0).catch((err) => ctx.log.error({ err: String(err), userId: r.userId }, "finish drain failed"));
  // Rows left in `error` by a transient driver failure (the docker proxy restarting during a deploy: "provision: fetch
  // failed") start again on their own, at most every TRANSIENT_RETRY_AFTER_MS; anything else stays for a person.
  // The retry keeps the failed wake's actor (a cron or automation wake keeps its short idle grace, BACKGROUND_WAKES) and
  // is passive: nobody is asking right now, so it never refreshes a place in line.
  for (const r of await ctx.db.select().from(instances).where(eq(instances.status, "error"))) {
    if (!ctx.orchestrator.retryDue(r)) continue;
    await ctx.orchestrator.wake(r.userId, r.wokeBy ?? RETRY_WAKE_ACTOR, { passive: true }).catch((err) => ctx.log.warn({ err: String(err), userId: r.userId }, "transient error retry failed"));
  }
  // Instances stuck waking/provisioning without a tunnel → error + alert.
  const stuck = await ctx.db.select().from(instances)
    .where(and(inArray(instances.status, ["waking", "provisioning"]), lt(instances.statusChangedAt, new Date(now - WAKING_TIMEOUT_MS))));
  for (const r of stuck) {
    await ctx.db.update(instances).set({ status: "error", error: `${r.status} timed out`, statusChangedAt: new Date(now) }).where(eq(instances.id, r.id));
    await raiseAlert(ctx.db, { kind: "instance_wake_timeout", message: `${r.serviceName} stuck ${r.status} for > 5 min`, userId: r.userId });
  }
  // An instance in `error` must not keep its container (and memory reservation) alive: a stuck wake otherwise leaves the swarm
  // service at 1 replica, crash-looping or pending on the worker and eating the capacity every other signup needs.
  const errored = await ctx.db.select({ serviceName: instances.serviceName }).from(instances).where(eq(instances.status, "error"));
  const erroredNames = new Set(errored.map((e) => e.serviceName));
  for (const n of stoppedErrored) if (!erroredNames.has(n)) stoppedErrored.delete(n); // woke again since: stop it next time it errors
  for (const { serviceName } of errored) {
    if (stoppedErrored.has(serviceName)) continue;
    try { await ctx.driver.stop(serviceName); stoppedErrored.add(serviceName); }
    catch (err) { if (err instanceof DriverNotFound) stoppedErrored.add(serviceName); else ctx.log.error({ err: String(err), serviceName }, "stop errored instance failed"); }
  }
  await ctx.db.delete(activity).where(lt(activity.receivedAt, new Date(now - ACTIVITY_RETENTION_MS)));
  await purgeFileLinks(ctx).catch((err) => ctx.log.error({ err: String(err) }, "file link purge failed"));
  // Whatever this pass freed goes to the people in line.
  await ctx.orchestrator.admitQueued().catch((err) => ctx.log.error({ err: String(err) }, "admit queued failed"));
  return { slept, kept };
}

/**
 * Wake sleeping instances shortly before their next fire (snapshot nextCronFireAt: the earlier of a cron fire and a timed
 * wake_me, `nextWakeKind` says which): 1 to 5 min before a cron, 45 to 60 s before a wake_me (wakeLeadMs, per user).
 */
export async function scheduleOnce(ctx: Ctx): Promise<string[]> {
  const now = ctx.clock.now();
  const e = ctx.env;
  const maxLead = Math.max(e.CRON_WAKE_LEAD_MS + e.CRON_WAKE_SPREAD_MS, e.WAKE_ME_LEAD_MS + e.WAKE_ME_SPREAD_MS);
  const due = await ctx.db.select({ userId: instances.userId, fireAt: instances.nextCronFireAt, snap: instances.lastSnapshot }).from(instances)
    // A computer running the agent ticks its own cron (services/runner.ts): only a lost or absent one needs the container.
    .where(and(eq(instances.status, "asleep"), eq(instances.runnerOnline, false), isNotNull(instances.nextCronFireAt), lte(instances.nextCronFireAt, new Date(now + maxLead))));
  const woke: string[] = [];
  for (const { userId, fireAt, snap } of due) {
    // The column and the snapshot are written together (recordSnapshot): the snapshot's nextWakeKind says what it is.
    const next = snap ? nextFire(snap as ActivitySnapshot) : null;
    const kind = next && Math.abs(next.at - fireAt!.getTime()) <= 1000 ? next.kind : "cron";
    const leadMs = wakeLeadMs(userId, kind, e);
    const dueInMs = fireAt!.getTime() - now;
    if (dueInMs > leadMs) continue; // not this user's slot yet
    try {
      await ctx.orchestrator.wake(userId, "system:scheduler");
      ctx.log.info({ userId, kind, leadMs, dueInMs }, "scheduler.wake");
      woke.push(userId);
    } catch (err) {
      ctx.log.error({ err: String(err), userId }, "scheduler wake failed");
    }
  }
  // A wake marked under the capacity lock whose start never happened (control restarted in between): start it again, so
  // a timed wake_me at night is not lost to a deploy.
  woke.push(...(await ctx.orchestrator.recoverLostWakes().catch((err) => { ctx.log.error({ err: String(err) }, "lost wake recovery failed"); return []; })));
  // A computer that vanished mid-work (lid closed, crash): the cloud picks the turn or background job up from the newest
  // checkpoint (resume.py) instead of waiting for the next message. Idle lost runners are left alone (lazy takeover).
  const lost = await ctx.db.select({ userId: instances.userId, snap: instances.lastSnapshot, seen: instances.runnerSeenAt }).from(instances)
    .where(and(eq(instances.runnerKind, "device"), eq(instances.runnerOnline, false), lt(instances.runnerSeenAt, new Date(now - RUNNER_GRACE_MS))));
  for (const l of lost) {
    const s = l.snap as ActivitySnapshot | null;
    // Parked helpers count here (liveSubagents' default): they died with the lost computer, so the cloud takes the swarm over.
    if (!s || (s.activeRuns <= 0 && s.backgroundProcesses <= 0 && liveSubagents(s) <= 0)) continue;
    try { await ctx.orchestrator.wake(l.userId, "system:runner-lost"); woke.push(l.userId); } catch (err) {
      ctx.log.error({ err: String(err), userId: l.userId }, "runner-lost wake failed");
    }
  }
  return woke;
}

/** Jobs this long or longer remember their last run in Redis (control redeploys several times a day). */
const DURABLE_JOB_MIN_MS = 3_600_000;
/** How often a durable job checks whether it is due, and how soon after start it first checks. */
const DURABLE_TICK_MS = 5 * 60_000;
const DURABLE_FIRST_TICK_MS = 30_000;
/** Longest a durable job's run holds its lock (another replica must not start it meanwhile). */
const DURABLE_LOCK_MS = 30 * 60_000;
const startTimers: NodeJS.Timeout[] = [];

/**
 * A long-interval job (hourly, daily) whose last run is kept in Redis (`control:lastrun:<name>`): it runs when that is
 * older than `ms`, checked shortly after start and every 5 minutes, so a redeploy does not reset its clock (a 24 h
 * setInterval never fired on a control that redeploys more often than daily). Returns whether it ran.
 */
export async function runIfDue(ctx: Ctx, name: string, ms: number, fn: () => Promise<unknown>): Promise<boolean> {
  const key = `${CHANNEL_PREFIX}:control:lastrun:${name}`;
  const last = Number((await ctx.redis.get(key).catch(() => null)) ?? 0) || 0;
  const now = ctx.clock.now();
  if (now - last < ms) return false;
  const lock = await ctx.redis.set(`${CHANNEL_PREFIX}:control:lock:${name}`, "1", "PX", Math.min(DURABLE_LOCK_MS, Math.max(1000, ms - 500)), "NX").catch(() => null);
  if (lock !== "OK") return false;
  // Recorded before the run: a job that throws waits its full interval like before, never retries every 5 minutes.
  await ctx.redis.set(key, String(now), "PX", ms * 4).catch(() => undefined);
  try { await fn(); } catch (err) { ctx.log.error({ err: String(err), job: name }, "job failed"); }
  return true;
}

/** Extends the lock only while this holder still owns it. */
const RENEW_LOCK = `if redis.call("get", KEYS[1]) == ARGV[1] then return redis.call("pexpire", KEYS[1], ARGV[2]) else return 0 end`;

/**
 * Runs a job on an interval, guarded by a Redis lock so only one control replica executes it. A tick slower than the
 * interval (a hung docker proxy, many instances) never overlaps the next one: the same process skips while its run is
 * in flight, and the lock is renewed for as long as the run lasts, so another replica can't start one either. After the
 * run the lock keeps its remaining time, which keeps the job to about one run per interval across replicas. Jobs of an
 * hour or more go through runIfDue instead, so a redeploy does not reset their clock.
 */
export function every(ctx: Ctx, name: string, ms: number, fn: () => Promise<unknown>, o: { key?: string } = {}) {
  const key = o.key ?? `${CHANNEL_PREFIX}:control:lock:${name}`;
  const ttl = Math.max(1000, ms - 500);
  if (ms >= DURABLE_JOB_MIN_MS) {
    const due = () => void runIfDue(ctx, name, ms, fn).catch((err) => ctx.log.error({ err: String(err), job: name }, "job check failed"));
    const first = setTimeout(due, DURABLE_FIRST_TICK_MS);
    first.unref();
    startTimers.push(first);
    const t = setInterval(due, DURABLE_TICK_MS);
    t.unref();
    return t;
  }
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    const token = randomUUID();
    let renew: NodeJS.Timeout | null = null;
    try {
      const lock = await ctx.redis.set(key, token, "PX", ttl, "NX").catch(() => null);
      if (lock !== "OK") return;
      renew = setInterval(() => void ctx.redis.eval(RENEW_LOCK, 1, key, token, String(ttl)).catch(() => null), Math.max(250, Math.floor(ttl / 3)));
      renew.unref();
      await fn();
    } catch (err) {
      ctx.log.error({ err: String(err), job: name }, "job failed");
    } finally {
      if (renew) clearInterval(renew);
      running = false;
    }
  };
  const t = setInterval(() => void tick(), ms);
  t.unref();
  return t;
}


// TIME lane A
import { pollFallback, renewChannels, retryOutbox, syncAiMirrors } from "./calendar";
import { purgeChanges } from "./changes";
import { sweepPurgeVolumes } from "./account-deletion";
import { sweepOrphanServices, sweepOrphanVolumes } from "./orphan-sweep";
import { diskGuardOnce } from "./disk-guard";
import { purgeTestAccounts, sweepDormantServices } from "./dormant";

/**
 * Self-hosted, when control starts: `vixi-ctl.sh down`, a backup, an upgrade and a Docker restart stop sandboxes after
 * control, or together with it and the edge, so nothing marked them asleep. Their rows said "running" and no message woke
 * them until the reaper's next pass (5 min). One control process and no start under way yet: the driver's answer is final.
 */
export async function sleepStopped(ctx: Ctx): Promise<number> {
  let n = 0;
  for (const i of await ctx.db.select().from(instances).where(eq(instances.status, "running"))) {
    const st = await ctx.driver.status(i.serviceName).catch(() => null);
    if (!st || (st.state !== "stopped" && st.state !== "missing")) continue;
    // Only the wake just checked: a newer one has another token.
    const set = await ctx.db.update(instances).set({ status: "asleep", tokenHash: null, node: null, statusChangedAt: new Date(ctx.clock.now()) })
      .where(and(eq(instances.id, i.id), eq(instances.status, "running"), i.tokenHash ? eq(instances.tokenHash, i.tokenHash) : isNull(instances.tokenHash))).returning({ id: instances.id });
    if (!set.length) continue;
    ctx.orchestrator.reclaimExited(i.userId);
    n++;
  }
  return n;
}

export function startJobs(ctx: Ctx) {
  if (ctx.env.SELF_HOSTED) void sleepStopped(ctx).catch((err) => ctx.log.error({ err: String(err) }, "check for stopped sandboxes failed"));
  // Vixi AI for Work: audit exports run on a BullMQ worker; the minutely tick only enqueues.
  const exportsWorker = startAuditExportWorker(ctx);
  // Workflows: BullMQ worker on `workflows` (runs + schedules); the minutely sweep re-enqueues orphaned runs.
  const workflowWorker = startWorkflowWorker(ctx);
  wireUserAgents(); // before the worker takes its first run: agent run guard + prompt, task runs
  const automationWorker = startAutomationJobs(ctx); // docs/TIME.md lane B: BullMQ `automations`
  const timers = [
    every(ctx, "reaper", ctx.env.REAPER_INTERVAL_MS, () => reapOnce(ctx)),
    every(ctx, "scheduler", ctx.env.SCHEDULER_INTERVAL_MS, () => scheduleOnce(ctx)),
    // Capacity line (services/capacity.ts): admit the head as soon as there is room, push positions, drop people who left.
    every(ctx, "capacity-queue", ctx.env.SCHEDULER_INTERVAL_MS, () => ctx.orchestrator.admitQueued()),
    every(ctx, "payments", ctx.env.RECONCILE_INTERVAL_MS, () => reconcileOnce(ctx)),
    every(ctx, "billing", ctx.env.BILLING_RECONCILE_INTERVAL_MS, () => reconcileBilling(ctx)),
    every(ctx, "usage-sync", 5 * 60_000, () => syncUsage(ctx)), // Settings → Usage: LiteLLM spend logs → usage_events
    every(ctx, "work-minutely", 60_000, async () => {
      await expireApprovals(ctx);
      await sweepOrphanedTasks(ctx); // tasks left `running` by a restart: requeue or adopt their no-report closer
      await deliverQueuedTasks(ctx);
      await exportsWorker.tick();
      await sweepRuns(ctx);
      await retrySwarmReplies(ctx); // teammate answers for swarm runs that couldn't be sent yet
      await sweepLostCodingTasks(ctx); // S1: claimed coding tasks whose agent went quiet fail as agent_lost
      await expireConnectionFlows(ctx); // connect flows past their 15 minutes (verifiers dropped)
      await sweepAvailableRequests(ctx); // a requested connector now in the catalog: mark available, tell the asker once
    }),
    every(ctx, "audit-retention", 86_400_000, () => purgeAuditRetention(ctx)),
    // Audit rows outside any org, after 400 days (money, deletion, operator and Google sign-in rows stay; trust.ts).
    every(ctx, "audit-retention-personal", 86_400_000, () => purgePersonalAudit(ctx)),
    // Expired magic codes (PII), connection flows, credential requests and dead refresh tokens (services/retention.ts).
    every(ctx, "retention-daily", 86_400_000, () => purgeExpiredRows(ctx)),
    // usage_events / usage_sessions past what Settings → Usage can read (800 days: an annual period and the one before it).
    every(ctx, "usage-retention", 86_400_000, () => purgeUsageHistory(ctx)),
    // "Download your data" zips live 7 days.
    // Account deletion left a volume behind (instance still stopping): keep retrying until it is gone.
    every(ctx, "purge-volumes", 120_000, () => sweepPurgeVolumes(ctx)),
    // Swarm services of this environment with no instance row (account deleted mid-wake, row removed some other way): they hold worker RAM.
    every(ctx, "orphan-services", 5 * 60_000, () => sweepOrphanServices(ctx)),
    // Data volumes of deleted accounts still on a worker (earlier deletions whose purge never happened): queued for the janitor above.
    every(ctx, "orphan-volumes", 3_600_000, () => sweepOrphanVolumes(ctx)),
    // Long-asleep instances lose their 0-replica service (wake re-creates it); old QA/eval accounts are deleted.
    every(ctx, "dormant-services", 3_600_000, () => sweepDormantServices(ctx)),
    every(ctx, "test-account-purge", 5 * 60_000, () => purgeTestAccounts(ctx)),
    ...(ctx.env.DISK_GUARD_INTERVAL_MS > 0 ? [every(ctx, "disk-guard", ctx.env.DISK_GUARD_INTERVAL_MS, () => diskGuardOnce(ctx))] : []),
    every(ctx, "account-exports", 3_600_000, () => sweepExports(ctx)),
    // Vixi AI School: weekly guardian digests (each link at most once per 7 days) + learning-data retention.
    every(ctx, "edu-guardian-digest", 3_600_000, () => runGuardianDigests(ctx)),
    every(ctx, "meetings-autojoin", ctx.env.MEETINGS_AUTOJOIN_INTERVAL_MS, () => runMeetingAutoJoin(ctx)),
    // TIME lane A (services/calendar): outbox retry, 10-min poll fallback, push channel renewal, undo-log retention.
    every(ctx, "calendar-outbox", 60_000, () => retryOutbox(ctx)),
    every(ctx, "calendar-poll", 10 * 60_000, () => pollFallback(ctx)),
    every(ctx, "calendar-channels", 3_600_000, async () => { await renewChannels(ctx); await purgeChanges(ctx); }),
    every(ctx, "automations-minutely", 60_000, () => automationMinutely(ctx)), // lane B: lost fires, timeouts, condition polls, todo due
    every(ctx, "agent-tasks-minutely", 60_000, () => userAgentsMinutely(ctx)), // docs/AGENTS.md: tasks handed to Vixi / an agent that waited
    every(ctx, "todos-rollover", 15 * 60_000, () => rolloverOnce(ctx)), // lane B: user-local midnight carry-over
    every(ctx, "todos-sync", 10 * 60_000, () => syncAllTodos(ctx)), // lane B: Todoist / Google Tasks / To Do pull
    every(ctx, "automations-daily", 86_400_000, () => automationDaily(ctx)), // lane B: Gmail watch renewal
    // TIME lane A2: "Vixi AI" Google calendar mirror of the next 30 days of automations (services/calendar/mirror.ts).
    every(ctx, "calendar-ai-mirror", 30 * 60_000, () => syncAiMirrors(ctx)),
    every(ctx, "work-hourly", 3_600_000, async () => {
      await runDigests(ctx);
      await checkAgentBudgets(ctx);
      await rollupOnce(ctx);
    }),
  ];
  return async () => { timers.forEach(clearInterval); startTimers.splice(0).forEach(clearTimeout); await exportsWorker.close().catch(() => undefined); await workflowWorker.close().catch(() => undefined); await automationWorker.close().catch(() => undefined); };
}
