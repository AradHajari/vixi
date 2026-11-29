// Slack app routes (CONTRACT §7). Public endpoints are authenticated by the v0 signature over the raw body, so they
// live in an encapsulated plugin with raw-body parsers for JSON and form posts.
//   GET    /v1/integrations/slack            install status (org members)
//   GET    /v1/integrations/slack/install    {url} to start OAuth v2 (org.manage)
//   GET    /v1/integrations/slack/oauth/callback
//   DELETE /v1/integrations/slack            uninstall: revoke the token, disable (org.manage)
//   POST   /v1/integrations/slack/events | /commands | /interactivity
import { randomBytes } from "node:crypto";
import { and, eq } from "drizzle-orm";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { Ctx } from "../../context";
import { orgConnections, slackInstalls } from "../../db/schema";
import type { AuthHooks } from "../../lib/auth";
import { HttpError, notConfigured, notFound } from "../../lib/errors";
import { systemAgentId } from "../../lib/org";
import { writeAudit } from "../../services/audit";
import { BOT_SCOPES, SLACK_AUTHORIZE, SlackApi, verifySlackSignature } from "./api";
import { disableInstall, installForOrg, mapSlackUser, PROVIDER, sdeps, VAULT_SERVICE } from "./store";
import { redisKey } from "../../lib/redis";

const STATE_TTL_S = 600;
const DEDUP_TTL_S = 3600;

export const redirectUri = (ctx: Ctx) => `${ctx.env.HERMES_API_URL.replace(/\/$/, "")}/v1/integrations/slack/oauth/callback`;
const webBack = (ctx: Ctx, q: string) => `${ctx.env.HERMES_WEB_URL.replace(/\/$/, "")}/app/work/admin/slack?${q}`;

export function slackRoutes(app: FastifyInstance, ctx: Ctx, hooks: AuthHooks) {
  const configured = () => {
    const { SLACK_WORK_CLIENT_ID: id, SLACK_WORK_CLIENT_SECRET: secret, SLACK_WORK_SIGNING_SECRET: signing } = ctx.env;
    if (!id || !secret || !signing) { ctx.log.warn("Slack for Work is not configured (SLACK_WORK_CLIENT_ID / _CLIENT_SECRET / _SIGNING_SECRET)"); throw notConfigured("Slack isn't available for Vixi AI for Work on this server yet."); }
    return { id, secret, signing };
  };

  app.get("/v1/integrations/slack", { preHandler: hooks.requirePermission("members.read") }, async (req) => {
    const rows = await ctx.db.select().from(slackInstalls).where(eq(slackInstalls.orgId, req.org!.org.id));
    const cur = rows.find((r) => r.status === "active") ?? rows.sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime())[0];
    return { configured: !!(ctx.env.SLACK_WORK_CLIENT_ID && ctx.env.SLACK_WORK_SIGNING_SECRET), install: cur ? {
      teamId: cur.teamId, teamName: cur.teamName, status: cur.status, disabledReason: cur.disabledReason, installedAt: cur.createdAt.toISOString(),
    } : null };
  });

  app.get("/v1/integrations/slack/install", { preHandler: hooks.requirePermission("org.manage") }, async (req) => {
    const c = configured();
    const state = randomBytes(24).toString("base64url");
    await ctx.redis.set(redisKey("slack", "state", state), JSON.stringify({ orgId: req.org!.org.id, userId: req.auth!.user.id }), "EX", STATE_TTL_S);
    const q = new URLSearchParams({ client_id: c.id, scope: BOT_SCOPES.join(","), redirect_uri: redirectUri(ctx), state });
    return { url: `${SLACK_AUTHORIZE}?${q}` };
  });

  app.get<{ Querystring: { code?: string; state?: string; error?: string } }>("/v1/integrations/slack/oauth/callback", async (req, reply) => {
    const c = configured();
    const raw = req.query.state ? await ctx.redis.getdel(redisKey("slack", "state", req.query.state)) : null;
    if (!raw) return reply.redirect(webBack(ctx, "slack=error&reason=expired"), 302);
    const st = JSON.parse(raw) as { orgId: string; userId: string };
    if (req.query.error || !req.query.code) return reply.redirect(webBack(ctx, `slack=error&reason=${encodeURIComponent(req.query.error ?? "denied")}`), 302);
    const api = new SlackApi(null, sdeps(ctx).fetch);
    let r: { access_token: string; token_type: string; scope: string; bot_user_id: string; app_id: string; team: { id: string; name?: string }; enterprise?: { id: string } | null; authed_user?: { id: string } };
    try {
      r = await api.call("oauth.v2.access", { code: req.query.code, redirect_uri: redirectUri(ctx) }, { basic: Buffer.from(`${c.id}:${c.secret}`).toString("base64") });
    } catch (err) {
      req.log.warn({ err: String(err) }, "slack oauth exchange failed");
      return reply.redirect(webBack(ctx, "slack=error&reason=exchange"), 302);
    }
    if (r.token_type !== "bot" || !r.access_token || !r.team?.id) return reply.redirect(webBack(ctx, "slack=error&reason=no_bot_token"), 302);
    const [other] = await ctx.db.select().from(slackInstalls).where(and(eq(slackInstalls.teamId, r.team.id), eq(slackInstalls.status, "active")));
    if (other && other.orgId !== st.orgId) return reply.redirect(webBack(ctx, "slack=error&reason=workspace_taken"), 302);
    const existingOrg = await ctx.db.select().from(slackInstalls).where(and(eq(slackInstalls.orgId, st.orgId), eq(slackInstalls.status, "active")));
    for (const e of existingOrg) if (e.teamId !== r.team.id) await disableInstall(ctx, e.teamId, "replaced", `user:${st.userId}`);
    if (other) await disableInstall(ctx, other.teamId, "reinstalled", `user:${st.userId}`);
    const owner = await systemAgentId(ctx.db, st.orgId);
    const itemId = await ctx.vault.put(owner, { service: VAULT_SERVICE, name: r.team.name ?? r.team.id, kind: "system", values: {
      bot_token: r.access_token, team_id: r.team.id, bot_user_id: r.bot_user_id, app_id: r.app_id ?? "",
    } });
    const t = new Date(ctx.clock.now());
    const [conn] = await ctx.db.insert(orgConnections).values({ orgId: st.orgId, provider: PROVIDER, vaultItemId: itemId, installedBy: st.userId, scopes: (r.scope ?? "").split(",").filter(Boolean), status: "active", createdAt: t }).returning();
    await ctx.db.insert(slackInstalls).values({
      teamId: r.team.id, orgId: st.orgId, connectionId: conn!.id, teamName: r.team.name ?? null, enterpriseId: r.enterprise?.id ?? null, appId: r.app_id ?? null,
      botUserId: r.bot_user_id, status: "active", installedBy: st.userId, createdAt: t, updatedAt: t,
    }).onConflictDoUpdate({ target: slackInstalls.teamId, set: {
      orgId: st.orgId, connectionId: conn!.id, teamName: r.team.name ?? null, enterpriseId: r.enterprise?.id ?? null, appId: r.app_id ?? null, botUserId: r.bot_user_id,
      status: "active", installedBy: st.userId, disabledReason: null, disabledAt: null, updatedAt: t,
    } });
    await writeAudit(ctx.db, { userId: st.userId, orgId: st.orgId, actor: `user:${st.userId}`, action: "slack.install", target: r.team.id, meta: { teamName: r.team.name ?? null, connectionId: conn!.id, scopes: r.scope } });
    const inst = await installForOrg(ctx, st.orgId);
    if (inst && r.authed_user?.id) await mapSlackUser(ctx, inst, r.authed_user.id).catch(() => undefined);
    return reply.redirect(webBack(ctx, "slack=installed"), 302);
  });

  app.delete("/v1/integrations/slack", { preHandler: hooks.requirePermission("org.manage") }, async (req, reply) => {
    const inst = await installForOrg(ctx, req.org!.org.id);
    if (!inst) {
      const [any] = await ctx.db.select().from(slackInstalls).where(and(eq(slackInstalls.orgId, req.org!.org.id), eq(slackInstalls.status, "active")));
      if (!any) throw notFound("Slack isn't connected");
      await disableInstall(ctx, any.teamId, "uninstalled", `device:${req.auth!.deviceId}`);
      return reply.status(204).send();
    }
    await inst.api.call("auth.revoke").catch(() => undefined);
    await disableInstall(ctx, inst.teamId, "uninstalled", `device:${req.auth!.deviceId}`);
    return reply.status(204).send();
  });

  // ---- signed Slack callbacks (raw body)
  app.register(async (s) => {
    s.removeAllContentTypeParsers();
    s.addContentTypeParser("*", { parseAs: "string", bodyLimit: 1024 * 1024 }, (_req, body, done) => done(null, String(body ?? "")));

    const verified = async (req: FastifyRequest, reply: FastifyReply): Promise<string | null> => {
      const c = configured();
      const body = typeof req.body === "string" ? req.body : "";
      const v = verifySlackSignature(c.signing, {
        timestamp: req.headers["x-slack-request-timestamp"] as string | undefined, signature: req.headers["x-slack-signature"] as string | undefined, body, nowMs: ctx.clock.now(),
      });
      if (v !== "ok") { await reply.status(401).send({ error: { code: v === "stale" ? "stale_request" : "bad_signature", message: "Invalid Slack signature" } }); return null; }
      return body;
    };

    s.post("/v1/integrations/slack/events", async (req, reply) => {
      const body = await verified(req, reply);
      if (body === null) return reply;
      let p: { type?: string; challenge?: string; team_id?: string; event_id?: string; event?: Record<string, unknown>; authorizations?: Array<{ team_id?: string }> };
      try { p = JSON.parse(body); } catch { throw new HttpError(400, "invalid", "Malformed JSON"); }
      if (p.type === "url_verification") return { challenge: p.challenge };
      if (p.type !== "event_callback" || !p.event) return reply.status(200).send({ ok: true });
      const teamId = p.team_id ?? p.authorizations?.[0]?.team_id;
      if (!teamId || !p.event_id) return reply.status(200).send({ ok: true });
      // Retries (X-Slack-Retry-Num) and duplicates: one processing per event_id.
      const first = await ctx.redis.set(redisKey("slack", "evt", p.event_id), "1", "EX", DEDUP_TTL_S, "NX");
      if (!first) {
        reply.header("x-slack-no-retry", "1");
        return reply.status(200).send({ ok: true, duplicate: true, retry: Number(req.headers["x-slack-retry-num"] ?? 0) });
      }
      // If queueing fails the key must not stay set, or Slack's retry would be dropped as a duplicate and the event lost.
      try { await sdeps(ctx).queue.add({ kind: "event", teamId, body: p as Record<string, unknown> }); }
      catch (err) { await ctx.redis.del(redisKey("slack", "evt", p.event_id)).catch(() => undefined); throw err; }
      return reply.status(200).send({ ok: true });
    });

    s.post("/v1/integrations/slack/commands", async (req, reply) => {
      const body = await verified(req, reply);
      if (body === null) return reply;
      const b = Object.fromEntries(new URLSearchParams(body)) as Record<string, string>;
      if (!b.team_id || !b.user_id) throw new HttpError(400, "invalid", "Missing team or user");
      const sub = (b.text ?? "").trim().split(/\s+/)[0]?.toLowerCase() ?? "";
      await sdeps(ctx).queue.add({ kind: "command", teamId: b.team_id, body: b });
      // Immediate ack (Slack's 3 s limit); the real reply follows via response_url.
      const ack = !sub || sub === "help" ? "" : sub === "assign" ? "Handing that over…" : sub === "approvals" || sub === "approve" ? "Checking your approvals…" : sub === "digest" ? "Updating…" : "Looking that up…";
      return ack ? { response_type: "ephemeral", text: ack } : reply.status(200).send("");
    });

    s.post("/v1/integrations/slack/interactivity", async (req, reply) => {
      const body = await verified(req, reply);
      if (body === null) return reply;
      const payload = new URLSearchParams(body).get("payload");
      let p: { team?: { id?: string }; user?: { team_id?: string } } & Record<string, unknown>;
      try { p = JSON.parse(payload ?? ""); } catch { throw new HttpError(400, "invalid", "Malformed payload"); }
      const teamId = p.team?.id ?? p.user?.team_id;
      if (!teamId) throw new HttpError(400, "invalid", "Missing team");
      await sdeps(ctx).queue.add({ kind: "interaction", teamId, body: p });
      return reply.status(200).send("");
    });
  });
}
