// E1.8 MCP server per org (CONTRACT §7 "MCP server"): `POST /mcp/:orgSlug`, streamable HTTP transport answering with
// plain JSON (no server-initiated stream, so GET is 405), JSON-RPC 2.0: initialize, ping, tools/list, tools/call.
// Bearer = the caller's Vixi AI access token; tools are `search` and `answer` only, under the same two-key rule as the
// app, and every call is audited. Hand-written (the official SDK's transport wants raw Node streams, not Fastify).
import { hasPermission } from "@hermes/protocol";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import type { Ctx } from "../context";
import type { AuthHooks } from "../lib/auth";
import { userAuth, orgAuth } from "../lib/auth";
import { conflict, HttpError, notFound } from "../lib/errors";
import { writeAudit } from "../services/audit";
import { requirePrincipal } from "../services/knowledge/acl";
import { answer } from "../services/knowledge/answer";
import { search } from "../services/knowledge/search";
import { orgKilled } from "../services/policy";

export const MCP_PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];
const SpaceIds = z.array(z.string().uuid()).max(50).optional();
const SearchArgs = z.object({ query: z.string().trim().min(1).max(1000), limit: z.number().int().min(1).max(25).optional(), spaceIds: SpaceIds });
const AnswerArgs = z.object({ question: z.string().trim().min(1).max(2000), spaceIds: SpaceIds });

export const MCP_TOOLS = [
  {
    name: "search", title: "Search company knowledge",
    description: "Search your company's documents, wikis and chats in the Vixi AI Spaces you can access. Returns sources with title, link, snippet, Space, owner, last update and classification. You only ever see what you're allowed to open.",
    inputSchema: { type: "object", properties: {
      query: { type: "string", description: "What to look for" },
      limit: { type: "integer", minimum: 1, maximum: 25 },
      spaceIds: { type: "array", items: { type: "string" }, description: "Optional Space ids to search in" },
    }, required: ["query"] },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: "answer", title: "Answer from company knowledge",
    description: "A cited answer from your company's knowledge (every claim marked [n] with its source), a confidence, and owners of relevant documents you can't open (ask them for access in Vixi AI).",
    inputSchema: { type: "object", properties: {
      question: { type: "string" },
      spaceIds: { type: "array", items: { type: "string" } },
    }, required: ["question"] },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
];

interface RpcMessage { jsonrpc?: unknown; id?: unknown; method?: unknown; params?: unknown }
const rpcError = (id: unknown, code: number, message: string) => ({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });
const hasId = (m: RpcMessage) => m && typeof m === "object" && "id" in m && (typeof m.id === "string" || typeof m.id === "number");

// One POST must not fan out into thousands of searches / LLM calls.
export const MAX_BATCH = 20;

export function mcpRoutes(app: FastifyInstance, ctx: Ctx, hooks: AuthHooks) {
  const auth = async (req: FastifyRequest<{ Params: { orgSlug: string } }>, reply: FastifyReply) => {
    try { await hooks.requireOrg(req, reply); } catch (e) {
      if (e instanceof HttpError && e.status === 401) reply.header("WWW-Authenticate", 'Bearer realm="vixi", error="invalid_token"');
      throw e;
    }
    if (orgAuth(req).org.slug !== req.params.orgSlug) throw notFound("Unknown organization");
    if (!hasPermission(orgAuth(req).role, "knowledge.ask")) throw new HttpError(403, "forbidden", "Your role can't use company knowledge");
  };

  app.get("/mcp/:orgSlug", async (_req, reply) => reply.status(405).header("allow", "POST").send({ error: { code: "invalid", message: "This MCP server answers POST requests (no event stream)" } }));
  app.delete("/mcp/:orgSlug", async (_req, reply) => reply.status(405).header("allow", "POST").send());

  app.post<{ Params: { orgSlug: string } }>("/mcp/:orgSlug", { preHandler: auth, config: { rateLimit: { max: ctx.env.KNOWLEDGE_RATE_LIMIT_MAX, timeWindow: "1 minute" } } }, async (req, reply) => {
    const parsed = z.union([z.array(z.unknown()), z.record(z.string(), z.unknown())]).safeParse(req.body);
    if (!parsed.success) return reply.status(400).send(rpcError(null, -32600, "Invalid request"));
    const body = parsed.data as RpcMessage | RpcMessage[];
    const batch = Array.isArray(body);
    const msgs = batch ? body : [body];
    if (!msgs.length) return reply.status(400).send(rpcError(null, -32600, "Empty batch"));
    if (msgs.length > MAX_BATCH) return reply.status(400).send(rpcError(null, -32600, `Batch too large (max ${MAX_BATCH})`));
    const p = await requirePrincipal(ctx.db, userAuth(req).user.id, orgAuth(req).org.id);
    const actor = `mcp:${userAuth(req).deviceId}`;

    async function handle(m: RpcMessage): Promise<object | null> {
      if (!m || typeof m !== "object" || m.jsonrpc !== "2.0" || typeof m.method !== "string") return rpcError(m?.id, -32600, "Invalid request");
      const notification = !hasId(m);
      const ok = (result: unknown) => (notification ? null : { jsonrpc: "2.0", id: m.id, result });
      const params = (m.params && typeof m.params === "object" ? m.params : {}) as Record<string, unknown>;
      switch (m.method) {
        case "initialize": {
          const asked = typeof params.protocolVersion === "string" ? params.protocolVersion : "";
          return ok({
            protocolVersion: MCP_PROTOCOL_VERSIONS.includes(asked) ? asked : MCP_PROTOCOL_VERSIONS[0],
            capabilities: { tools: { listChanged: false } },
            serverInfo: { name: "tavix-work", title: `Vixi AI for Work — ${orgAuth(req).org.name}`, version: ctx.env.VERSION },
            instructions: "Company knowledge from Vixi AI. Use `search` for sources and `answer` for a cited answer. Results only include what the signed-in person may open.",
          });
        }
        case "ping": return ok({});
        case "tools/list": return ok({ tools: MCP_TOOLS });
        case "tools/call": {
          const name = params.name;
          const args = (params.arguments ?? {}) as unknown;
          if (name !== "search" && name !== "answer") return notification ? null : rpcError(m.id, -32602, `Unknown tool: ${String(name)}`);
          await writeAudit(ctx.db, { userId: p.userId, orgId: p.orgId, actor, action: "knowledge.mcp.call", meta: { tool: name } });
          const schema = name === "search" ? SearchArgs : AnswerArgs;
          const parsed = schema.safeParse(args);
          if (!parsed.success) return notification ? null : rpcError(m.id, -32602, parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
          try {
            if (name === "search") {
              const a = parsed.data as z.infer<typeof SearchArgs>;
              const r = await search(ctx, { principals: [p], query: a.query, limit: a.limit, spaceIds: a.spaceIds, channel: "mcp", actor, action: "knowledge.mcp.search" });
              const text = r.results.length
                ? r.results.map((x, i) => `[${i + 1}] ${x.title} (${x.space}; ${x.owner ?? "unknown owner"}; ${x.updatedAt?.slice(0, 10) ?? "no date"}; ${x.classification})\n${x.url ?? ""}\n${x.snippet}`).join("\n\n")
                : "No matching sources you can access.";
              return ok({ content: [{ type: "text", text }], structuredContent: r, isError: false });
            }
            const a = parsed.data as z.infer<typeof AnswerArgs>;
            if (orgKilled(orgAuth(req).org.settings)) throw conflict("Vixi AI is paused for this organization right now");
            const r = await answer(ctx, { principals: [p], question: a.question, spaceIds: a.spaceIds, channel: "mcp", actor, orgName: orgAuth(req).org.name });
            const cites = r.citations.map((c) => `[${c.n}] ${c.title}${c.url ? ` — ${c.url}` : ""}`).join("\n");
            const hints = r.restrictedHints.map((h) => `A relevant document is owned by ${h.ownerName ?? "someone"} (id ${h.documentId}); request access in Vixi AI.`).join("\n");
            return ok({ content: [{ type: "text", text: [r.answer_md, cites, hints].filter(Boolean).join("\n\n") }], structuredContent: r, isError: false });
          } catch (e) {
            if (e instanceof HttpError) return ok({ content: [{ type: "text", text: e.message }], isError: true });
            throw e;
          }
        }
        default:
          if (m.method.startsWith("notifications/")) return null;
          return notification ? null : rpcError(m.id, -32601, `Method not found: ${m.method}`);
      }
    }

    const out = (await Promise.all(msgs.map(handle))).filter((x): x is object => x !== null);
    if (!out.length) return reply.status(202).send();
    reply.header("cache-control", "no-store");
    return reply.send(batch ? out : out[0]);
  });
}
