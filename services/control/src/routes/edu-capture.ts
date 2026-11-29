// Phone capture sessions (docs/education/CONTRACT.md §2.3); the blob routes are routes/blobs.ts + registerEduBlobs. Phone routes are public: the 32-byte token is the credential (sha256 at rest).
import { CAPTURE_MAX_BYTES, CAPTURE_TTL_SEC, type CaptureEvent, type CaptureItem, type CaptureSession, type CaptureTarget } from "@hermes/protocol";
import { and, asc, count, eq, inArray, isNull } from "drizzle-orm";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import type { Ctx } from "../context";
import { assignments, blobs, captureItems, captureSessions, studySets, submissions } from "../db/schema";
import type { AuthHooks } from "../lib/auth";
import { userAuth } from "../lib/auth";
import { randomToken, sha256 } from "../lib/crypto";
import { conflict, HttpError, invalid, notFound } from "../lib/errors";
import { parse } from "../lib/validate";
import { assignmentRole, canWriteObject, isStaff } from "../services/edu/access";
import { appOrigin } from "../services/edu/deps";
import { putEduBlob, registerEduBlobs } from "../services/edu/media";
import { logEvent } from "../services/edu/progress";

const Id = z.string().uuid();
const IMAGE_ONLY = ["image/jpeg", "image/png", "image/webp", "image/heic"];
type SessionRow = typeof captureSessions.$inferSelect;
type ItemRow = typeof captureItems.$inferSelect;

export function eduCaptureRoutes(app: FastifyInstance, ctx: Ctx, hooks: AuthHooks) {
  const now = () => new Date(ctx.clock.now());
  const auth = { preHandler: hooks.requireUser };
  const rawLimit = CAPTURE_MAX_BYTES + 64 * 1024;
  const body = (req: FastifyRequest): Buffer => {
    if (!Buffer.isBuffer(req.body) || !req.body.length) throw invalid("Send the file as the raw request body (Content-Type image/* or application/pdf)");
    if (req.body.length > CAPTURE_MAX_BYTES) throw new HttpError(413, "too_large", "Files are limited to 20 MB");
    return req.body;
  };

  // Blob routes (GET/POST/DELETE /v1/blobs, POST /internal/blobs) are enterprise's routes/blobs.ts; education adds
  // its upload normalization (HEIC → JPEG, EXIF strip, ≤ 3000 px) and class/batch read access through the hooks.
  registerEduBlobs();

  // ── capture: laptop side ───────────────────────────────────────────────────
  const itemDto = (i: ItemRow): CaptureItem => ({ id: i.id, blob: i.blobKey, url: ctx.blobs.signedUrl(i.blobKey), w: i.w, h: i.h, ord: i.ord, createdAt: i.createdAt.toISOString() });
  const statusOf = (s: SessionRow) => (s.status === "open" && s.expiresAt.getTime() <= ctx.clock.now() ? "expired" : s.status);
  async function sessionDto(s: SessionRow, extra: Partial<CaptureSession> = {}): Promise<CaptureSession> {
    const items = await ctx.db.select().from(captureItems).where(eq(captureItems.sessionId, s.id)).orderBy(asc(captureItems.ord));
    return { id: s.id, target: s.target as CaptureTarget, status: statusOf(s), expiresAt: s.expiresAt.toISOString(), max: s.maxItems, items: items.map(itemDto), ...extra };
  }
  const emit = (s: SessionRow, e: Omit<CaptureEvent, "sessionId">) => ctx.events.event(s.userId, "capture", { sessionId: s.id, ...e } satisfies CaptureEvent);

  async function checkTarget(userId: string, t: CaptureTarget) {
    if (t.kind === "chat") return;
    if (t.kind === "study_set") {
      const [s] = await ctx.db.select().from(studySets).where(eq(studySets.id, t.id));
      if (!s || !(await canWriteObject(ctx.db, s, userId))) throw notFound("Study set not found");
      return;
    }
    // submission: an assignment the caller submits to (or their own submission); bulk: an assignment they teach.
    let [a] = await ctx.db.select().from(assignments).where(eq(assignments.id, t.id));
    if (!a && t.kind === "submission") {
      const [s] = await ctx.db.select().from(submissions).where(and(eq(submissions.id, t.id), eq(submissions.studentId, userId)));
      if (s) [a] = await ctx.db.select().from(assignments).where(eq(assignments.id, s.assignmentId));
    }
    const role = a ? await assignmentRole(ctx.db, a, userId) : null;
    if (!a || !role || (t.kind === "bulk" ? !isStaff(role) : role !== "student")) throw notFound("Assignment not found");
  }

  const Target = z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("chat") }), z.object({ kind: z.literal("study_set"), id: Id }),
    z.object({ kind: z.literal("submission"), id: Id }), z.object({ kind: z.literal("bulk"), id: Id }),
  ]);

  app.post("/v1/capture", { preHandler: hooks.requireUser, config: { rateLimit: { max: 30, timeWindow: "1 minute" } } }, async (req, reply) => {
    const b = parse(z.object({ target: Target, deviceHint: z.string().max(120).optional() }), req.body);
    await checkTarget(userAuth(req).user.id, b.target);
    const token = randomToken(32);
    const t = now();
    const [s] = await ctx.db.insert(captureSessions).values({
      userId: userAuth(req).user.id, tokenHash: sha256(token), target: b.target, expiresAt: new Date(t.getTime() + CAPTURE_TTL_SEC * 1000),
      lastActivityAt: t, deviceHint: b.deviceHint ?? null, createdAt: t,
    }).returning();
    reply.header("cache-control", "no-store");
    return reply.status(201).send({ id: s!.id, token, url: `${appOrigin(ctx.env)}/c/${token}`, expiresAt: s!.expiresAt.toISOString() });
  });

  async function ownSession(req: FastifyRequest<{ Params: { id: string } }>) {
    const [s] = await ctx.db.select().from(captureSessions).where(and(eq(captureSessions.id, parse(Id, req.params.id)), eq(captureSessions.userId, userAuth(req).user.id)));
    if (!s) throw notFound("Capture session not found");
    return s;
  }
  app.get<{ Params: { id: string } }>("/v1/capture/:id", auth, async (req) => sessionDto(await ownSession(req)));
  app.delete<{ Params: { id: string } }>("/v1/capture/:id", auth, async (req, reply) => {
    const s = await ownSession(req);
    if (s.status === "open") {
      await ctx.db.update(captureSessions).set({ status: "closed" }).where(eq(captureSessions.id, s.id));
      await emit(s, { type: "closed" });
    }
    return reply.status(204).send();
  });
  app.post<{ Params: { id: string } }>("/v1/capture/:id/consume", auth, async (req) => {
    const s = await ownSession(req);
    const b = parse(z.object({ itemIds: z.array(Id).min(1).max(30) }), req.body);
    const rows = await ctx.db.update(captureItems).set({ consumedAt: now() })
      .where(and(eq(captureItems.sessionId, s.id), inArray(captureItems.id, b.itemIds))).returning();
    if (rows.length !== b.itemIds.length) throw notFound("Item not found");
    const sorted = rows.sort((x, y) => x.ord - y.ord);
    // `blobs` is the contract shape (§2.3, client + mock-api); `items` adds dimensions and signed urls.
    return { blobs: sorted.map((i) => i.blobKey), items: sorted.map((i) => ({ id: i.id, blob: i.blobKey, w: i.w, h: i.h, url: ctx.blobs.signedUrl(i.blobKey) })) };
  });

  // ── capture: phone side (public, token) ────────────────────────────────────
  // Keyed by token + IP. The limiter runs in onRequest, before params are parsed, so the token comes from the URL.
  const phoneLimit = { rateLimit: { max: 60, timeWindow: "1 minute", keyGenerator: (req: FastifyRequest) => `cap:${sha256(/\/capture\/t\/([^/?]+)/.exec(req.url)?.[1] ?? "").slice(0, 16)}:${req.ip}` } };
  async function byToken(req: FastifyRequest<{ Params: { token: string } }>, reply: FastifyReply): Promise<SessionRow> {
    reply.header("cache-control", "no-store").header("referrer-policy", "no-referrer");
    const tok = req.params.token;
    if (!/^[A-Za-z0-9_-]{43}$/.test(tok)) throw notFound("Capture link not found");
    const [s] = await ctx.db.select().from(captureSessions).where(eq(captureSessions.tokenHash, sha256(tok)));
    if (!s) throw notFound("Capture link not found");
    const st = statusOf(s);
    if (st === "expired") {
      if (s.status === "open") await ctx.db.update(captureSessions).set({ status: "expired" }).where(eq(captureSessions.id, s.id));
      throw new HttpError(410, "expired", "This capture link has expired. Show a new QR code on your computer.");
    }
    if (st !== "open") throw new HttpError(410, "expired", "This capture session is finished.");
    return s;
  }
  const touch = (s: SessionRow) => {
    const t = now();
    return ctx.db.update(captureSessions).set({ lastActivityAt: t, expiresAt: new Date(Math.max(s.expiresAt.getTime(), t.getTime() + CAPTURE_TTL_SEC * 1000)) }).where(eq(captureSessions.id, s.id)).returning();
  };
  async function targetLabel(s: SessionRow): Promise<string> {
    const t = s.target;
    if (t.kind === "chat" || !t.id) return "Chat";
    if (t.kind === "study_set") return (await ctx.db.select({ v: studySets.title }).from(studySets).where(eq(studySets.id, t.id)))[0]?.v ?? "Study set";
    const [a] = await ctx.db.select({ v: assignments.title }).from(assignments).where(eq(assignments.id, t.id));
    const title = a?.v ?? (await ctx.db.select({ v: assignments.title }).from(submissions).innerJoin(assignments, eq(assignments.id, submissions.assignmentId)).where(eq(submissions.id, t.id)))[0]?.v ?? "Assignment";
    return t.kind === "bulk" ? `${title} (class scans)` : title;
  }
  const liveCount = async (s: SessionRow) => (await ctx.db.select({ n: count() }).from(captureItems).where(eq(captureItems.sessionId, s.id)))[0]!.n;

  app.get<{ Params: { token: string } }>("/v1/capture/t/:token", { config: phoneLimit }, async (req, reply) => {
    const s = await byToken(req, reply);
    return { targetLabel: await targetLabel(s), count: await liveCount(s), max: s.maxItems, expiresAt: s.expiresAt.toISOString(), status: statusOf(s) };
  });

  app.post<{ Params: { token: string } }>("/v1/capture/t/:token/items", { bodyLimit: rawLimit, config: phoneLimit }, async (req, reply) => {
    const s = await byToken(req, reply);
    const raw = body(req);
    if ((await liveCount(s)) >= s.maxItems) throw conflict(`At most ${s.maxItems} photos per session`);
    const blob = await putEduBlob(ctx, s.userId, raw, { allow: IMAGE_ONLY });
    const [{ next } = { next: 0 }] = await ctx.db.select({ next: count() }).from(captureItems).where(eq(captureItems.sessionId, s.id));
    const [item] = await ctx.db.insert(captureItems).values({ sessionId: s.id, blobKey: blob.key, ord: next, w: blob.width ?? 0, h: blob.height ?? 0, createdAt: now() }).returning();
    const [fresh] = await touch(s);
    await emit(s, { type: "item", item: itemDto(item!) });
    await logEvent(ctx.db, { userId: s.userId, kind: "capture", at: now(), payload: { sessionId: s.id, itemId: item!.id, target: s.target.kind } });
    return reply.status(201).send({ itemId: item!.id, count: next + 1, max: s.maxItems, expiresAt: fresh!.expiresAt.toISOString() });
  });

  app.delete<{ Params: { token: string; itemId: string } }>("/v1/capture/t/:token/items/:itemId", { config: phoneLimit }, async (req, reply) => {
    const s = await byToken(req, reply);
    const [item] = await ctx.db.select().from(captureItems).where(and(eq(captureItems.id, parse(Id, req.params.itemId)), eq(captureItems.sessionId, s.id), isNull(captureItems.consumedAt)));
    if (!item) throw notFound("Photo not found");
    await ctx.db.delete(captureItems).where(eq(captureItems.id, item.id));
    await ctx.db.update(blobs).set({ deletedAt: now() }).where(eq(blobs.key, item.blobKey));
    await ctx.blobs.delete(item.blobKey).catch(() => {});
    await touch(s);
    await emit(s, { type: "deleted", itemId: item.id });
    return reply.status(204).send();
  });

  app.post<{ Params: { token: string } }>("/v1/capture/t/:token/done", { config: phoneLimit }, async (req, reply) => {
    const s = await byToken(req, reply);
    await ctx.db.update(captureSessions).set({ status: "closed", lastActivityAt: now() }).where(eq(captureSessions.id, s.id));
    await emit(s, { type: "done" });
    return { count: await liveCount(s) };
  });
}
