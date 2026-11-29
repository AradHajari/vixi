import { z } from "zod";
// Shop-bound MCP server for the user's own coding agents (docs/SHOPIFY.md "Agent tokens and coding tasks"):
// `POST /mcp/shopify`, streamable HTTP answering plain JSON (GET/DELETE 405, no sessions), JSON-RPC 2.0.
// Bearer = an agent token (tvx_sa_…) that fixes the user and the store. Mirrors routes/mcp.ts for the protocol part.
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { Ctx } from "../context";
import { sha256 } from "../lib/crypto";
import { HttpError } from "../lib/errors";
import { type VerifiedAgent, touchAgent, verifyAgentToken } from "../services/shopify/agents";
import { ShopifyError } from "../services/shopify/errors";
import { bindingFor } from "../services/shopify/stores";
import { SHOPIFY_TOOLS_AGENT, callShopifyTool } from "../services/shopify/tools";
import type { ClientIdentity } from "../services/shopify/types";
import { MAX_BATCH, MCP_PROTOCOL_VERSIONS } from "./mcp";

export const SHOP_MCP_RATE_MAX = 300; // per token per minute
const WWW_AUTH = 'Bearer realm="tavix-shop", error="invalid_token"';
export const SHOP_MCP_INSTRUCTIONS =
  "Vixi AI Shop: your merchant's Shopify store. Reading is free; every change needs confirm_shop (the shop domain) and a short reason, and may wait for the merchant to approve it in the Vixi AI app. " +
  "Use coding_task_wait to receive coding work the merchant's Vixi AI assistant delegates to you.";

interface RpcMessage { jsonrpc?: unknown; id?: unknown; method?: unknown; params?: unknown }
const rpcError = (id: unknown, code: number, message: string) => ({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });
const hasId = (m: RpcMessage) => m && typeof m === "object" && "id" in m && (typeof m.id === "string" || typeof m.id === "number");

const bearerOf = (req: FastifyRequest): string | null => {
  const h = req.headers.authorization;
  if (!h) return null;
  const [s, ...rest] = h.split(" ");
  return s && s.toLowerCase() === "bearer" ? rest.join(" ").trim() || null : null;
};

const verified = new WeakMap<FastifyRequest, VerifiedAgent>();

export function mcpShopifyRoutes(app: FastifyInstance, ctx: Ctx) {
  const notPost = async (_req: FastifyRequest, reply: import("fastify").FastifyReply) =>
    reply.status(405).header("allow", "POST").send({ error: { code: "invalid", message: "This MCP server answers POST requests (no event stream)" } });
  app.get("/mcp/shopify", notPost);
  app.delete("/mcp/shopify", notPost);

  const auth = async (req: FastifyRequest, reply: import("fastify").FastifyReply) => {
    const v = await verifyAgentToken(ctx, bearerOf(req));
    if (!v) { reply.header("WWW-Authenticate", WWW_AUTH); throw new HttpError(401, "unauthorized", "Invalid or revoked agent token"); }
    verified.set(req, v);
  };

  app.post("/mcp/shopify", {
    preHandler: auth,
    config: { rateLimit: { max: SHOP_MCP_RATE_MAX, timeWindow: "1 minute", keyGenerator: (req: FastifyRequest) => { const t = bearerOf(req); return t ? `shopmcp:${sha256(t)}` : `shopmcp-ip:${req.ip}`; } } },
  }, async (req, reply) => {
    const { conn, store } = verified.get(req)!;
    const parsed = z.union([z.array(z.unknown()), z.record(z.string(), z.unknown())]).safeParse(req.body);
    if (!parsed.success) return reply.status(400).send(rpcError(null, -32600, "Invalid request"));
    const body = parsed.data as RpcMessage | RpcMessage[];
    const batch = Array.isArray(body);
    const msgs = batch ? body : [body];
    if (!msgs.length) return reply.status(400).send(rpcError(null, -32600, "Empty batch"));
    if (msgs.length > MAX_BATCH) return reply.status(400).send(rpcError(null, -32600, `Batch too large (max ${MAX_BATCH})`));
    const client: ClientIdentity = { kind: conn.kind, label: conn.label, agentConnectionId: conn.id };

    // Every authenticated request is a sign of life (throttled inside).
    const firstCall = msgs.find((m) => m && typeof m === "object" && m.method === "tools/call");
    const toolName = firstCall && typeof (firstCall.params as { name?: unknown } | undefined)?.name === "string" ? String((firstCall.params as { name: string }).name).slice(0, 80) : null;
    await touchAgent(ctx, conn.id, toolName);

    const text = (t: string) => ({ content: [{ type: "text", text: t }], isError: true });
    let bindingPromise: ReturnType<typeof bindingFor> | null = null;
    const getBinding = () => (bindingPromise ??= bindingFor(ctx, conn.userId, { storeId: conn.storeId }));

    async function handle(m: RpcMessage): Promise<object | null> {
      if (!m || typeof m !== "object" || m.jsonrpc !== "2.0" || typeof m.method !== "string") return rpcError((m as RpcMessage | null)?.id, -32600, "Invalid request");
      const notification = !hasId(m);
      const ok = (result: unknown) => (notification ? null : { jsonrpc: "2.0", id: m.id, result });
      const params = (m.params && typeof m.params === "object" ? m.params : {}) as Record<string, unknown>;
      switch (m.method) {
        case "initialize": {
          const asked = typeof params.protocolVersion === "string" ? params.protocolVersion : "";
          return ok({
            protocolVersion: MCP_PROTOCOL_VERSIONS.includes(asked) ? asked : MCP_PROTOCOL_VERSIONS[0],
            capabilities: { tools: { listChanged: false } },
            serverInfo: { name: "tavix-shop", title: `Vixi AI Shop (${store.shop})`, version: ctx.env.VERSION },
            instructions: SHOP_MCP_INSTRUCTIONS,
          });
        }
        case "ping": return ok({});
        case "tools/list": return ok({ tools: SHOPIFY_TOOLS_AGENT });
        case "tools/call": {
          const name = params.name;
          if (typeof name !== "string" || !SHOPIFY_TOOLS_AGENT.some((t) => t.name === name)) return notification ? null : rpcError(m.id, -32602, `Unknown tool: ${String(name)}`);
          const args = (params.arguments && typeof params.arguments === "object" && !Array.isArray(params.arguments) ? params.arguments : {}) as Record<string, unknown>;
          try {
            const binding = await getBinding();
            const r = await callShopifyTool(ctx, binding, client, name, args);
            return ok(r);
          } catch (e) {
            if (e instanceof ShopifyError || e instanceof HttpError) return ok(text(e.message));
            ctx.log.error({ err: String(e), tool: name }, "shop mcp tool failed");
            return ok(text("The store tool had a problem. Try again."));
          }
        }
        default:
          if (m.method.startsWith("notifications/")) return null;
          return notification ? null : rpcError(m.id, -32601, `Method not found: ${m.method}`);
      }
    }

    // Bound per-batch concurrency to 4 so a single request cannot fan out unboundedly against Shopify Admin API.
    const results = new Array<object | null>(msgs.length);
    let cursor = 0;
    const workers = Math.min(4, msgs.length);
    await Promise.all(Array.from({ length: workers }, async () => {
      while (cursor < msgs.length) {
        const idx = cursor++;
        results[idx] = await handle(msgs[idx]!);
      }
    }));
    const out = results.filter((x): x is object => x !== null);
    if (!out.length) return reply.status(202).send();
    reply.header("cache-control", "no-store");
    return reply.send(batch ? out : out[0]);
  });
}
