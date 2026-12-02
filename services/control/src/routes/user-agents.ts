// /v1/user-agents* and /v1/needs-you: the person's always-on agents (docs/AGENTS.md §3). Not the organization's AI
// teammates (/v1/agents, routes/agents.ts).
import { AgentWakeBody } from "@hermes/protocol";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Ctx } from "../context";
import type { AuthHooks } from "../lib/auth";
import { userAuth } from "../lib/auth";
import { parse } from "../lib/validate";
import * as agents from "../services/user-agents";
import { wireUserAgents } from "../services/user-agents/wire";

const ActivityQuery = z.object({ limit: z.coerce.number().int().min(1).max(200).optional() });
const USER = { actor: "user" as const };
type P = { Params: { id: string } };

export function userAgentRoutes(app: FastifyInstance, ctx: Ctx, hooks: AuthHooks) {
  wireUserAgents();
  const pre = { preHandler: hooks.requireUser };
  const uid = (req: { auth: { user: { id: string } } | null }) => userAuth(req).user.id;

  app.get("/v1/user-agents", pre, async (req) => ({ agents: await agents.listAgents(ctx, uid(req)) }));
  app.post("/v1/user-agents", pre, async (req, reply) => reply.status(201).send(await agents.createAgent(ctx, uid(req), req.body, USER)));
  app.get<P>("/v1/user-agents/:id", pre, async (req) => agents.agentDto(ctx, await agents.getAgent(ctx, uid(req), req.params.id)));
  app.patch<P>("/v1/user-agents/:id", pre, async (req) => agents.updateAgent(ctx, uid(req), req.params.id, req.body, USER));
  app.delete<P>("/v1/user-agents/:id", pre, async (req) => agents.deleteAgent(ctx, uid(req), req.params.id, USER));
  app.post<P>("/v1/user-agents/:id/pause", pre, async (req) => agents.pauseAgent(ctx, uid(req), req.params.id));
  app.post<P>("/v1/user-agents/:id/resume", pre, async (req) => agents.resumeAgent(ctx, uid(req), req.params.id));
  app.post<P>("/v1/user-agents/:id/run", pre, async (req, reply) => reply.status(202).send(await agents.wakeAgent(ctx, uid(req), req.params.id, { message: parse(AgentWakeBody, req.body).message, actor: "user" })));
  app.post<P>("/v1/user-agents/:id/stop", pre, async (req) => agents.stopAgent(ctx, uid(req), req.params.id));
  app.get<P>("/v1/user-agents/:id/activity", pre, async (req) => ({ activity: await agents.agentActivity(ctx, uid(req), req.params.id, parse(ActivityQuery, req.query).limit) }));
  app.get("/v1/needs-you", pre, async (req) => ({ items: await agents.needsYou(ctx, uid(req)) }));
}
