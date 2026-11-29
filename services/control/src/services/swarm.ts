// Swarms on the control side (docs/SWARM.md §10, lane D):
//
// - "Save as workflow": a run's spec (goal, members, budget, schedule) becomes a workflow `trigger → swarm [→ notify]`
//   owned by the caller. Workflows are Vixi AI for Work only (workflows.org_id, budgets, policy and the run ledger are
//   per organization), so a person without an organization gets 403 upgrade_required {reason: "work_only", hint:
//   "automation"}: for them a scheduled run is an Automation (the calendar/todos/automations feature), not a workflow.
// - Teammates as run members (Work plan): a run member's send_to("teammate:<name>") becomes a task for that teammate
//   with replyTo {userId, runId, memberId}; when the task finishes, its report goes back into the run's mailbox through
//   the requesting instance's `POST /hermes-cloud/swarm/runs/<id>/inbox` (edge `/u/...` with a platform-held device
//   token, exactly like task delivery). Exactly once per task (CAS on result.swarmReply), retried by the minutely sweep.
import type { FromRunBody, WorkflowGraph } from "@hermes/protocol";
import { and, eq, ilike, ne, or, sql } from "drizzle-orm";
import type { Ctx } from "../context";
import { agents, agentTasks, users } from "../db/schema";
import { conflict, forbidden, HttpError, isCapacity, notFound } from "../lib/errors";
import { agentAccessToken, createTask, onTaskFinished, personWorkflowToken, taskForRun, type AgentRow, type TaskRow } from "./agents";
import { writeAudit } from "./audit";
import { workUrl } from "./notify";
import { estimateGraph } from "./workflows/estimate";
import { createWorkflow, type WfCaller, type WorkflowRow } from "./workflows/store";

// ---------------------------------------------------------------- save as workflow

/** Workflows need an organization: personal users schedule runs on their own Vixi (cron) instead. */
export const workOnly = () => new HttpError(403, "upgrade_required", "Saved workflows are part of Vixi AI for Work. Save it as an automation instead to repeat it on a schedule.", { reason: "work_only", hint: "automation" });

const snake = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").replace(/^(\d)/, "s_$1").slice(0, 40) || "run_helpers";

/** The graph for a run spec: trigger (manual or schedule) → swarm step → (optional) email the owner the summary. */
export function fromRunGraph(b: Pick<FromRunBody, "name" | "runSpec" | "schedule" | "timezone" | "notify">): WorkflowGraph {
  const stepId = /^[a-z]/.test(snake(b.name)) ? snake(b.name) : "run_helpers";
  const id = stepId === "trigger" || stepId === "send_summary" ? "run_helpers" : stepId;
  const notify = b.notify ?? !!b.schedule;
  const trigger = b.schedule ? { kind: "schedule", cron: b.schedule, ...(b.timezone ? { timezone: b.timezone } : {}) } : { kind: "manual" };
  const spec = b.runSpec;
  const nodes: WorkflowGraph["nodes"] = [
    { id: "trigger", type: "trigger", config: trigger, next: [id] },
    {
      id, type: "swarm", next: notify ? ["send_summary"] : [],
      config: {
        goal: spec.goal, ...(spec.members?.length ? { members: spec.members } : {}), ...(spec.budget_usd ? { budget_usd: spec.budget_usd } : {}),
        ...(spec.timeout_s ? { timeout_s: spec.timeout_s } : {}), ...(spec.output_schema ? { output_schema: spec.output_schema } : {}),
      },
    },
  ];
  if (notify) nodes.push({ id: "send_summary", type: "notify", config: { channel: "email", to: "owner", subject: b.name, body: `{{${id}.summary}}` }, next: [] });
  return { nodes };
}

export async function createWorkflowFromRun(ctx: Ctx, c: WfCaller, b: FromRunBody, o: { actor: string }): Promise<{ workflow: WorkflowRow; url: string; estimate: ReturnType<typeof estimateGraph> }> {
  const graph = fromRunGraph(b);
  const w = await createWorkflow(ctx, c, {
    name: b.name, description: b.description ?? `Saved from a run: ${b.runSpec.goal.slice(0, 300)}`, agentId: b.agentId ?? null, graph, status: b.status,
  }, { actor: o.actor });
  await writeAudit(ctx.db, { userId: c.userId, orgId: c.orgId, actor: o.actor, action: "workflow.from_run", target: w.id, meta: { runId: b.from?.runId ?? null, sessionId: b.from?.sessionId ?? null, members: b.runSpec.members?.length ?? 0, schedule: b.schedule ?? null } });
  return { workflow: w, url: workUrl(ctx, `workflows/${w.id}`), estimate: estimateGraph(graph) };
}

// ---------------------------------------------------------------- teammates as run members

export const RUN_ID = /^run_[0-9a-f]{12}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface SwarmReplyTo { userId: string; orgId: string; runId: string; memberId: string; key: string; messageId?: string | null }
export const replyToOf = (t: Pick<TaskRow, "input">): SwarmReplyTo | null => {
  const r = (t.input as { replyTo?: Partial<SwarmReplyTo> } | null)?.replyTo;
  return r && typeof r.userId === "string" && typeof r.runId === "string" && typeof r.memberId === "string" ? r as SwarmReplyTo : null;
};

/** The org's teammate called `name` (id, mailbox or name; a "teammate:" prefix is allowed). */
export async function findTeammate(ctx: Ctx, orgId: string, name: string): Promise<AgentRow> {
  const raw = name.replace(/^teammate:/i, "").trim();
  if (!raw) throw notFound("Which teammate? Give their name.");
  const q = raw.toLowerCase();
  const rows = await ctx.db.select().from(agents).where(and(eq(agents.orgId, orgId), ne(agents.stage, "retired"),
    UUID.test(raw) ? eq(agents.userId, raw) : or(eq(sql`lower(${agents.mailbox})`, q), ilike(agents.name, raw.replace(/[%_\\]/g, "\\$&")))));
  if (!rows.length) {
    const all = await ctx.db.select({ name: agents.name }).from(agents).where(and(eq(agents.orgId, orgId), ne(agents.stage, "retired"))).limit(20);
    throw notFound(`No teammate called "${raw}" in your organization${all.length ? ` (teammates: ${all.map((a) => a.name).join(", ")})` : ""}`);
  }
  if (rows.length > 1) throw conflict(`"${raw}" matches ${rows.length} teammates: ${rows.slice(0, 5).map((a) => a.name).join(", ")}. Use their mailbox.`);
  return rows[0]!;
}

export interface TeammateTaskBody { teammate: string; runId: string; memberId: string; text: string; title?: string; messageId?: string | number | null; runRef?: Record<string, unknown>; tainted?: boolean }

/**
 * A run member asks a teammate (the same checks as create_task_for: same org, a teammate that isn't retired; plus it
 * must be able to take work now, since a draft/paused teammate's task would sit queued while the run waits).
 * Idempotent per (requester, run, member, messageId).
 */
export async function createTeammateMemberTask(ctx: Ctx, o: { userId: string; orgId: string; actor: string }, b: TeammateTaskBody): Promise<{ task: TaskRow; teammate: AgentRow; created: boolean }> {
  const a = await findTeammate(ctx, o.orgId, b.teammate);
  if (a.userId === o.userId) throw conflict("A teammate can't ask itself");
  if (a.stage === "draft" || a.stage === "paused") throw conflict(`${a.name} is ${a.stage === "draft" ? "still a draft" : "paused"} and can't take work right now`);
  const key = `${o.userId}:${b.runId}:${b.memberId}:${b.messageId ?? ""}`;
  if (b.messageId !== undefined && b.messageId !== null) {
    const [dupe] = await ctx.db.select().from(agentTasks).where(and(eq(agentTasks.agentId, a.userId), sql`${agentTasks.input}->'replyTo'->>'key' = ${key}`)).limit(1);
    if (dupe) return { task: dupe, teammate: a, created: false };
  }
  const [caller] = await ctx.db.select({ kind: users.kind, name: users.name }).from(users).where(eq(users.id, o.userId));
  // Taint and the on-behalf-of person carry over from the run that asked (like create_task_for).
  let onBehalfOf: string | undefined;
  if (caller?.kind === "agent") {
    const parent = await taskForRun(ctx, o.userId, b.runRef as { sessionId?: string } | undefined);
    const ob = (parent?.input as { onBehalfOf?: unknown } | undefined)?.onBehalfOf;
    if (typeof ob === "string") onBehalfOf = ob;
  }
  const replyTo: SwarmReplyTo = { userId: o.userId, orgId: o.orgId, runId: b.runId, memberId: b.memberId, key, messageId: b.messageId == null ? null : String(b.messageId) };
  const details = [
    b.text.trim(),
    "",
    `This comes from a helper working in ${caller?.name ?? "a colleague"}'s Vixi (run ${b.runId}). Your report_to_owner summary (and result, if you add one) is sent back to that helper as your answer, so lead with the answer.`,
  ].join("\n");
  const title = (b.title?.trim() || b.text.trim().split("\n")[0] || "Question from a helper").slice(0, 200);
  const task = await createTask(ctx, a, {
    title, source: "agent", requestedBy: o.userId, actor: o.actor,
    input: { details, replyTo, swarm: true, runRef: b.runRef ?? {}, ...(b.tainted ? { tainted: true } : {}), ...(onBehalfOf ? { onBehalfOf } : {}) },
  });
  await writeAudit(ctx.db, { userId: o.userId, orgId: o.orgId, actor: o.actor, action: "swarm.teammate.ask", target: task.id, meta: { teammate: a.userId, runId: b.runId, memberId: b.memberId } });
  return { task, teammate: a, created: true };
}

export const SWARM_REPLY_MAX_ATTEMPTS = 6;
/** A reply held back only because the asker's Vixi could not start (capacity) is not an attempt; it waits this long. */
export const SWARM_REPLY_CAPACITY_BUDGET_MS = 60 * 60_000;
/** Minutes before retry n (1-based): 1, 2, 4, 8, 15, 15... */
const retryDelayMs = (attempts: number) => Math.min(2 ** Math.max(0, attempts - 1), 15) * 60_000;
const SWARM_REPLY_CONCURRENCY = 4;
/** A claim older than this is taken over (the process that held it died mid-send). */
const SENDING_STALE_MS = 5 * 60_000;

/** The inbox message for a finished teammate task (docs/SWARM.md §10; A1's inbox endpoint body). */
export function inboxBody(t: TaskRow, teammate: { id: string; name: string }, r: SwarmReplyTo) {
  const res = (t.result ?? {}) as { summary?: string; output?: Record<string, unknown>; status?: string; code?: string };
  const status = t.status === "done" ? "done" : t.status === "cancelled" ? "cancelled" : res.status === "blocked" ? "blocked" : "failed";
  const text = res.summary?.trim()
    || (status === "cancelled" ? `${teammate.name} didn't get to this (the task was cancelled).` : status === "done" ? `${teammate.name} finished without a summary.` : `${teammate.name} couldn't do this${res.code ? ` (${res.code})` : ""}.`);
  return {
    from: `teammate:${teammate.id}`, to: r.memberId, kind: "answer", text: text.slice(0, 2000), status, result: res.output ?? null,
    task_id: t.id, teammate: { id: teammate.id, name: teammate.name }, ...(r.messageId ? { in_reply_to: r.messageId } : {}),
  };
}

/** Sends a finished teammate task's answer into the requesting run's mailbox, once. */
export async function deliverSwarmReply(ctx: Ctx, taskId: string): Promise<"sent" | "skipped" | "retry" | "failed"> {
  const [t0] = await ctx.db.select().from(agentTasks).where(eq(agentTasks.id, taskId));
  if (!t0 || !["done", "failed", "cancelled"].includes(t0.status)) return "skipped";
  const r = replyToOf(t0);
  if (!r) return "skipped";
  const prev = ((t0.result ?? {}) as { swarmReply?: { status?: string; attempts?: number } }).swarmReply;
  const attempts = (prev?.attempts ?? 0) + 1;
  const nowIso = new Date(ctx.clock.now()).toISOString();
  const staleIso = new Date(ctx.clock.now() - SENDING_STALE_MS).toISOString();
  // Claim (one sender wins): nothing sent yet, a retry, or a stale claim.
  const [t] = await ctx.db.update(agentTasks).set({ result: sql`coalesce(${agentTasks.result}, '{}'::jsonb) || ${JSON.stringify({ swarmReply: { status: "sending", attempts, at: nowIso } })}::jsonb` })
    .where(and(eq(agentTasks.id, taskId), sql`(${agentTasks.result}->'swarmReply' is null or ${agentTasks.result}->'swarmReply'->>'status' = 'retry'
      or (${agentTasks.result}->'swarmReply'->>'status' = 'sending' and ${agentTasks.result}->'swarmReply'->>'at' < ${staleIso}))`)).returning();
  if (!t) return "skipped";
  const mark = async (s: Record<string, unknown>) => ctx.db.update(agentTasks).set({ result: sql`coalesce(${agentTasks.result}, '{}'::jsonb) || ${JSON.stringify({ swarmReply: { attempts, at: nowIso, ...s } })}::jsonb` }).where(eq(agentTasks.id, taskId));
  const [teammate] = await ctx.db.select({ id: users.id, name: users.name }).from(users).where(eq(users.id, t.agentId));
  const [requester] = await ctx.db.select({ id: users.id, kind: users.kind }).from(users).where(eq(users.id, r.userId));
  if (!requester) { await mark({ status: "failed", error: "the requester is gone" }); return "failed"; }
  try {
    await ctx.orchestrator.wake(r.userId, "system:swarm-reply");
    const [ag] = requester.kind === "agent" ? await ctx.db.select().from(agents).where(eq(agents.userId, r.userId)) : [];
    const token = ag ? await agentAccessToken(ctx, ag) : await personWorkflowToken(ctx, r.userId, r.orgId ?? t.orgId);
    const edge = ctx.env.HERMES_EDGE_URL.replace(/\/$/, "");
    const res = await ctx.fetch(`${edge}/u/hermes-cloud/swarm/runs/${encodeURIComponent(r.runId)}/inbox`, {
      method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json", "idempotency-key": `swarm-reply:${t.id}` },
      body: JSON.stringify(inboxBody(t, { id: teammate?.id ?? t.agentId, name: teammate?.name ?? "Your teammate" }, r)), signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) throw new Error(`inbox ${res.status}`);
    await mark({ status: "sent" });
    await writeAudit(ctx.db, { userId: r.userId, orgId: t.orgId, actor: "system:swarm", action: "swarm.teammate.reply", target: t.id, meta: { runId: r.runId, memberId: r.memberId, status: t.status, attempts } });
    return "sent";
  } catch (err) {
    if (isCapacity(err)) {
      // No room to start the asker's Vixi right now: wait (not an attempt), up to a time budget from when the task ended.
      const since = t.finishedAt?.getTime() ?? ctx.clock.now();
      if (ctx.clock.now() - since < SWARM_REPLY_CAPACITY_BUDGET_MS) {
        await mark({ status: "retry", attempts: attempts - 1, error: "waiting for capacity" });
        return "retry";
      }
      await mark({ status: "failed", error: "no capacity to start the asking Vixi" });
      await writeAudit(ctx.db, { userId: r.userId, orgId: t.orgId, actor: "system:swarm", action: "swarm.teammate.reply_failed", target: t.id, meta: { runId: r.runId, memberId: r.memberId, error: "capacity", attempts } });
      return "failed";
    }
    const msg = String(err instanceof Error ? err.message : err).slice(0, 200);
    const failed = attempts >= SWARM_REPLY_MAX_ATTEMPTS;
    await mark({ status: failed ? "failed" : "retry", error: msg });
    if (failed) await writeAudit(ctx.db, { userId: r.userId, orgId: t.orgId, actor: "system:swarm", action: "swarm.teammate.reply_failed", target: t.id, meta: { runId: r.runId, memberId: r.memberId, error: msg, attempts } });
    ctx.log.warn({ taskId, err: msg, attempts }, "swarm reply delivery failed");
    return failed ? "failed" : "retry";
  }
}

/** Minutely backstop: replies that failed to send (instance asleep, edge hiccup) or whose sender died. */
export async function retrySwarmReplies(ctx: Ctx, limit = 50): Promise<number> {
  const staleIso = new Date(ctx.clock.now() - SENDING_STALE_MS).toISOString();
  const nowIso = new Date(ctx.clock.now()).toISOString();
  const rows = await ctx.db.select({ id: agentTasks.id, result: agentTasks.result }).from(agentTasks).where(and(
    sql`${agentTasks.status} in ('done', 'failed', 'cancelled')`, sql`${agentTasks.input} ? 'replyTo'`,
    sql`(${agentTasks.result}->'swarmReply'->>'status' = 'retry' or (${agentTasks.result}->'swarmReply'->>'status' = 'sending' and ${agentTasks.result}->'swarmReply'->>'at' < ${staleIso})
      or (${agentTasks.result}->'swarmReply' is null and ${agentTasks.finishedAt} < now() - interval '1 minute'))`,
    // Backoff in SQL, not after the LIMIT: rows still waiting must not fill the page and starve the ones that are due.
    sql`(${agentTasks.result}->'swarmReply'->>'status' is distinct from 'retry' or ${agentTasks.result}->'swarmReply'->>'at' is null
      or (${agentTasks.result}->'swarmReply'->>'at')::timestamptz + make_interval(mins => least(power(2, greatest(coalesce((${agentTasks.result}->'swarmReply'->>'attempts')::int, 1) - 1, 0)), 15)::int) <= ${nowIso}::timestamptz)`,
  )).limit(limit);
  // Back off per row (1, 2, 4, 8, then every 15 minutes), and send a few at a time (each send can take up to 30 s).
  const due = rows.filter((r) => {
    const sr = (r.result as { swarmReply?: { status?: string; attempts?: number; at?: string } } | null)?.swarmReply;
    if (sr?.status !== "retry" || !sr.at) return true;
    return ctx.clock.now() >= Date.parse(sr.at) + retryDelayMs(sr.attempts ?? 1);
  });
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(SWARM_REPLY_CONCURRENCY, due.length) }, async () => {
    while (next < due.length) {
      const id = due[next++]!.id;
      await deliverSwarmReply(ctx, id).catch((err) => ctx.log.warn({ taskId: id, err: String(err) }, "swarm reply sweep failed"));
    }
  }));
  return due.length;
}

/** Wires the reply listener; returns the unregister function. */
export function initSwarm(ctx: Ctx): () => void {
  return onTaskFinished(async (c, task) => {
    if (c !== ctx || !replyToOf(task)) return;
    await deliverSwarmReply(c, task.id);
  });
}

export const assertPersonCaller = async (ctx: Ctx, userId: string) => {
  const [u] = await ctx.db.select({ kind: users.kind }).from(users).where(eq(users.id, userId));
  if (u?.kind !== "person") throw forbidden("Only people can save workflows");
};
