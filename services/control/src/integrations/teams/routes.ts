// Teams app routes (CONTRACT §7):
//   GET    /v1/integrations/teams                      install status (members.read)
//   GET    /v1/integrations/teams/install              {url}: the Microsoft admin-consent link (org.manage)
//   GET    /v1/integrations/teams/consent/callback     tenant → org (chat_installs + org_connections), back to the web
//   DELETE /v1/integrations/teams                      uninstall (org.manage)
//   POST   /v1/integrations/teams/messages             Bot Framework messaging endpoint (Bot Connector JWT)
import { randomBytes } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { Ctx } from "../../context";
import type { AuthHooks } from "../../lib/auth";
import { notConfigured, notFound } from "../../lib/errors";
import { TokenError } from "../chat/jwt";
import { activateInstalls, activeRows, disableInstall, integrationView } from "../chat/store";
import type { Activity } from "./api";
import { tdeps, teamsConfigured } from "./deps";
import { handleInvoke } from "./events";
import { redisKey } from "../../lib/redis";

const STATE_TTL_S = 600;
const DEDUP_TTL_S = 3600;
export const consentRedirect = (ctx: Ctx) => `${ctx.env.HERMES_API_URL.replace(/\/$/, "")}/v1/integrations/teams/consent/callback`;
const webBack = (ctx: Ctx, q: string) => `${ctx.env.HERMES_WEB_URL.replace(/\/$/, "")}/app/work/admin/teams?${q}`;
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function teamsRoutes(app: FastifyInstance, ctx: Ctx, hooks: AuthHooks) {
  const configured = () => { if (!teamsConfigured(ctx)) { ctx.log.warn("Teams for Work is not configured (TEAMS_* env)"); throw notConfigured("Microsoft Teams isn't available for Vixi AI for Work on this server yet."); } return ctx.env.TEAMS_APP_ID!; };

  app.get("/v1/integrations/teams", { preHandler: hooks.requirePermission("members.read") }, async (req) => integrationView(ctx, "teams", req.org!.org.id, teamsConfigured(ctx)));

  app.get("/v1/integrations/teams/install", { preHandler: hooks.requirePermission("org.manage") }, async (req) => {
    const appId = configured();
    const state = randomBytes(24).toString("base64url");
    await ctx.redis.set(redisKey("teams", "state", state), JSON.stringify({ orgId: req.org!.org.id, userId: req.auth!.user.id }), "EX", STATE_TTL_S);
    const q = new URLSearchParams({ client_id: appId, redirect_uri: consentRedirect(ctx), state });
    return { url: `https://login.microsoftonline.com/organizations/adminconsent?${q}` };
  });

  app.get<{ Querystring: { tenant?: string; admin_consent?: string; state?: string; error?: string } }>("/v1/integrations/teams/consent/callback", async (req, reply) => {
    configured();
    const raw = req.query.state ? await ctx.redis.getdel(redisKey("teams", "state", req.query.state)) : null;
    if (!raw) return reply.redirect(webBack(ctx, "teams=error&reason=expired"), 302);
    const st = JSON.parse(raw) as { orgId: string; userId: string };
    if (req.query.error || String(req.query.admin_consent ?? "").toLowerCase() !== "true") return reply.redirect(webBack(ctx, `teams=error&reason=${encodeURIComponent(req.query.error ?? "denied")}`), 302);
    const tenant = String(req.query.tenant ?? "");
    if (!GUID.test(tenant)) return reply.redirect(webBack(ctx, "teams=error&reason=tenant"), 302);
    const r = await activateInstalls(ctx, { platform: "teams", orgId: st.orgId, userId: st.userId, items: [{ externalId: tenant, name: null }] });
    if (!r.ok) return reply.redirect(webBack(ctx, "teams=error&reason=tenant_taken"), 302);
    return reply.redirect(webBack(ctx, "teams=installed"), 302);
  });

  app.delete("/v1/integrations/teams", { preHandler: hooks.requirePermission("org.manage") }, async (req, reply) => {
    const any = await activeRows(ctx, "teams", req.org!.org.id);
    if (!any.length) throw notFound("Microsoft Teams isn't connected");
    for (const i of any) await disableInstall(ctx, "teams", i.externalId, "uninstalled", `device:${req.auth!.deviceId}`);
    return reply.status(204).send();
  });

  // ---- Bot Framework messaging endpoint
  app.post("/v1/integrations/teams/messages", { bodyLimit: 512 * 1024 }, async (req, reply) => {
    const d = tdeps(ctx);
    if (!d.auth) return reply.status(501).send({ error: { code: "not_configured", message: "The Teams app isn't configured" } });
    const a = (req.body ?? {}) as Activity;
    try {
      await d.auth.verify(req.headers.authorization, { serviceUrl: a.serviceUrl, channelId: a.channelId });
    } catch (err) {
      const reason = err instanceof TokenError ? err.reason : "error";
      req.log.warn({ reason }, "teams token rejected");
      return reply.status(401).send({ error: { code: "unauthorized", message: "Invalid Bot Connector token" } });
    }
    if (a.channelId !== "msteams" || typeof a.type !== "string") return reply.status(200).send({});
    if (a.type === "invoke") return reply.status(200).send(await handleInvoke(ctx, a));
    // Redeliveries: one processing per activity id.
    const dedupKey = a.id && a.conversation?.id ? redisKey("teams", "act", a.conversation.id.slice(0, 200), a.id.slice(0, 100)) : null;
    if (dedupKey) {
      const first = await ctx.redis.set(dedupKey, "1", "EX", DEDUP_TTL_S, "NX");
      if (!first) return reply.status(200).send({ duplicate: true });
    }
    // A failed enqueue must release the key so the redelivery is processed, not dropped as a duplicate.
    try { await d.queue.add({ kind: "activity", body: a as unknown as Record<string, unknown> }); }
    catch (err) { if (dedupKey) await ctx.redis.del(dedupKey).catch(() => undefined); throw err; }
    return reply.status(200).send({});
  });
}
