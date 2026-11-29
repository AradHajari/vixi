// Gmail push for email triggers: users.watch → Pub/Sub topic (GMAIL_PUBSUB_TOPIC) → push subscription →
// POST /v1/hooks/gmail (OIDC token with GMAIL_PUSH_AUDIENCE and/or ?token=GMAIL_PUSH_SECRET) → immediate check of that
// mailbox's email automations (pollers.ts). Without the topic, email triggers just poll every 5 minutes.
import { and, eq, isNull, sql } from "drizzle-orm";
import { createRemoteJWKSet, jwtVerify } from "jose";
import type { Ctx } from "../../context";
import { automations, connections } from "../../db/schema";
import { safeEqual } from "../../lib/crypto";
import { CHANNEL_PREFIX } from "../../lib/events";
import { forbidden, invalid, notConfigured } from "../../lib/errors";
import { dbTokenSource } from "../workflows/gateway";
import { pollOne, setGmailPushActive } from "./pollers";

const WATCH_KEY = (userId: string) => `${CHANNEL_PREFIX}:gmail-watch:${userId}`;
const RENEW_BEFORE_MS = 48 * 3600_000;
const googleJwks = createRemoteJWKSet(new URL("https://www.googleapis.com/oauth2/v3/certs"));

export function gmailPushConfigured(ctx: Ctx): boolean { return !!ctx.env.GMAIL_PUBSUB_TOPIC; }

/** Users with an active Google email automation. */
async function gmailUsers(ctx: Ctx): Promise<string[]> {
  const rows = await ctx.db.selectDistinct({ userId: automations.userId }).from(automations)
    .where(and(eq(automations.state, "active"), isNull(automations.deletedAt), sql`${automations.trigger}->>'type' = 'email'`, sql`coalesce(${automations.trigger}->>'provider', 'google') = 'google'`));
  return rows.map((r) => r.userId);
}

/** Starts or renews users.watch for one user (no-op without GMAIL_PUBSUB_TOPIC or when fresh). */
export async function ensureGmailWatch(ctx: Ctx, userId: string, force = false): Promise<boolean> {
  if (!gmailPushConfigured(ctx)) return false;
  const exp = Number(await ctx.redis.get(WATCH_KEY(userId)).catch(() => null));
  if (!force && exp && exp - ctx.clock.now() > RENEW_BEFORE_MS) return true;
  const v = (await dbTokenSource(ctx).user(userId, "google")) as Record<string, string> | null;
  if (!v?.access_token) return false;
  const r = await ctx.fetch("https://gmail.googleapis.com/gmail/v1/users/me/watch", {
    method: "POST", headers: { authorization: `Bearer ${v.access_token}`, "content-type": "application/json" },
    body: JSON.stringify({ topicName: ctx.env.GMAIL_PUBSUB_TOPIC, labelIds: ["INBOX"], labelFilterBehavior: "include" }),
  }).catch(() => null);
  if (!r?.ok) { ctx.log.warn({ userId, status: r?.status }, "gmail watch failed"); return false; }
  const b = (await r.json()) as { expiration?: string };
  const expiration = Number(b.expiration ?? ctx.clock.now() + 7 * 86_400_000);
  await ctx.redis.set(WATCH_KEY(userId), String(expiration), "PX", Math.max(60_000, expiration - ctx.clock.now())).catch(() => undefined);
  return true;
}

/** Daily: renew watches that expire within 48 h. */
export async function renewGmailWatches(ctx: Ctx): Promise<number> {
  setGmailPushActive(gmailPushConfigured(ctx));
  if (!gmailPushConfigured(ctx)) return 0;
  let n = 0;
  for (const u of await gmailUsers(ctx)) if (await ensureGmailWatch(ctx, u).catch(() => false)) n++;
  return n;
}

async function verifyPush(ctx: Ctx, headers: Record<string, unknown>, query: Record<string, unknown>) {
  const secret = ctx.env.GMAIL_PUSH_SECRET, aud = ctx.env.GMAIL_PUSH_AUDIENCE;
  if (!secret && !aud) throw notConfigured("Gmail push is not configured");
  if (secret && !safeEqual(String(query.token ?? ""), secret)) throw forbidden("bad push token");
  if (aud) {
    const h = String(headers.authorization ?? "");
    const tok = h.toLowerCase().startsWith("bearer ") ? h.slice(7).trim() : "";
    if (!tok) throw forbidden("missing push identity");
    try { await jwtVerify(tok, googleJwks, { audience: aud, issuer: ["https://accounts.google.com", "accounts.google.com"] }); }
    catch { throw forbidden("bad push identity"); }
  }
}

/** POST /v1/hooks/gmail. Returns how many automations were checked. */
export async function handleGmailPush(ctx: Ctx, body: unknown, headers: Record<string, unknown>, query: Record<string, unknown>): Promise<number> {
  await verifyPush(ctx, headers, query);
  const data = (body as { message?: { data?: string } } | null)?.message?.data;
  if (!data) throw invalid("no message");
  let msg: { emailAddress?: string; historyId?: string | number };
  try { msg = JSON.parse(Buffer.from(data, "base64").toString("utf8")); } catch { throw invalid("bad message data"); }
  const email = (msg.emailAddress ?? "").toLowerCase();
  if (!email) return 0;
  const owners = await ctx.db.select({ userId: connections.userId }).from(connections)
    .where(and(eq(connections.connectionId, "google"), eq(connections.state, "connected"), sql`lower(${connections.account}) = ${email}`));
  let n = 0;
  for (const { userId } of owners) {
    const rows = await ctx.db.select({ id: automations.id }).from(automations).where(and(eq(automations.userId, userId), eq(automations.state, "active"), isNull(automations.deletedAt),
      sql`${automations.trigger}->>'type' = 'email'`, sql`coalesce(${automations.trigger}->>'provider', 'google') = 'google'`));
    for (const r of rows) { await pollOne(ctx, r.id).catch(() => undefined); n++; }
  }
  return n;
}
