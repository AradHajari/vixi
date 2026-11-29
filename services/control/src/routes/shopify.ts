// Shopify Store Ops user API (docs/SHOPIFY.md "User API"). Agent tokens and coding tasks live in routes/shopify-agents.ts.
import {
  normalizeShopDomain, SHOPIFY_API_VERSION, SHOPIFY_DOMAINS, SHOPIFY_SCOPES, SHOPIFY_UNSUPPORTED, ShopifyStorePatch,
} from "@hermes/protocol";
import { withApprove } from "../lib/decision";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Ctx } from "../context";
import type { AuthHooks } from "../lib/auth";
import { userAuth } from "../lib/auth";
import { conflict, HttpError, invalid, notFound } from "../lib/errors";
import { parse } from "../lib/validate";
import { handleCallback, oauthConfigured, startInstall } from "../services/shopify/oauth";
import { decideApproval, listApprovals } from "../services/shopify/approvals";
import { ShopifyError } from "../services/shopify/errors";
import { storeOverview } from "../services/shopify/overview";
import { bindingFor, checkStore, connectWithToken, disconnectStore, listStores, patchStore } from "../services/shopify/stores";
import { findChangeById, listChanges, restoreChanges } from "../services/shopify/versions";

const UUID = /^[0-9a-f-]{36}$/i;
const idParam = (v: string, what: string) => { if (!UUID.test(v)) throw notFound(`Unknown ${what}`); return v; };

function closePage(title: string, ok: boolean) {
  const esc = title.replace(/[<>&"]/g, "");
  return `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${esc}</title>
<body style="font-family:system-ui;padding:32px;text-align:center"><h2>${esc}</h2><p>You can close this window.</p>
<script>try{window.opener&&window.opener.postMessage({type:"hermes-oauth",ok:${ok}},"*")}catch(e){};setTimeout(function(){window.close()},800)</script></body>`;
}

/** Engine errors on the HTTP API: the message is safe to show. */
function toHttp(e: unknown): never {
  if (e instanceof ShopifyError) {
    if (e.code === "NOT_CONNECTED" || e.code === "CHANGE_NOT_FOUND") throw notFound(e.message);
    if (e.code === "RESTORE_CONFLICT" || e.code === "ALREADY_RESTORED") throw conflict(e.message);
    throw invalid(e.message);
  }
  throw e;
}

export function shopifyRoutes(app: FastifyInstance, ctx: Ctx, hooks: AuthHooks) {
  const pre = { preHandler: hooks.requireUser };
  const limited = (max: number, window = "1 minute") => ({ preHandler: hooks.requireUser, config: { rateLimit: { max, timeWindow: window } } });
  const uid = (req: { auth?: { user: { id: string } } | null }) => userAuth(req).user.id;
  const actor = (req: { auth?: { deviceId: string } | null }) => `user:${userAuth(req).deviceId}`;

  async function binding(userId: string, storeId: string) {
    try { return await bindingFor(ctx, userId, { storeId: idParam(storeId, "store") }); } catch (e) { return toHttp(e); }
  }

  app.get("/v1/shopify/config", pre, async () => ({
    oauthConfigured: oauthConfigured(ctx), scopesTier: ctx.env.SHOPIFY_SCOPES_TIER, apiVersion: SHOPIFY_API_VERSION,
    requiredScopes: SHOPIFY_SCOPES[ctx.env.SHOPIFY_SCOPES_TIER], domains: SHOPIFY_DOMAINS, unsupported: SHOPIFY_UNSUPPORTED,
  }));

  app.get("/v1/shopify/stores", pre, async (req) => listStores(ctx, uid(req)));

  app.post("/v1/shopify/connect/start", limited(20), async (req) => {
    const b = parse(z.object({ shop: z.string().trim().min(1).max(200) }), req.body);
    return startInstall(ctx, uid(req), b.shop);
  });

  app.post("/v1/shopify/connect/token", limited(20), async (req, reply) => {
    const b = parse(z.object({ shop: z.string().trim().min(1).max(200), token: z.string().trim().min(8).max(500) }), req.body);
    const store = await connectWithToken(ctx, uid(req), b, actor(req));
    reply.header("cache-control", "no-store");
    return reply.status(201).send(store);
  });

  // Public redirect target of the install (the browser lands here; state + HMAC bind it to the user's flow).
  app.get("/v1/shopify/oauth/callback", { config: { rateLimit: { max: 60, timeWindow: "1 minute" } } }, async (req, reply) => {
    reply.type("text/html; charset=utf-8").header("cache-control", "no-store");
    const r = await handleCallback(ctx, (req.query ?? {}) as Record<string, unknown>);
    return r.ok ? reply.send(closePage("Shopify connected", true)) : reply.status(r.status).send(closePage(r.message, false));
  });

  app.post<{ Params: { id: string } }>("/v1/shopify/stores/:id/check", limited(30), async (req) => checkStore(ctx, uid(req), idParam(req.params.id, "store")));

  app.patch<{ Params: { id: string } }>("/v1/shopify/stores/:id", pre, async (req) => {
    const b = parse(ShopifyStorePatch, req.body);
    return patchStore(ctx, uid(req), idParam(req.params.id, "store"), b, actor(req));
  });

  app.delete<{ Params: { id: string } }>("/v1/shopify/stores/:id", pre, async (req, reply) => {
    await disconnectStore(ctx, uid(req), idParam(req.params.id, "store"), actor(req));
    return reply.status(204).send();
  });

  app.get<{ Params: { id: string } }>("/v1/shopify/stores/:id/overview", limited(30), async (req) => {
    const b = await binding(uid(req), req.params.id);
    return storeOverview(ctx, b);
  });

  app.get<{ Querystring: { status?: string } }>("/v1/shopify/approvals", pre, async (req) => {
    const s = parse(z.object({ status: z.enum(["pending", "approved", "denied", "expired", "cancelled"]).optional() }), req.query).status;
    return listApprovals(ctx, uid(req), s);
  });

  app.post<{ Params: { id: string } }>("/v1/shopify/approvals/:id/decide", pre, async (req) => {
    const b = parse(z.object({ approve: z.boolean() }), withApprove(req.body));
    return decideApproval(ctx, uid(req), idParam(req.params.id, "approval"), b.approve, userAuth(req).deviceId);
  });

  app.get<{ Querystring: { storeId?: string; limit?: string; before?: string } }>("/v1/shopify/changes", pre, async (req) => {
    const q = parse(z.object({
      storeId: z.string().uuid().optional(), limit: z.coerce.number().int().min(1).max(100).optional(), before: z.coerce.number().int().min(1).optional(),
    }), req.query);
    const userId = uid(req);
    let storeId = q.storeId;
    if (!storeId) {
      const def = (await listStores(ctx, userId))[0];
      if (!def) return { changes: [], next: null };
      storeId = def.id;
    } else if (!(await listStores(ctx, userId)).some((s) => s.id === storeId)) throw notFound("Unknown store");
    return listChanges(ctx, userId, { storeId, limit: q.limit, before: q.before });
  });

  app.post<{ Params: { id: string } }>("/v1/shopify/changes/:id/restore", limited(30), async (req) => {
    const b = parse(z.object({ dryRun: z.boolean().optional(), force: z.boolean().optional() }), req.body);
    const userId = uid(req);
    const change = await findChangeById(ctx, userId, idParam(req.params.id, "change"));
    if (!change) throw notFound("Unknown change");
    const binding = await bindingFor(ctx, userId, { storeId: change.storeId }).catch((e) => toHttp(e));
    try {
      return await restoreChanges(ctx, binding, { kind: "user", label: "You" }, {
        change: change.id, dryRun: b.dryRun, force: b.force, reason: "Restored from the Vixi AI app", actor: actor(req),
      });
    } catch (e) {
      if (e instanceof HttpError) throw e;
      if (e instanceof ShopifyError) return toHttp(e);
      const code = (e as { code?: string }).code;
      if (code === "UNAUTHORIZED") throw new HttpError(502, "upstream_error", "Shopify rejected the stored token. Reconnect the store.");
      if (code) throw new HttpError(502, "upstream_error", (e as Error).message);
      throw e;
    }
  });
}
