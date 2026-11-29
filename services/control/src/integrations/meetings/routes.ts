// Meeting teammate routes (CONTRACT §2 Meetings):
//   POST /v1/meetings/bot          {meetingUrl, agentId?, spaceId?, title?, joinAt?, attendees?} → MeetingBotDto (201)
//   GET  /v1/meetings/bots         mine (requested, organized, or shared with me)
//   GET  /v1/meetings/bots/:id     one, with its notes (requester, organizer, attendees in the notes' audience)
//   GET  /v1/meetings/settings     my auto-join / tracker settings + the org's consent rule
//   PUT  /v1/meetings/settings
//   POST /v1/integrations/meetings/recall   provider webhook (Svix signature over the raw body)
import { MeetingSettingsBody, SendMeetingBotBody } from "@hermes/protocol";
import type { FastifyInstance } from "fastify";
import type { Ctx } from "../../context";
import type { AuthHooks } from "../../lib/auth";
import { HttpError } from "../../lib/errors";
import { parse } from "../../lib/validate";
import { mdeps } from "./deps";
import { createMeetingBot, getMeetingBot, handleProviderEvent, listMeetingBots, meetingDto, meetingSettings, saveMeetingSettings } from "./service";
import { redisKey } from "../../lib/redis";

export function meetingRoutes(app: FastifyInstance, ctx: Ctx, hooks: AuthHooks) {
  const use = { preHandler: hooks.requirePermission("chat.personal") };

  app.post("/v1/meetings/bot", { ...use, config: { rateLimit: { max: 30, timeWindow: "1 minute" } } }, async (req, reply) => {
    const b = parse(SendMeetingBotBody, req.body);
    const row = await createMeetingBot(ctx, { orgId: req.org!.org.id, requestedBy: req.auth!.user.id, body: b, source: "manual", actor: `device:${req.auth!.deviceId}` });
    return reply.status(201).send(meetingDto(row, true));
  });
  app.get("/v1/meetings/bots", use, async (req) => listMeetingBots(ctx, req.org!.org.id, req.auth!.user.id));
  app.get<{ Params: { id: string } }>("/v1/meetings/bots/:id", use, async (req) => getMeetingBot(ctx, req.org!.org.id, req.auth!.user.id, req.params.id));
  app.get("/v1/meetings/settings", use, async (req) => meetingSettings(ctx, req.org!.org.id, req.auth!.user.id));
  app.put("/v1/meetings/settings", use, async (req) => saveMeetingSettings(ctx, req.org!.org.id, req.auth!.user.id, parse(MeetingSettingsBody, req.body)));

  // ---- provider webhook (raw body for the signature)
  app.register(async (s) => {
    s.removeAllContentTypeParsers();
    s.addContentTypeParser("*", { parseAs: "string", bodyLimit: 1024 * 1024 }, (_req, body, done) => done(null, String(body ?? "")));
    s.post("/v1/integrations/meetings/recall", async (req, reply) => {
      const provider = mdeps(ctx).provider;
      if (!provider) return reply.status(501).send({ error: { code: "not_configured", message: "Meeting bots aren't configured" } });
      const body = typeof req.body === "string" ? req.body : "";
      if (!provider.verifyWebhook(req.headers, body, ctx.clock.now())) return reply.status(401).send({ error: { code: "bad_signature", message: "Invalid webhook signature" } });
      let j: unknown;
      try { j = JSON.parse(body); } catch { throw new HttpError(400, "invalid", "Malformed JSON"); }
      // Redeliveries carry the same webhook id: one processing each.
      const wid = String(req.headers["webhook-id"] ?? req.headers["svix-id"] ?? "");
      const key = wid ? redisKey("meetings", "wh", wid.slice(0, 200)) : null;
      if (key && !(await ctx.redis.set(key, "1", "EX", 86400, "NX"))) return reply.status(200).send({ ok: true, duplicate: true });
      // The key is only kept when the event was handled: a failure must let the provider's retry through.
      try { return reply.status(200).send(await handleProviderEvent(ctx, j)); }
      catch (err) { if (key) await ctx.redis.del(key).catch(() => undefined); throw err; }
    });
  });
}
