// Calendar provider webhooks (docs/TIME.md §6). Public; authenticated by the per-channel token (Google
// X-Goog-Channel-Token) or Graph clientState, both stored hashed in cal_channels. Lane B adds /v1/hooks/gmail,
// /v1/hooks/todoist and /v1/hooks/a/* in its own file.
import type { FastifyInstance } from "fastify";
import type { Ctx } from "../context";
import { handleGoogleHook, handleGraphHook } from "../services/calendar";

export function timeHookRoutes(app: FastifyInstance, ctx: Ctx) {
  app.register(async (s) => {
    s.removeAllContentTypeParsers();
    s.addContentTypeParser("*", { parseAs: "string", bodyLimit: 1024 * 1024 }, (_req, body, done) => done(null, String(body ?? "")));
    const limit = { config: { rateLimit: { max: 1200, timeWindow: "1 minute" } } };

    s.post("/v1/hooks/calendar/google", limit, async (req, reply) => {
      const r = await handleGoogleHook(ctx, req.headers as Record<string, unknown>);
      return reply.status(r.status).send();
    });

    s.post<{ Querystring: { validationToken?: string } }>("/v1/hooks/calendar/microsoft", limit, async (req, reply) => {
      // Subscription handshake: echo the token as text/plain within 10 s.
      if (req.query.validationToken) return reply.status(200).type("text/plain").send(req.query.validationToken);
      let body: unknown = {};
      try { body = JSON.parse(typeof req.body === "string" && req.body ? req.body : "{}"); } catch { return reply.status(400).send(); }
      const r = await handleGraphHook(ctx, body);
      return reply.status(r.status).send();
    });
  });
}
