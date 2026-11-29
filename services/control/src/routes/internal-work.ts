// Instance → control endpoints for Vixi AI for Work (CONTRACT §2 "Internal", §6), matching the python plugin
// (hermes_plugin/policy.py, work.py via work_proxy.py). Auth: `Instance <token>`; the caller is the instance's user.
// GET /internal/org/context is owned by the knowledge build (E1); services/agents.ts agentContext() feeds its `agent`.
import { EvaluateBody, RunRef, TASK_STATUSES } from "@hermes/protocol";
import { and, eq, ilike, ne, or, sql } from "drizzle-orm";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import type { Ctx } from "../context";
import { agents, agentTasks, memberships, users } from "../db/schema";
import type { AuthHooks } from "../lib/auth";
import { instanceAuth } from "../lib/auth";
import { conflict, forbidden, notFound } from "../lib/errors";
import { activeMembership } from "../lib/org";
import { parse } from "../lib/validate";
import { consumeExecution, createTask, emitTaskFinished, executionForRun, finishTaskFromReport, recordProposal, reportToOwner, taskForRun, type AgentRow } from "../services/agents";
import { approvalStatusFor, createApproval } from "../services/approvals";
import { writeAudit } from "../services/audit";
import { auditDlp } from "../services/dlp";
import { notifyUser, workUrl } from "../services/notify";
import { evaluateFor } from "../services/policy";

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Instance-reported audit actions keep their name under these prefixes; anything else is namespaced `instance.*`. */
const INSTANCE_ACTIONS = /^(run|tool|browser|dlp|retrieval)\.[a-z0-9_.]{1,60}$/;

export function internalWorkRoutes(app: FastifyInstance, ctx: Ctx, hooks: AuthHooks) {
  const inst = { preHandler: hooks.requireInstance };
  const uid = (req: FastifyRequest) => instanceAuth(req).userId;
  const actor = (req: FastifyRequest) => `instance:${instanceAuth(req).id}`;

  async function orgOf(req: FastifyRequest) {
    const m = await activeMembership(ctx.db, uid(req));
    if (!m) throw forbidden("Not in an organization");
    return m;
  }
  async function selfAgent(req: FastifyRequest): Promise<AgentRow> {
    const [a] = await ctx.db.select().from(agents).where(eq(agents.userId, uid(req)));
    if (!a) throw forbidden("Only AI teammates can do this");
    return a;
  }

  // ---- policy
  app.post("/internal/policy/evaluate", { preHandler: hooks.requireInstance, config: { rateLimit: { max: 600, timeWindow: "1 minute" } } }, async (req, reply) => {
    reply.header("cache-control", "no-store");
    const b = parse(EvaluateBody, req.body);
    const userId = uid(req);
    // Replay of an accepted proposal: the one-time token is consumed here and the stored (full) args are evaluated.
    const ex = b.context.execution ? await consumeExecution(ctx, userId, b.context.runRef as { sessionId?: string }, b.tool, b.context.execution) : null;
    const d = await evaluateFor(ctx, userId, ex ? { ...b, args: ex.args } : b, { proposalAccepted: !!ex });
    let approvalId: string | undefined;
    if (d.decision === "approve" && d.orgId && !d.userModeOnly) {
      const a = await createApproval(ctx, {
        orgId: d.orgId, requesterId: userId, onBehalfOf: d.onBehalfOf, runRef: b.context.runRef as Record<string, unknown>, tool: b.tool,
        argsPreview: b.args, risk: d.risk, tainted: d.tainted, reason: d.reason, requiresPasskey: d.requiresPasskey, ttlHours: d.ttlHours,
      });
      approvalId = a.id;
    }
    if (d.orgId && (d.decision !== "allow" || !d.profile.readOnly)) {
      await writeAudit(ctx.db, {
        userId, orgId: d.orgId, actor: actor(req), action: `policy.${d.decision}`, target: b.tool, onBehalfOf: d.onBehalfOf,
        meta: { risk: d.risk, reason: d.reason, tainted: d.tainted, taintReasons: b.context.taintReasons.slice(0, 5), runRef: b.context.runRef, approvalId: approvalId ?? null, taskId: d.taskId, floor: d.floor, ...(ex ? { proposalId: ex.proposalId } : {}) },
      });
    }
    if (d.orgId && d.dlp?.findings.length) {
      await auditDlp(ctx.db, d.dlp, { orgId: d.orgId, userId, actor: actor(req), target: b.tool, onBehalfOf: d.onBehalfOf, where: "tool", decision: d.decision });
    }
    const dlp = d.dlp?.findings.length ? { action: d.dlp.action, findings: d.dlp.findings.map((f) => ({ kind: f.kind, count: f.count })) } : undefined;
    return { decision: d.decision, reason: d.reason, risk: d.risk, ...(approvalId ? { approvalId } : {}), ...(d.userModeOnly ? { userModeOnly: true } : {}), ...(dlp ? { dlp } : {}), ...(ex ? { execution: { proposalId: ex.proposalId } } : {}) };
  });

  app.get<{ Params: { id: string } }>("/internal/policy/approvals/:id", inst, async (req, reply) => {
    reply.header("cache-control", "no-store");
    if (!UUID.test(req.params.id)) throw notFound("Approval not found");
    return approvalStatusFor(ctx, uid(req), req.params.id);
  });

  // ---- teammates
  app.post("/internal/agents/tasks", inst, async (req, reply) => {
    const b = parse(z.object({
      assignee: z.string().trim().min(1).max(200), title: z.string().trim().min(1).max(200),
      input: z.object({ details: z.string().max(8000).default(""), due: z.string().max(10).optional() }).passthrough().prefault({}),
      runRef: RunRef.default({}), tainted: z.boolean().default(false),
    }), req.body);
    const m = await orgOf(req);
    const me = uid(req);
    const q = b.assignee.toLowerCase();
    const isId = UUID.test(b.assignee);
    const ags = await ctx.db.select().from(agents).where(and(eq(agents.orgId, m.org.id), ne(agents.stage, "retired"),
      isId ? eq(agents.userId, b.assignee) : or(eq(sql`lower(${agents.mailbox})`, q), ilike(agents.name, b.assignee.replace(/[%_\\]/g, "\\$&")))));
    const people = ags.length ? [] : await ctx.db.select({ id: users.id, name: users.name, email: users.email }).from(memberships).innerJoin(users, eq(users.id, memberships.userId))
      .where(and(eq(memberships.orgId, m.org.id), eq(memberships.status, "active"), eq(users.kind, "person"),
        isId ? eq(users.id, b.assignee) : or(eq(sql`lower(${users.email})`, q), ilike(users.name, b.assignee.replace(/[%_\\]/g, "\\$&")))));
    const hits = ags.length ? ags.map((a) => ({ kind: "agent" as const, id: a.userId, name: a.name })) : people.map((p) => ({ kind: "person" as const, id: p.id, name: p.name }));
    if (!hits.length) throw notFound(`No teammate or person called "${b.assignee}" in your organization`);
    if (hits.length > 1) throw conflict(`"${b.assignee}" matches ${hits.length} people: ${hits.slice(0, 5).map((h) => h.name).join(", ")}. Use their email.`);
    const target = hits[0]!;
    if (target.id === me) throw conflict("You can't assign a task to yourself");
    const [caller] = await ctx.db.select({ kind: users.kind, name: users.name }).from(users).where(eq(users.id, me));
    // A task inherits taint (and the on-behalf-of person) from the run that created it.
    let onBehalfOf: string | undefined;
    if (caller?.kind === "agent") {
      const parent = await taskForRun(ctx, me, b.runRef as { sessionId?: string });
      const ob = (parent?.input as { onBehalfOf?: unknown } | undefined)?.onBehalfOf;
      if (typeof ob === "string") onBehalfOf = ob;
    }
    const { onBehalfOf: _ignored, ...given } = b.input as Record<string, unknown>;
    const input = { ...given, runRef: b.runRef, ...(b.tainted ? { tainted: true } : {}), ...(onBehalfOf ? { onBehalfOf } : {}) };
    if (target.kind === "agent") {
      const a = ags[0]!;
      const t = await createTask(ctx, a, { title: b.title, input, source: caller?.kind === "agent" ? "agent" : "web", requestedBy: me, actor: actor(req) });
      return reply.status(201).send({ id: t.id, status: t.status, assignee: target });
    }
    await writeAudit(ctx.db, { userId: me, orgId: m.org.id, actor: actor(req), action: "task.assign_person", target: target.id, meta: { title: b.title, tainted: b.tainted } });
    await ctx.events.event(target.id, "run_done", { kind: "task_assigned", from: me, title: b.title, details: b.input.details, due: b.input.due ?? null });
    await notifyUser(ctx, target.id, {
      kind: "task_assigned", subject: `${caller?.name ?? "A teammate"} asked you: ${b.title}`,
      text: `${b.input.details || b.title}${b.input.due ? `\n\nDue: ${b.input.due}` : ""}`, url: workUrl(ctx, ""),
    });
    return reply.status(201).send({ id: null, status: "notified", assignee: target });
  });

  app.post("/internal/agents/report", inst, async (req) => {
    const b = parse(z.object({
      summary: z.string().trim().min(1).max(2000), details: z.string().max(8000).default(""),
      status: z.enum(["done", "blocked", "needs_review", "info"]).default("info"), runRef: RunRef.default({}),
      tainted: z.boolean().default(false), taintReasons: z.array(z.string().max(300)).max(20).default([]),
      // A workflow step's structured result (the fields its task asks for).
      result: z.record(z.string(), z.unknown()).optional().refine((v) => !v || JSON.stringify(v).length <= 64_000, "result must be under 64 KB"),
    }), req.body);
    // Accept both {reply} and {output: {reply}} (models copy the task-update shape).
    const output = b.result ? (isObj(b.result.output) ? b.result.output : b.result) : null;
    const [a] = await ctx.db.select().from(agents).where(eq(agents.userId, uid(req)));
    if (!a) return reportOwnTask(req, b.status, b.summary, output, b.runRef);
    return reportToOwner(ctx, a, { ...b, output, runRef: b.runRef as Record<string, unknown> });
  });

  /** A person's own Vixi finishing a workflow step delivered to it (the only report a person's instance makes). */
  async function reportOwnTask(req: FastifyRequest, status: "done" | "blocked" | "needs_review" | "info", summary: string, output: Record<string, unknown> | null, runRef: { sessionId?: string | null }) {
    const userId = uid(req);
    const t = await taskForRun(ctx, userId, { sessionId: runRef.sessionId ?? undefined });
    if (!t) throw forbidden("Only AI teammates can do this");
    if (await finishTaskFromReport(ctx, t, { status, summary, output })) {
      await writeAudit(ctx.db, { userId, orgId: t.orgId, actor: actor(req), action: "agent.report", target: t.id, meta: { status, personal: true, summary: summary.slice(0, 500) } });
    }
    return { delivered: false, email: false, taskId: t.id };
  }

  app.post("/internal/agents/propose", inst, async (req, reply) => {
    const b = parse(z.object({
      action: z.string().trim().min(1).max(120), args: z.record(z.string(), z.unknown()).default({}), reason: z.string().max(1000).default(""),
      runRef: RunRef.default({}), tainted: z.boolean().default(false),
      // The exact args for a replay on acceptance (absent when they hold secrets) and their canonical sha256.
      exec: z.record(z.string(), z.unknown()).nullable().optional().refine((v) => !v || JSON.stringify(v).length <= 64_000, "exec too large"),
      argsHash: z.string().regex(/^[0-9a-f]{64}$/).nullable().optional(),
    }), req.body);
    const a = await selfAgent(req);
    if (a.stage === "paused" || a.stage === "retired") throw forbidden(`This teammate is ${a.stage}`);
    const t = await recordProposal(ctx, a, { ...b, runRef: b.runRef as Record<string, unknown>, exec: b.exec ?? null, argsHash: b.argsHash ?? null });
    return reply.status(201).send({ id: t.id, status: "proposed" });
  });

  // The run's pending proposal execution (the plugin asks once per run before a non-read call).
  app.post("/internal/agents/execution", inst, async (req) => {
    const b = parse(z.object({ runRef: RunRef.default({}) }), req.body);
    const ex = await executionForRun(ctx, uid(req), b.runRef as { sessionId?: string });
    return { execution: ex ? { proposalId: ex.proposalId, tool: ex.tool, args: ex.args, argsHash: ex.argsHash, token: ex.token } : null };
  });

  app.post("/internal/agents/task-update", inst, async (req) => {
    const b = parse(z.object({
      taskId: z.string().uuid().optional(), runRef: RunRef.optional(), status: z.enum(TASK_STATUSES).optional(),
      result: z.record(z.string(), z.unknown()).optional(), costCents: z.number().int().min(0).max(10_000_000).optional(),
    }), req.body);
    // Teammates update their tasks; a person's instance only the workflow steps delivered to it.
    const me = uid(req);
    const [t] = b.taskId
      ? await ctx.db.select().from(agentTasks).where(and(eq(agentTasks.id, b.taskId), eq(agentTasks.agentId, me)))
      : [await taskForRun(ctx, me, b.runRef as { sessionId?: string } | undefined)];
    if (!t) {
      const [isAgent] = await ctx.db.select({ id: agents.userId }).from(agents).where(eq(agents.userId, me));
      if (!isAgent) throw forbidden("Only AI teammates can do this");
      throw notFound("Task not found");
    }
    const a = { userId: me, orgId: t.orgId };
    const terminal = b.status && ["done", "failed", "cancelled"].includes(b.status);
    await ctx.db.update(agentTasks).set({
      ...(b.status ? { status: b.status } : {}), ...(terminal ? { finishedAt: new Date(ctx.clock.now()) } : {}),
      ...(b.result ? { result: { ...(t.result ?? {}), ...b.result } } : {}), ...(b.costCents !== undefined ? { costCents: t.costCents + b.costCents } : {}),
    }).where(eq(agentTasks.id, t.id));
    await writeAudit(ctx.db, { userId: a.userId, orgId: a.orgId, actor: actor(req), action: "agent.task.update", target: t.id, meta: { status: b.status ?? null, costCents: b.costCents ?? null } });
    if (terminal && !["done", "failed", "cancelled"].includes(t.status)) await emitTaskFinished(ctx, t.id);
    return { id: t.id, status: b.status ?? t.status };
  });

  // ---- audit
  app.post("/internal/audit/event", inst, async (req, reply) => {
    const b = parse(z.object({
      action: z.string().trim().min(1).max(80).regex(/^[a-z][a-z0-9_.]*$/), runRef: RunRef.default({}), detail: z.record(z.string(), z.unknown()).default({}),
    }), req.body);
    const userId = uid(req);
    const m = await activeMembership(ctx.db, userId);
    const action = INSTANCE_ACTIONS.test(b.action) ? b.action : `instance.${b.action}`;
    const detail = JSON.stringify(b.detail).length > 8000 ? { truncated: true } : b.detail;
    await writeAudit(ctx.db, { userId, orgId: m?.org.id ?? null, actor: actor(req), action, target: (b.runRef.sessionId as string | null | undefined) ?? null, meta: { runRef: b.runRef, detail } });
    if (action === "run.tainted" && b.runRef.sessionId) {
      await ctx.db.update(agentTasks).set({ input: sql`${agentTasks.input} || '{"tainted":true}'::jsonb` })
        .where(and(eq(agentTasks.agentId, userId), eq(agentTasks.sessionId, String(b.runRef.sessionId))));
    }
    return reply.status(204).send();
  });
}
