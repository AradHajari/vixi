// /v1/coding/agents* and /v1/coding/usage (Settings -> Coding agents; contract qa-archive/software-factory/SETTINGS-AGENTS-API.md).
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import type { Ctx } from "../context";
import type { AuthHooks } from "../lib/auth";
import { userAuth } from "../lib/auth";
import { HttpError } from "../lib/errors";
import { parse } from "../lib/validate";
import * as ca from "../services/coding-agents";

const CHECK_WAIT_MS = 45_000;
export function codingAgentRoutes(app: FastifyInstance, ctx: Ctx, hooks: AuthHooks) {
  const user = { preHandler: hooks.requireUser };
  const uid = (req: FastifyRequest) => userAuth(req).user.id;
  const agent = (req: FastifyRequest) => parse(ca.AgentParam, (req.params as { id: string }).id);

  app.get("/v1/coding/agents", user, async (req, reply) => { reply.header("cache-control", "no-store"); return { agents: await ca.listAgents(ctx, uid(req)) }; });
  app.patch("/v1/coding/agents/:id", user, async (req) => { await ca.setEnabled(ctx, uid(req), agent(req), parse(z.object({ enabled: z.boolean() }), req.body).enabled); return {}; });
  app.post("/v1/coding/agents/:id/connect", user, async (req) => { await ca.queue(ctx, uid(req), agent(req), "connect"); return { started: true }; });
  app.post("/v1/coding/agents/:id/check", user, async (req) => {
    const id = await ca.queue(ctx, uid(req), agent(req), "check");
    const r = await ca.awaitResult(ctx, uid(req), id, CHECK_WAIT_MS);
    return r ?? { ok: false, ms: null, message: "Your computer didn’t answer. Make sure the Vixi app is open on it, then press Test again." };
  });
  // A key never goes through control: it is stored by the Vixi app on the computer (Keychain) and only ever used there.
  const noKey = async () => { throw new HttpError(409, "conflict", "Open the Vixi desktop app on your computer and add the key in Settings > Coding agents, so the key never leaves it.", {}); };
  app.put("/v1/coding/agents/:id/key", user, noKey);
  app.delete("/v1/coding/agents/:id/key", user, noKey);
  app.get("/v1/coding/usage", user, async (req, reply) => { reply.header("cache-control", "no-store"); return { agents: await ca.usage(ctx, uid(req)) }; });

  // The computer's side: the Vixi app/node reports what it found and polls for requests (user token of that computer).
  app.put("/v1/coding/report", user, async (req) => { await ca.report(ctx, uid(req), parse(ca.ReportBody, req.body)); return {}; });
  app.get("/v1/coding/requests", user, async (req, reply) => { reply.header("cache-control", "no-store"); return { requests: await ca.pending(ctx, uid(req)) }; });
  app.post<{ Params: { id: string } }>("/v1/coding/requests/:id/done", user, async (req) => { await ca.finish(ctx, uid(req), parse(z.string().uuid(), req.params.id), parse(ca.DoneBody, req.body)); return {}; });
}
