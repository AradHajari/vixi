// User API for external coding agents and delegated coding tasks (docs/SHOPIFY.md "User API"):
//   GET/POST /v1/shopify/stores/:id/agents, DELETE /v1/shopify/agents/:id, GET /v1/shopify/coding-tasks, POST /v1/shopify/coding-tasks/:id/cancel
import { AgentCreate } from "@hermes/protocol";
import type { FastifyInstance } from "fastify";
import type { Ctx } from "../context";
import type { AuthHooks } from "../lib/auth";
import { userAuth } from "../lib/auth";
import { notFound } from "../lib/errors";
import { schemaInvalid } from "../lib/validate";
import { createAgent, listAgents, revokeAgent } from "../services/shopify/agents";
import { cancelTask, listCodingTasks, sweepLostCodingTasks } from "../services/shopify/coding";

const UUID = /^[0-9a-f-]{36}$/i;
const idParam = (v: string, what: string) => { if (!UUID.test(v)) throw notFound(`Unknown ${what}`); return v; };

export function shopifyAgentRoutes(app: FastifyInstance, ctx: Ctx, hooks: AuthHooks) {
  const pre = { preHandler: hooks.requireUser };

  app.get<{ Params: { id: string } }>("/v1/shopify/stores/:id/agents", pre, async (req) => {
    const agents = await listAgents(ctx, userAuth(req).user.id, idParam(req.params.id, "store"));
    await sweepLostCodingTasks(ctx, { userId: userAuth(req).user.id });
    return agents;
  });

  app.post<{ Params: { id: string } }>("/v1/shopify/stores/:id/agents", { ...pre, config: { rateLimit: { max: 20, timeWindow: "1 hour" } } }, async (req, reply) => {
    const parsed = AgentCreate.safeParse(req.body);
    if (!parsed.success) throw schemaInvalid(parsed.error);
    const out = await createAgent(ctx, userAuth(req).user.id, idParam(req.params.id, "store"), parsed.data);
    reply.header("cache-control", "no-store");
    return reply.status(201).send(out);
  });

  app.delete<{ Params: { id: string } }>("/v1/shopify/agents/:id", pre, async (req, reply) => {
    await revokeAgent(ctx, userAuth(req).user.id, idParam(req.params.id, "agent"));
    return reply.status(204).send();
  });

  app.get<{ Querystring: { storeId?: string } }>("/v1/shopify/coding-tasks", pre, async (req) => {
    const storeId = req.query.storeId ? idParam(req.query.storeId, "store") : undefined;
    return listCodingTasks(ctx, userAuth(req).user.id, storeId);
  });

  app.post<{ Params: { id: string } }>("/v1/shopify/coding-tasks/:id/cancel", pre, async (req) => {
    const t = await cancelTask(ctx, userAuth(req).user.id, idParam(req.params.id, "task"));
    if (!t) throw notFound("Unknown task");
    return t;
  });
}
