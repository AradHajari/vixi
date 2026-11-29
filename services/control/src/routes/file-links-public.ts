// Public file links (docs/FILES.md §6): the metadata the website's /s/<token> page shows. No auth: the 43-char token is
// the credential (sha256 at rest). Never exposes the owner, the path or the session; the instance is never woken here.
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { Ctx } from "../context";
import { sha256 } from "../lib/crypto";
import { publicDto, resolveToken } from "../services/file-links";

export function fileLinksPublicRoutes(app: FastifyInstance, ctx: Ctx) {
  // Keyed by token only. The caller is the website's /s/<token> page (server side), so req.ip is the web server for
  // every viewer: a token+IP key would make all the friends in one group chat share 60 loads a minute. Tokens are
  // 256-bit and unguessable, so per-IP guessing protection buys nothing here; the cap just bounds load per link
  // (the bytes have their own per-IP and per-token limits at the edge). The limiter runs before params are parsed.
  const limit = { rateLimit: { max: 600, timeWindow: "1 minute", keyGenerator: (req: FastifyRequest) => `fl:${sha256(/\/file-links\/([^/?]+)/.exec(req.url)?.[1] ?? "").slice(0, 16)}` } };
  app.get<{ Params: { token: string } }>("/v1/public/file-links/:token", { config: limit }, async (req, reply) => {
    reply.header("cache-control", "no-store").header("referrer-policy", "no-referrer").header("x-robots-tag", "noindex");
    const token = req.params.token;
    return publicDto(ctx, token, await resolveToken(ctx, token, { count: false }));
  });
}
