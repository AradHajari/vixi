// Google Chat app routes (CONTRACT §7):
//   GET    /v1/integrations/gchat           install status (members.read)
//   GET    /v1/integrations/gchat/install   connects the org's verified domains and returns {url} (the app's Workspace
//                                          Marketplace listing, which a Workspace admin installs) (org.manage)
//   DELETE /v1/integrations/gchat           uninstall (org.manage)
//   POST   /v1/integrations/gchat/events    HTTP endpoint (Google-signed bearer token, audience = project number)
import type { FastifyInstance } from "fastify";
import type { Ctx } from "../../context";
import type { AuthHooks } from "../../lib/auth";
import { HttpError, notConfigured, notFound } from "../../lib/errors";
import { verifiedDomains } from "../../services/policy";
import { TokenError } from "../chat/jwt";
import { activateInstalls, activeRows, disableInstall, integrationView } from "../chat/store";
import type { ChatEvent } from "./api";
import { gchatConfigured, gdeps, marketplaceUrl } from "./deps";
import { forgetDm, handleCardClick } from "./events";
import { redisKey } from "../../lib/redis";

const DEDUP_TTL_S = 3600;

export function gchatRoutes(app: FastifyInstance, ctx: Ctx, hooks: AuthHooks) {
  app.get("/v1/integrations/gchat", { preHandler: hooks.requirePermission("members.read") }, async (req) => integrationView(ctx, "gchat", req.org!.org.id, gchatConfigured(ctx)));

  app.get("/v1/integrations/gchat/install", { preHandler: hooks.requirePermission("org.manage") }, async (req) => {
    if (!gchatConfigured(ctx)) throw notConfigured("The Vixi AI for Work Google Chat app isn't configured (GCHAT_* env)");
    const orgId = req.org!.org.id;
    const domains = await verifiedDomains(ctx, orgId);
    if (!domains.length) throw new HttpError(409, "conflict", "Verify your company's email domain first (Admin › Domains). Google Chat maps people by their verified work domain.");
    const r = await activateInstalls(ctx, { platform: "gchat", orgId, userId: req.auth!.user.id, items: domains.map((d) => ({ externalId: d, name: d })) });
    if (!r.ok) throw new HttpError(409, "conflict", "Another organization already connected Google Chat for this domain");
    return { url: marketplaceUrl(ctx) };
  });

  app.delete("/v1/integrations/gchat", { preHandler: hooks.requirePermission("org.manage") }, async (req, reply) => {
    const rows = await activeRows(ctx, "gchat", req.org!.org.id);
    if (!rows.length) throw notFound("Google Chat isn't connected");
    for (const r of rows) await disableInstall(ctx, "gchat", r.externalId, "uninstalled", `device:${req.auth!.deviceId}`);
    return reply.status(204).send();
  });

  app.post("/v1/integrations/gchat/events", { bodyLimit: 512 * 1024 }, async (req, reply) => {
    const d = gdeps(ctx);
    if (!d.auth) return reply.status(501).send({ error: { code: "not_configured", message: "The Google Chat app isn't configured" } });
    try { await d.auth.verify(req.headers.authorization); } catch (err) {
      req.log.warn({ reason: err instanceof TokenError ? err.reason : "error" }, "gchat token rejected");
      return reply.status(401).send({ error: { code: "unauthorized", message: "Invalid Google Chat token" } });
    }
    const e = (req.body ?? {}) as ChatEvent;
    if (e.type === "CARD_CLICKED") return reply.status(200).send(await handleCardClick(ctx, e));
    if (e.type === "REMOVED_FROM_SPACE") { await forgetDm(ctx, e); return reply.status(200).send({}); }
    if (e.type === "ADDED_TO_SPACE" && !e.message) {
      return reply.status(200).send({ text: "Hi, I'm Vixi AI. Mention me with a question about your company, or ask me to hand work to an AI teammate. Say \"help\" for more." });
    }
    if (e.type !== "MESSAGE" && !(e.type === "ADDED_TO_SPACE" && e.message)) return reply.status(200).send({});
    const id = e.message?.name;
    const dedupKey = id ? redisKey("gchat", "msg", id.slice(0, 300)) : null;
    if (dedupKey) {
      const first = await ctx.redis.set(dedupKey, "1", "EX", DEDUP_TTL_S, "NX");
      if (!first) return reply.status(200).send({});
    }
    // A failed enqueue must release the key so the redelivery is processed, not dropped as a duplicate.
    try { await d.queue.add({ kind: "event", body: { ...e, type: "MESSAGE" } as unknown as Record<string, unknown> }); }
    catch (err) { if (dedupKey) await ctx.redis.del(dedupKey).catch(() => undefined); throw err; }
    // The reply follows through the Chat API (answers can take longer than Chat waits for).
    return reply.status(200).send({});
  });
}
