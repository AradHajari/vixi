// Instance -> control endpoints for the Hermes Shopify tools (docs/SHOPIFY.md "Instance"). Auth: `Instance <token>`; the caller is the instance's user.
// The gateway never sees the instance token; the agent socket proxy (shopify_proxy.py) forwards here.
import { and, eq, isNull } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Ctx } from "../context";
import { shopifyAgentConnections, shopifyStores } from "../db/schema";
import type { AuthHooks } from "../lib/auth";
import { instanceAuth } from "../lib/auth";
import { invalid } from "../lib/errors";
import { parse } from "../lib/validate";
import { isConnected } from "../services/shopify/agents";
import { ShopifyError } from "../services/shopify/errors";
import { bindingFor, storeStatusLines } from "../services/shopify/stores";
import { callShopifyTool, SHOPIFY_TOOLS_HERMES } from "../services/shopify/tools";
import { AGENT_LABELS } from "@hermes/protocol";

const HERMES_TOOLS = new Set(SHOPIFY_TOOLS_HERMES.map((t) => t.name));

export function internalShopifyRoutes(app: FastifyInstance, ctx: Ctx, hooks: AuthHooks) {
  const inst = { preHandler: hooks.requireInstance, config: { rateLimit: { max: 600, timeWindow: "1 minute" } } };

  app.post("/internal/shopify/tool", inst, async (req, reply) => {
    reply.header("cache-control", "no-store");
    const b = parse(z.object({
      tool: z.string().min(1).max(80), args: z.record(z.string(), z.unknown()).default({}), sessionId: z.string().max(200).optional(),
    }), req.body);
    if (!HERMES_TOOLS.has(b.tool)) throw invalid(`Unknown tool: ${b.tool}`);
    const { shop, ...args } = b.args;
    let binding;
    try { binding = await bindingFor(ctx, instanceAuth(req).userId, typeof shop === "string" && shop ? { shop } : {}); }
    catch (e) {
      if (e instanceof ShopifyError) {
        const data = { ok: false, error: { code: e.code, message: e.message } };
        return { content: [{ type: "text", text: JSON.stringify(data) }], structuredContent: data, isError: true };
      }
      throw e;
    }
    return callShopifyTool(ctx, binding, { kind: "hermes", label: "Vixi" }, b.tool, args);
  });

  app.get("/internal/shopify/status", inst, async (req, reply) => {
    reply.header("cache-control", "no-store");
    const userId = instanceAuth(req).userId;
    const stores = await storeStatusLines(ctx, userId);
    const rows = await ctx.db.select({ c: shopifyAgentConnections }).from(shopifyAgentConnections)
      .innerJoin(shopifyStores, eq(shopifyStores.id, shopifyAgentConnections.storeId))
      .where(and(eq(shopifyAgentConnections.userId, userId), isNull(shopifyAgentConnections.revokedAt)));
    const now = ctx.clock.now();
    const agents = rows.map(({ c }) => ({ kind: c.kind, label: c.label || AGENT_LABELS[c.kind], connected: isConnected(c, now) }));
    return { stores, agents };
  });
}
