// AI teammates API (CONTRACT §2 "Agents"): CRUD, stages, tasks, shadow proposals, scorecard, delegations, templates.
import { CreateAgentBody, CreateTaskBody, DelegationBody, hasPermission, KITS, PatchAgentBody, StageBody, TASK_STATUSES } from "@hermes/protocol";
import { eq } from "drizzle-orm";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import type { Ctx } from "../context";
import { orgs } from "../db/schema";
import type { AuthHooks } from "../lib/auth";
import { userAuth, orgAuth } from "../lib/auth";
import { forbidden, notFound } from "../lib/errors";
import { parse } from "../lib/validate";
import { enforceDlp } from "../services/dlp";
import {
  agentOut, forViewer, createAgent, createDelegation, createTask, decideProposal, getAgent, listAgents, listDelegations, listTasks, patchAgent,
  retireAgent, revokeDelegation, scorecard, setStage, taskDto, type AgentCaller,
} from "../services/agents";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const pathId = (s: string, what: string) => { if (!UUID.test(s)) throw notFound(`${what} not found`); return s; };
export const callerOf = (req: FastifyRequest): AgentCaller => ({ userId: userAuth(req).user.id, deviceId: userAuth(req).deviceId, orgId: orgAuth(req).org.id, role: orgAuth(req).role });

/** A teammate's tasks (inputs from other people's email, proposals, results) are for its owner, people who manage teammates and auditors. */
function seesWork(c: AgentCaller, a: { ownerId: string }) {
  if (a.ownerId === c.userId || hasPermission(c.role, "agents.manage") || hasPermission(c.role, "audit.read")) return;
  throw forbidden("Only this teammate's owner and organization admins can see its tasks");
}

export function agentRoutes(app: FastifyInstance, ctx: Ctx, hooks: AuthHooks) {
  const member = { preHandler: hooks.requireOrg };
  const assign = { preHandler: hooks.requirePermission("agents.create") }; // viewers and guests can read teammates, not hand them work
  const perm = (p: string) => ({ preHandler: hooks.requirePermission(p) });
  type P = { Params: { id: string } };

  app.get("/v1/agents/templates", member, async () => ({ templates: KITS }));

  app.get("/v1/agents", member, async (req) => ({ agents: (await listAgents(ctx, orgAuth(req).org.id)).map((d) => forViewer(callerOf(req), d)) }));
  app.post("/v1/agents", perm("agents.create"), async (req, reply) => {
    const a = await createAgent(ctx, callerOf(req), parse(CreateAgentBody, req.body));
    return reply.status(201).send(await agentOut(ctx, a));
  });
  app.get<P>("/v1/agents/:id", member, async (req) => forViewer(callerOf(req), await agentOut(ctx, await getAgent(ctx, orgAuth(req).org.id, pathId(req.params.id, "Teammate")))));
  app.patch<P>("/v1/agents/:id", member, async (req) => {
    const a = await getAgent(ctx, orgAuth(req).org.id, pathId(req.params.id, "Teammate"));
    return agentOut(ctx, await patchAgent(ctx, callerOf(req), a, parse(PatchAgentBody, req.body)));
  });
  app.delete<P>("/v1/agents/:id", member, async (req, reply) => {
    const a = await getAgent(ctx, orgAuth(req).org.id, pathId(req.params.id, "Teammate"));
    await retireAgent(ctx, callerOf(req), a);
    return reply.status(204).send();
  });
  app.post<P>("/v1/agents/:id/stage", member, async (req) => {
    const a = await getAgent(ctx, orgAuth(req).org.id, pathId(req.params.id, "Teammate"));
    return agentOut(ctx, await setStage(ctx, callerOf(req), a, parse(StageBody, req.body)));
  });

  // ---- tasks
  app.post<P>("/v1/agents/:id/tasks", assign, async (req, reply) => {
    const a = await getAgent(ctx, orgAuth(req).org.id, pathId(req.params.id, "Teammate"));
    const b = parse(CreateTaskBody, req.body);
    // A task may act on behalf of its requester only (their delegation to this teammate decides what it may do).
    if (b.input.onBehalfOf !== undefined && b.input.onBehalfOf !== userAuth(req).user.id) throw forbidden("A task can only act on your own behalf");
    const dlp = await enforceDlp(ctx.db, { orgId: a.orgId, userId: userAuth(req).user.id, actor: `device:${userAuth(req).deviceId}`, target: a.userId, where: "agent.task" }, { title: b.title, input: b.input });
    const t = await createTask(ctx, a, { title: dlp.title, input: dlp.input, source: b.source, requestedBy: userAuth(req).user.id, actor: `device:${userAuth(req).deviceId}` });
    return reply.status(201).send(taskDto(t));
  });
  app.get<P & { Querystring: Record<string, string> }>("/v1/agents/:id/tasks", member, async (req) => {
    const a = await getAgent(ctx, orgAuth(req).org.id, pathId(req.params.id, "Teammate"));
    seesWork(callerOf(req), a);
    const q = parse(z.object({ status: z.enum(TASK_STATUSES).optional(), proposals: z.enum(["true", "false"]).optional(), limit: z.coerce.number().int().min(1).max(500).optional() }), req.query);
    return { tasks: await listTasks(ctx, a, { status: q.status, proposals: q.proposals === undefined ? undefined : q.proposals === "true", limit: q.limit }) };
  });
  for (const verb of ["accept", "reject"] as const) {
    app.post<{ Params: { id: string; taskId: string } }>(`/v1/agents/:id/tasks/:taskId/${verb}`, member, async (req) => {
      const a = await getAgent(ctx, orgAuth(req).org.id, pathId(req.params.id, "Teammate"));
      // accept: `execute` true = "accept & do it" (runs once), false = "accept as correct" (grade only). Default: run
      // for supervised/autonomous teammates, grade only in shadow.
      const b = parse(z.object({ note: z.string().max(1000).optional(), execute: z.boolean().optional() }), req.body);
      return decideProposal(ctx, callerOf(req), a, pathId(req.params.taskId, "Proposal"), verb === "accept", b.note, verb === "accept" ? b.execute : false);
    });
  }
  app.get<P>("/v1/agents/:id/scorecard", member, async (req) => {
    const a = await getAgent(ctx, orgAuth(req).org.id, pathId(req.params.id, "Teammate"));
    seesWork(callerOf(req), a);
    const [o] = await ctx.db.select().from(orgs).where(eq(orgs.id, a.orgId));
    return scorecard(ctx, a, o!);
  });

  // ---- delegations
  app.get<{ Querystring: { agentId?: string } }>("/v1/delegations", member, async (req) =>
    ({ delegations: await listDelegations(ctx, callerOf(req), req.query.agentId ? pathId(req.query.agentId, "Teammate") : undefined) }));
  app.post("/v1/delegations", member, async (req, reply) => {
    if (userAuth(req).user.kind !== "person") throw notFound("Route not found");
    return reply.status(201).send(await createDelegation(ctx, callerOf(req), parse(DelegationBody, req.body)));
  });
  app.delete<P>("/v1/delegations/:id", member, async (req, reply) => {
    await revokeDelegation(ctx, callerOf(req), pathId(req.params.id, "Delegation"));
    return reply.status(204).send();
  });
}
