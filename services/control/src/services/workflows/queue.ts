// BullMQ queue `workflows` (CONTRACT §4): `run` jobs execute a run (engine.executeRun); `schedule` jobs come from
// BullMQ job schedulers (one per active schedule-triggered workflow, id `wf:<workflowId>`) and start a run.
// Durability: a crashed worker's job is recovered by BullMQ's stalled-job check; the run itself resumes from the
// step checkpoints in workflow_runs.steps once its DB lease expires. A minutely sweep re-enqueues anything orphaned.
import { Queue, Worker, type Job } from "bullmq";
import { and, eq, inArray, lt, or, isNull, sql } from "drizzle-orm";
import { Redis } from "ioredis";
import type { Ctx } from "../../context";
import { workflowRuns, workflows } from "../../db/schema";
import { CHANNEL_PREFIX } from "../../lib/events";
import { onSlackEvent as onSlackHook, onInboundEmail as onEmailHook } from "../../integrations/hooks";
import { onTaskFinished } from "../agents";
import { onApprovalSettled } from "../approvals";
import { initSwarm } from "../swarm";
import { DEFAULT_EXEC, executeRun, LeaseBusy, runsWaitingOn, type ExecOptions } from "./engine";
import type { WorkflowRow } from "./store";
import { fireSchedule, onMailboxEmail, onSlackEvent } from "./triggers";

export const WORKFLOW_QUEUE = "workflows";

interface Runtime { prefix: string; queue: Queue | null; conn: Redis | null; ownsConn: boolean }
const runtimes = new WeakMap<object, Runtime>();

/** Tests: a private queue prefix per app (several test files share one Redis). Call before anything is enqueued. */
export function configureWorkflows(ctx: Ctx, o: { prefix?: string }) {
  runtimes.set(ctx, { prefix: o.prefix ?? `${CHANNEL_PREFIX}-bull`, queue: null, conn: null, ownsConn: false });
}
function runtime(ctx: Ctx): Runtime {
  let r = runtimes.get(ctx);
  if (!r) { r = { prefix: `${CHANNEL_PREFIX}-bull`, queue: null, conn: null, ownsConn: false }; runtimes.set(ctx, r); }
  return r;
}
function queueOf(ctx: Ctx): Queue {
  const r = runtime(ctx);
  if (!r.queue) {
    if (ctx.bullRedis) {
      r.conn = ctx.bullRedis();
      r.ownsConn = false;
    } else {
      r.conn = new Redis(ctx.env.REDIS_URL, { maxRetriesPerRequest: null });
      r.conn.on("error", (err) => ctx.log.warn({ err: String(err) }, "workflow queue redis error"));
      r.ownsConn = true;
    }
    r.queue = new Queue(WORKFLOW_QUEUE, { connection: r.conn, prefix: r.prefix });
  }
  return r.queue;
}

export async function enqueueRun(ctx: Ctx, runId: string, delayMs = 0) {
  await queueOf(ctx).add("run", { runId }, {
    delay: delayMs, attempts: 30, backoff: { type: "fixed", delay: 1000 }, removeOnComplete: true, removeOnFail: 200,
  });
}

/** Keeps the BullMQ job scheduler in line with the workflow (active + schedule trigger ⇒ scheduled). */
export async function syncSchedule(ctx: Ctx, w: WorkflowRow) {
  const trig = w.trigger as { kind?: string; cron?: string; timezone?: string } | null;
  const id = `wf:${w.id}`;
  try {
    if (w.status === "active" && trig?.kind === "schedule" && trig.cron) {
      await queueOf(ctx).upsertJobScheduler(id, { pattern: trig.cron, ...(trig.timezone ? { tz: trig.timezone } : {}) }, { name: "schedule", data: { workflowId: w.id }, opts: { removeOnComplete: true, removeOnFail: 50 } });
    } else {
      await queueOf(ctx).removeJobScheduler(id);
    }
  } catch (err) {
    ctx.log.warn({ err: String(err), workflowId: w.id }, "workflow schedule sync failed");
  }
}
export async function scheduledWorkflows(ctx: Ctx) { return queueOf(ctx).getJobSchedulers(); }

export interface WorkerOptions extends Partial<ExecOptions> {
  concurrency?: number;
  /** BullMQ lock: a dead worker's job is recovered after this (and its DB lease after leaseMs). */
  lockDuration?: number;
  stalledInterval?: number;
}

export function startWorkflowWorker(ctx: Ctx, o: WorkerOptions = {}) {
  const ex: ExecOptions = { ...DEFAULT_EXEC, ...o, workerId: o.workerId ?? DEFAULT_EXEC.workerId };
  const conn = new Redis(ctx.env.REDIS_URL, { maxRetriesPerRequest: null });
  conn.on("error", (err) => ctx.log.warn({ err: String(err) }, "workflow worker redis error"));
  const worker = new Worker(WORKFLOW_QUEUE, async (job: Job<{ runId?: string; workflowId?: string }>) => {
    if (job.name === "schedule" && job.data.workflowId) return fireSchedule(ctx, job.data.workflowId, job.timestamp);
    if (job.data.runId) {
      await executeRun(ctx, job.data.runId, ex); // LeaseBusy → BullMQ retries the job shortly
    }
    return null;
  }, {
    connection: conn, prefix: runtime(ctx).prefix, concurrency: o.concurrency ?? 4,
    lockDuration: o.lockDuration ?? 30_000, stalledInterval: o.stalledInterval ?? 30_000, maxStalledCount: 10,
  });
  worker.on("failed", (job, err) => { if (!(err instanceof LeaseBusy)) ctx.log.warn({ runId: job?.data.runId, err: String(err) }, "workflow job failed"); });
  worker.on("error", (err) => ctx.log.warn({ err: String(err) }, "workflow worker error"));
  return {
    worker, ex,
    async close(force = false) { await worker.close(force); conn.disconnect(); },
  };
}
export type WorkflowWorker = ReturnType<typeof startWorkflowWorker>;

/** Minutely: re-enqueue runs nobody is working on (lost jobs, expired leases, waits that may have resolved). */
export async function sweepRuns(ctx: Ctx): Promise<number> {
  const rows = await ctx.db.select({ id: workflowRuns.id }).from(workflowRuns).where(and(
    inArray(workflowRuns.status, ["queued", "running", "waiting"]), eq(workflowRuns.mode, "live"),
    or(isNull(workflowRuns.leaseUntil), lt(workflowRuns.leaseUntil, sql`now()`)),
    lt(workflowRuns.updatedAt, new Date(ctx.clock.now() - 30_000)),
  )).limit(200);
  for (const r of rows) await enqueueRun(ctx, r.id);
  return rows.length;
}

/** Wires approval/task listeners (waiting runs resume) and returns a close function for the app. */
export function initWorkflows(ctx: Ctx): () => Promise<void> {
  onApprovalSettled(async (c, a) => {
    const runId = (a.runRef as { workflowRunId?: unknown } | null)?.workflowRunId;
    if (typeof runId === "string") await enqueueRun(c, runId);
  });
  // Agent nodes resume when their task finishes (no polling; the minutely sweep is only a backstop).
  const offTask = onTaskFinished(async (c, task) => {
    if (c !== ctx) return;
    for (const id of await runsWaitingOn(c, "agent_task", task.id)) await enqueueRun(c, id);
  });
  // Triggers from the Slack app (E3.1) and teammate mailboxes (E3.2).
  const offSlack = onSlackHook(async (c, e) => {
    if (c !== ctx) return;
    const raw = e.raw as { event_id?: string; client_msg_id?: string; channel_type?: string; trigger_id?: string };
    await onSlackEvent(c, {
      orgId: e.orgId, type: e.event, channel: e.channel ?? "", channelType: raw.channel_type === "im" ? "slack_dm" : raw.channel_type === "channel" ? "slack_public" : raw.channel_type ? "slack_private" : undefined,
      user: e.userId, text: e.text, ts: e.ts ?? undefined, threadTs: e.threadTs, eventId: raw.event_id ?? raw.client_msg_id ?? raw.trigger_id ?? `${e.teamId}:${e.channel}:${e.ts}`,
      external: !e.userId,
    });
  });
  const offMail = onEmailHook(async (c, e) => { if (c === ctx) await onMailboxEmail(c, e); });
  // Teammates' answers to swarm run members go back into the asking run's mailbox.
  const offSwarm = initSwarm(ctx);
  return async () => {
    offTask(); offSlack(); offMail(); offSwarm();
    const r = runtimes.get(ctx);
    if (r?.queue) { await r.queue.close().catch(() => undefined); if (r.ownsConn) r.conn?.disconnect(); r.queue = null; r.conn = null; r.ownsConn = false; }
  };
}

/** Pauses/resumes schedules for an org's workflows after a kill switch. */
export async function resyncOrgSchedules(ctx: Ctx, orgId: string) {
  for (const w of await ctx.db.select().from(workflows).where(eq(workflows.orgId, orgId))) await syncSchedule(ctx, w);
}
