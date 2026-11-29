// GET /v1/starters: the empty chat's personalised starters (services/starters.ts). Answers at once from the catalog;
// the model refresh runs in the background (`refreshing: true` → the client refetches once).
import type { FastifyInstance } from "fastify";
import type { Ctx } from "../context";
import type { AuthHooks } from "../lib/auth";
import { userAuth } from "../lib/auth";
import { getStarters } from "../services/starters";

export function starterRoutes(app: FastifyInstance, ctx: Ctx, hooks: AuthHooks) {
  app.get<{ Querystring: { locale?: string; tz?: string } }>("/v1/starters", {
    preHandler: hooks.requireUser, config: { rateLimit: { max: 60, timeWindow: "1 minute" } },
  }, async (req, reply) => {
    reply.header("cache-control", "no-store");
    return getStarters(ctx, userAuth(req).user.id, req.query ?? {});
  });
}
