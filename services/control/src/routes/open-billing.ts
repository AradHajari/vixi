// The read-only part of the billing API that clients always call, for servers without billing (self-hosted, or a build
// without the billing module). Subscribing, invoices and store purchases don't exist there.
import type { FastifyInstance } from "fastify";
import type { Ctx } from "../context";
import { type AuthHooks, userAuth } from "../lib/auth";
import { openBillingView } from "../services/open-billing";
import { usageReport } from "../services/usage-report";

export function openBillingRoutes(app: FastifyInstance, ctx: Ctx, hooks: AuthHooks) {
  const auth = { preHandler: hooks.requireUser };
  app.get("/v1/billing", auth, async (req) => openBillingView(ctx, userAuth(req).user.id));
  app.get<{ Querystring: { days?: string } }>("/v1/billing/usage", { ...auth, config: { rateLimit: { max: 30, timeWindow: "1 minute" } } }, async (req) =>
    usageReport(ctx, userAuth(req).user.id, Math.min(90, Math.max(1, Math.trunc(Number(req.query.days) || 30)))));
}
