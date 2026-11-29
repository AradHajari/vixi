// POST /v1/feedback: problem reports from the apps (shake-to-report). Contract: docs/API.md, mock: packages/mock-api/src/feedback.ts.
// Auth optional (a signed-out user can still report a sign-in problem); rate limited either way. Sink: the `feedback`
// table + a log line with ids only; FEEDBACK_WEBHOOK_URL additionally posts the text (never the screenshot).
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import type { Ctx } from "../context";
import { feedback } from "../db/schema";
import type { AuthHooks } from "../lib/auth";
import { userAuth } from "../lib/auth";
import { bumpCounter } from "../lib/counter";
import { HttpError, invalid } from "../lib/errors";
import { writeAudit } from "../services/audit";
import { redisKey } from "../lib/redis";

const MAX_NOTE = 2000;
const MAX_B64 = 2_000_000;
const ID_RE = /^[A-Za-z0-9_-]{6,64}$/;
const PER_HOUR = 5;
const MAX_ENV_KEYS = 50;
/** Anything that looks like a credential is refused rather than stored (the apps already redact; this is the backstop). */
const SECRET_RE = /bearer\s+[a-z0-9._~+/=-]{8,}|eyJ[a-z0-9_-]{8,}\.[a-z0-9_-]{8,}\.[a-z0-9_-]{8,}|\bsk[-_][a-z0-9_-]{12,}/i;

export function feedbackRoutes(app: FastifyInstance, ctx: Ctx, hooks: AuthHooks) {
  app.post("/v1/feedback", { bodyLimit: MAX_B64 + 100_000 }, async (req, reply) => {
    let userId: string | null = null;
    if (req.headers.authorization) { await hooks.requireUser(req, reply); userId = userAuth(req).user.id; } // a bad token is a 401, not an anonymous report

    const b = (req.body ?? {}) as Record<string, unknown>;
    const id = typeof b.id === "string" ? b.id : "";
    if (!ID_RE.test(id)) throw invalid("id must be 6-64 letters, digits, - or _.");
    const idem = req.headers["idempotency-key"];
    if (idem !== undefined && idem !== id) throw invalid("Idempotency-Key must equal id.");
    const key = `${userId ?? "anon"}:${id}`;

    const kind = b.kind === "content" ? "content" : "problem";
    const messageId = typeof b.messageId === "string" ? b.messageId : "";
    // "Report this answer": the message id is enough; the note is optional (never the answer text).
    if (kind === "content" && (!messageId || messageId.length > 128)) throw invalid("messageId is required.");
    if (kind === "content" && b.screenshot !== undefined) throw invalid("No screenshot with an answer report.");
    const note = typeof b.note === "string" ? b.note.trim() : "";
    if (!note && kind !== "content") throw invalid("Tell us what went wrong.");
    if (note.length > MAX_NOTE) throw invalid(`Keep it under ${MAX_NOTE} characters.`);
    if (!b.env || typeof b.env !== "object" || Array.isArray(b.env)) throw invalid("env is required.");
    const env = b.env as Record<string, unknown>;
    if (Object.keys(env).length > MAX_ENV_KEYS) throw invalid("env has too many fields.");
    for (const [k, v] of Object.entries(env)) {
      if (!(typeof v === "boolean" || v === null || (typeof v === "string" && v.length <= 200))) throw invalid(`env.${k} must be a short string or boolean.`);
    }
    if (SECRET_RE.test(note) || SECRET_RE.test(JSON.stringify(env))) throw new HttpError(400, "contains_secret", "The report looks like it contains a credential. Remove it and try again.");
    let shot: { mime: string; body: Buffer } | null = null;
    if (b.screenshot !== undefined) {
      const sh = b.screenshot as { mime?: unknown; base64?: unknown } | null;
      if (!sh || typeof sh !== "object" || (sh.mime !== "image/jpeg" && sh.mime !== "image/png") || typeof sh.base64 !== "string" || !/^[A-Za-z0-9+/=]+$/.test(sh.base64)) {
        throw invalid("screenshot must be a base64 JPEG or PNG.");
      }
      if (sh.base64.length > MAX_B64) throw new HttpError(413, "too_large", "The screenshot is too large.");
      shot = { mime: sh.mime, body: Buffer.from(sh.base64, "base64") };
    }

    // A retry of a stored report is a no-op and does not count against the limit.
    const [existing] = await ctx.db.select({ key: feedback.key }).from(feedback).where(eq(feedback.key, key));
    if (existing) return reply.status(200).send({ id, received: true });

    const who = userId ?? `ip:${req.ip}`;
    const rlKey = redisKey("feedback", "rl", who);
    const n = await bumpCounter(ctx.redis, rlKey, 3600);
    if (n > PER_HOUR) throw new HttpError(429, "rate_limited", `You've sent a few reports already. Try again in an hour or email ${ctx.env.EMAIL_REPLY_TO}.`);

    const screenshotKey = shot ? `feedback/${randomUUID()}.${shot.mime === "image/png" ? "png" : "jpg"}` : null;
    if (shot && screenshotKey) await ctx.blobs.driver.put(screenshotKey, shot.body, shot.mime);
    const inserted = await ctx.db.insert(feedback).values({ key, id, userId, kind, messageId: kind === "content" ? messageId : null, note, env, screenshotKey }).onConflictDoNothing().returning({ key: feedback.key });
    if (!inserted.length) { // lost a race with the same retry
      if (screenshotKey) await ctx.blobs.driver.delete(screenshotKey).catch(() => undefined);
      return reply.status(200).send({ id, received: true });
    }
    ctx.log.info({ feedbackId: id, userId, hasScreenshot: !!shot, noteChars: note.length }, "feedback received");
    if (userId) await writeAudit(ctx.db, { userId, actor: `device:${userAuth(req).deviceId}`, action: "feedback.send", target: id });
    const hook = ctx.env.FEEDBACK_WEBHOOK_URL;
    if (hook) {
      const text = `${kind === "content" ? `Answer report ${id} (message ${messageId})` : `Problem report ${id}`}${userId ? ` from user ${userId}` : " (signed out)"}\n${note}\n${Object.entries(env).map(([k, v]) => `${k}=${v}`).join(" ")}${screenshotKey ? `\nscreenshot: ${screenshotKey}` : ""}`;
      await ctx.fetch(hook, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text }) })
        .catch((err) => ctx.log.warn({ err: String(err) }, "feedback webhook failed")); // stored already; never fail the user's report
    }
    return reply.status(201).send({ id, received: true });
  });
}
