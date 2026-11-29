// Shared blob routes (docs/runbooks/blobs.md):
//   GET    /v1/blobs/<key>            owner (or a registered reader) with a session, or anyone with ?exp&sig
//   POST   /v1/blobs                  raw body upload by a signed-in user → { key, mime, bytes, w, h, url }
//   DELETE /v1/blobs/<key>            owner only
//   POST   /internal/blobs            instance upload on behalf of its user
// Unknown keys and keys the caller can't read are both 404, so keys don't leak.
import { eq } from "drizzle-orm";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { Ctx } from "../context";
import { blobs } from "../db/schema";
import type { AuthHooks } from "../lib/auth";
import { userAuth, instanceAuth } from "../lib/auth";
import { HttpError, invalid, notFound } from "../lib/errors";
import { canReadBlob, getBlobRow, uploadBlob } from "../services/blob-rows";

export function blobRoutes(app: FastifyInstance, ctx: Ctx, hooks: AuthHooks) {
  const max = ctx.env.BLOB_MAX_BYTES;
  const rawLimit = max + 64 * 1024;
  const body = (req: FastifyRequest): Buffer => {
    if (!Buffer.isBuffer(req.body) || !req.body.length) throw invalid("Send the file as the raw request body (Content-Type image/* or application/pdf)");
    if (req.body.length > max) throw new HttpError(413, "too_large", `Files are limited to ${Math.floor(max / 1024 / 1024)} MB`);
    return req.body;
  };

  app.get<{ Params: { "*": string }; Querystring: { exp?: string; sig?: string } }>("/v1/blobs/*", async (req, reply) => {
    const key = req.params["*"];
    const signed = req.query.sig !== undefined || req.query.exp !== undefined;
    if (signed) {
      if (!ctx.blobs.verify(key, req.query.exp, req.query.sig, ctx.clock.now())) throw new HttpError(403, "forbidden", "Link expired or invalid");
    } else {
      await hooks.requireUser(req, reply);
    }
    const row = await getBlobRow(ctx, key);
    if (!row || (!signed && !(await canReadBlob(ctx, userAuth(req).user.id, row)))) throw notFound("Blob not found");
    const obj = await ctx.blobs.get(key);
    if (!obj) throw notFound("Blob not found");
    return reply.header("content-type", row.mime).header("cache-control", "private, max-age=300")
      .header("content-security-policy", "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox")
      .header("content-disposition", "inline").send(obj.body);
  });

  app.post("/v1/blobs", { preHandler: hooks.requireUser, bodyLimit: rawLimit, config: { rateLimit: { max: 120, timeWindow: "1 minute" } } }, async (req, reply) => {
    const row = await uploadBlob(ctx, userAuth(req).user.id, body(req));
    return reply.status(201).send({ key: row.key, mime: row.mime, bytes: row.bytes, w: row.width, h: row.height, url: ctx.blobs.signedUrl(row.key) });
  });

  app.delete<{ Params: { "*": string } }>("/v1/blobs/*", { preHandler: hooks.requireUser }, async (req, reply) => {
    const row = await getBlobRow(ctx, req.params["*"]);
    if (!row || row.ownerId !== userAuth(req).user.id) throw notFound("Blob not found");
    await ctx.db.update(blobs).set({ deletedAt: new Date(ctx.clock.now()) }).where(eq(blobs.key, row.key));
    await ctx.blobs.delete(row.key);
    return reply.status(204).send();
  });

  /** Instance → control upload (an agent hands over a user's file); owned by the instance's user. */
  app.post("/internal/blobs", { preHandler: hooks.requireInstance, bodyLimit: rawLimit }, async (req, reply) => {
    const row = await uploadBlob(ctx, instanceAuth(req).userId, body(req));
    return reply.status(201).send({ key: row.key, mime: row.mime, bytes: row.bytes, w: row.width, h: row.height });
  });
}
