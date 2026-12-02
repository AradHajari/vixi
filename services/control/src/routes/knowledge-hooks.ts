// Inbound provider webhooks for knowledge sources (E1.2; services/knowledge/webhooks.ts). Public, authenticated only by
// each provider's signature over the raw body, so the body is kept as a string here. Slack events arrive through the
// Vixi AI Slack app (integrations/slack), which calls slackKnowledgeEvent().
import type { FastifyInstance } from "fastify";
import type { Ctx } from "../context";
import { handleKnowledgeWebhook } from "../services/knowledge/webhooks";

export function knowledgeHookRoutes(app: FastifyInstance, ctx: Ctx) {
  app.register(async (s) => {
    s.removeAllContentTypeParsers();
    s.addContentTypeParser("*", { parseAs: "string", bodyLimit: 1024 * 1024 }, (_req, body, done) => done(null, String(body ?? "")));
    const limit = { config: { rateLimit: { max: 600, timeWindow: "1 minute" } } };
    s.post<{ Params: { provider: string; sourceId: string } }>("/v1/hooks/knowledge/:provider/:sourceId", limit, async (req, reply) => {
      const r = await handleKnowledgeWebhook(ctx, req.params.provider, req.params.sourceId, req.headers, typeof req.body === "string" ? req.body : "", req.url);
      return reply.status(r.status).send(r.body);
    });
  });
}
