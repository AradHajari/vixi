import { followTimeZone } from "../services/calendar/morning-brief";
import { timingSafeEqual } from "node:crypto";
import { AutoAllow, autoAllowList, isBrowserOs, loosensAutoAllow, replacedBy } from "@hermes/protocol";
import { and, desc, eq, gt, isNull, ne, notInArray, sql } from "drizzle-orm";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import type { Ctx } from "../context";
import { devices, nodePairings, pushTokens, users } from "../db/schema";
import { type AuthHooks, announceComputerChange, authResult, devEchoAllowed, deviceDto, revokeDevice, userDto, userAuth } from "../lib/auth";
import argon2 from "argon2";
import { hmac, numericCode, pairCode } from "../lib/crypto";
import { CHANNEL_PREFIX } from "../lib/events";
import { conflict, forbidden, HttpError, invalid, isCapacity, notFound } from "../lib/errors";
import { parse } from "../lib/validate";
import { deleteAccount } from "../services/account-deletion";
import { currentExport, downloadExport, requestExport } from "../services/account-export";
import { assertSsoNotEnforced } from "@closed";
import { Password } from "./auth";
import { listAudit, writeAudit } from "../services/audit";
import { listConnections, PLATFORM_HELD } from "../services/connections";
import { featureGate, requireFeature } from "../services/plan";
import { PUSH_PROVIDERS, registerPushToken, validPushToken } from "../services/push";
import { listPasskeys, recentAuthMethod, stepUpMethods } from "../services/passkeys";
import { assertDeviceNameFree, markPairingDelivered, pairedDeviceWithKey, purgeOldPairings, redeliverPairing, uniqueDeviceName } from "../services/pairing";
import { republishOpen } from "../services/payments";
import { devicesOnline } from "../services/device-presence";
import { bumpCounter, googleReauthOffered, recordStepUp, startGoogleReauth, type StepUpMethod } from "../services/reauth";
import { notifySecurity } from "../services/email";
import { projectChatsOf } from "../services/notify-prefs";
import { engineChoiceError, getSettings, patchNotifyPrefs, patchSettings } from "../services/settings";

function safeEqual(a: string, b: string) { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && timingSafeEqual(x, y); }
const PAIR_TTL_MS = 10 * 60_000;
const PairCode = z.string().trim().toUpperCase().regex(/^[A-Z2-9]{4}-?[A-Z2-9]{4}$/);
/** `abcd2345` / `ABCD-2345` → `ABCD-2345` (the stored form). */
const normalizeCode = (c: string) => (c.includes("-") ? c : `${c.slice(0, 4)}-${c.slice(4)}`);
/** Step-up limits: wrong passwords per user per window on the signed-in routes that verify one, and emailed step-up codes per user per hour. */
const PASSWORD_TRIES = 10;
const PASSWORD_TRIES_WINDOW_SEC = 15 * 60;
const REAUTH_SENDS_PER_HOUR = 5;
/** "Chrome on macOS" from a User-Agent header: coarse on purpose (shown on the pairing approve screen), never the raw header. */
export function coarseAgent(ua: unknown): string | null {
  if (typeof ua !== "string" || !ua) return null;
  const os = /Windows/i.test(ua) ? "Windows" : /Android/i.test(ua) ? "Android" : /iPhone|iPad|iOS/i.test(ua) ? "iOS" : /Mac OS X|Macintosh|Darwin/i.test(ua) ? "macOS" : /CrOS/.test(ua) ? "ChromeOS" : /Linux/i.test(ua) ? "Linux" : null;
  const app = /Edg\//.test(ua) ? "Edge" : /Firefox\//.test(ua) ? "Firefox" : /Chrome\//.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : /^([A-Za-z][A-Za-z0-9 ._-]{0,30})/.exec(ua)?.[1]?.trim() ?? null;
  return [app, os].filter(Boolean).join(" on ") || null;
}

export function accountRoutes(app: FastifyInstance, ctx: Ctx, hooks: AuthHooks, limit: object) {
  const auth = { preHandler: hooks.requireUser };

  app.get("/v1/me", auth, async (req) => {
    const u = userAuth(req).user;
    return { user: userDto(u), instance: await ctx.orchestrator.state(u.id), settings: await getSettings(ctx.db, u.id) };
  });

  // Step-up codes: a 6-digit code mailed to the account address proves the inbox for one sensitive action (`purpose`), for
  // accounts or moments where the password isn't an option. 10 minutes, 5 tries, one live code per user and purpose.
  type ReauthPurpose = "delete" | "password" | "auto" | "passkey";
  const reauthCodeKey = (userId: string, purpose: ReauthPurpose) =>
    purpose === "delete" ? `${CHANNEL_PREFIX}:delete-code:${userId}` : `${CHANNEL_PREFIX}:reauth-code:${purpose}:${userId}`;
  const sendReauthCode = async (req: FastifyRequest, purpose: ReauthPurpose) => {
    const u = userAuth(req).user;
    // Per-user cap on sends (all purposes): each code gets 5 tries, so this also bounds the guesses a stolen session can make.
    const sendsKey = `${CHANNEL_PREFIX}:reauth-sends:${u.id}`;
    if (await bumpCounter(ctx.redis, sendsKey, 3600) > REAUTH_SENDS_PER_HOUR) {
      const ttl = Math.max(60, await ctx.redis.ttl(sendsKey).catch(() => 3600));
      throw new HttpError(429, "rate_limited", `Too many codes were requested. Use the latest one we sent, or try again in ${Math.ceil(ttl / 60)} min.`, { retryAfterSec: ttl });
    }
    const code = numericCode();
    const key = reauthCodeKey(u.id, purpose);
    await ctx.redis.multi().set(key, hmac(ctx.env.JWT_SECRET, `${purpose}:${u.id}:${code}`), "EX", 600).del(`${key}:n`).exec();
    await ctx.email.sendMagicCode(u.email, code);
    return devEchoAllowed(ctx, req) ? { sent: true, devCode: code } : { sent: true };
  };
  /** True (and the code is used up) when `code` is the live one for this purpose. The try counter is its own key bumped
   *  atomically (INCR), so parallel guesses cannot share one read of the count. */
  const consumeReauthCode = async (userId: string, purpose: ReauthPurpose, code: string): Promise<boolean> => {
    const key = reauthCodeKey(userId, purpose);
    const raw = await ctx.redis.get(key);
    if (!raw) return false;
    const h = raw.startsWith("{") ? String((JSON.parse(raw) as { h?: string }).h ?? "") : raw; // "{h,n}" = a code stored by the previous release
    if (await bumpCounter(ctx.redis, `${key}:n`, 600) > 5) return false;
    if (!safeEqual(h, hmac(ctx.env.JWT_SECRET, `${purpose}:${userId}:${code}`))) return false;
    const took = await ctx.redis.del(key); // single use: only the request that removes it wins
    await ctx.redis.del(`${key}:n`);
    return took === 1;
  };
  /** Checks the account password for a step-up, at most PASSWORD_TRIES times per user per window (a stolen session must not
   *  be able to guess it here, past the sign-in throttle). The try is counted before the check; a correct one clears the count. */
  const checkPassword = async (u: { id: string; passwordHash: string | null }, password: unknown): Promise<boolean> => {
    if (typeof password !== "string" || !password || !u.passwordHash) return false;
    const key = `${CHANNEL_PREFIX}:reauth-pw:${u.id}`;
    if (await bumpCounter(ctx.redis, key, PASSWORD_TRIES_WINDOW_SEC) > PASSWORD_TRIES) {
      const ttl = Math.max(60, await ctx.redis.ttl(key).catch(() => PASSWORD_TRIES_WINDOW_SEC));
      throw new HttpError(429, "rate_limited", `Too many password attempts. Try again in ${Math.ceil(ttl / 60)} min, or use a code we email you.`, { retryAfterSec: ttl });
    }
    const ok = await argon2.verify(u.passwordHash, password).catch(() => false);
    if (ok) await ctx.redis.del(key).catch(() => 0);
    return ok;
  };
  app.post("/v1/me/reauth-code", { preHandler: hooks.requireUser, config: limit }, async (req) => {
    const b = parse(z.object({ purpose: z.enum(["delete", "password", "auto", "passkey"]) }), req.body);
    // A code that confirms this device in place (below) bypasses single sign-on, so an SSO-enforced account is not sent one.
    if (b.purpose === "passkey") await assertSsoNotEnforced(ctx, userAuth(req).user.email, userAuth(req).user.id, "reauth_code");
    return sendReauthCode(req, b.purpose);
  });
  // Confirm it's you IN PLACE (no sign-out): the account password, or the code mailed by `POST /v1/me/reauth-code {purpose:"passkey"}`.
  // This device then counts as freshly confirmed for RECENT_AUTH_MS (like a recent sign-in: adding or removing a passkey, the
  // payment key, loosening Auto mode, raising limits all read it via recentAuthMethod). Rate-limited like every password / code
  // check (checkPassword: 10 per 15 min; a code: 5 tries), refused for an SSO-enforced account (use the passkey or sign in through SSO).
  app.post("/v1/me/reauth/confirm", { preHandler: hooks.requireUser, config: limit }, async (req, reply) => {
    const b = parse(z.object({ password: z.string().min(1).max(200).optional(), code: z.string().trim().regex(/^\d{6}$/).optional() })
      .refine((x) => !!x.password !== !!x.code, "Send a password or a code."), req.body);
    const u = userAuth(req).user;
    if (u.kind !== "person") throw forbidden("This account can't confirm this way");
    await assertSsoNotEnforced(ctx, u.email, u.id, "reauth_confirm");
    const how: StepUpMethod = b.password ? "password" : "email_code";
    const ok = b.password ? await checkPassword(u, b.password) : await consumeReauthCode(u.id, "passkey", b.code!);
    if (!ok) {
      await writeAudit(ctx.db, { userId: u.id, actor: `device:${userAuth(req).deviceId}`, action: "auth.reauth_failed", meta: { via: how } });
      throw new HttpError(403, "reauth_required", b.password ? "That isn't your password. Try again, or use a code we email you." : "That code is wrong or expired. Request a new one.", { methods: await stepUpMethods(ctx, u.id) });
    }
    await recordStepUp(ctx, u.id, userAuth(req).deviceId, how);
    await writeAudit(ctx.db, { userId: u.id, actor: `device:${userAuth(req).deviceId}`, action: "auth.reauth", meta: { via: how } });
    return reply.header("cache-control", "no-store").send({ recent: true, via: how });
  });
  // Confirm it's you with Google (QA-013: accounts with no password and no passkey). The page runs in a new window or the
  // system browser; the client polls GET /v1/me/reauth, which says whether THIS device confirmed within RECENT_AUTH_MS.
  app.post("/v1/me/reauth/google/start", { preHandler: hooks.requireUser, config: limit }, async (req) =>
    startGoogleReauth(ctx, userAuth(req).user, userAuth(req).deviceId));
  app.get("/v1/me/reauth", auth, async (req, reply) =>
    reply.header("cache-control", "no-store").send({ recent: (await recentAuthMethod(ctx, userAuth(req).user.id, userAuth(req).deviceId, undefined)) !== null }));
  // Older clients.
  app.post("/v1/me/delete-code", { preHandler: hooks.requireUser, config: limit }, async (req) => sendReauthCode(req, "delete"));

  // Account deletion (App Store 5.1.1(v)): the email in the body is the confirmation. Retention: services/account-deletion.ts.
  // A stolen bearer token (and the email, which is not a secret) must not be enough to destroy an account: the caller also
  // proves they hold the password or the emailed code. Passwordless accounts (Google, SSO, emailed code) use the code.
  app.delete("/v1/me", { preHandler: hooks.requireUser, config: limit }, async (req, reply) => {
    const b = parse(z.object({ email: z.string().trim().max(254), password: z.string().max(200).optional(), code: z.string().trim().regex(/^\d{6}$/).optional() }), req.body ?? {});
    const u = userAuth(req).user;
    if (b.email.toLowerCase() !== u.email.toLowerCase()) throw invalid("Type your account email to confirm.");
    let proven = false;
    if (b.password) proven = await checkPassword(u, b.password);
    if (!proven && b.code) proven = await consumeReauthCode(u.id, "delete", b.code);
    // An emailed code typed into the password field (a dialog reopened after "Email me a code" sends it as `password`).
    if (!proven && !b.code && b.password && /^\d{6}$/.test(b.password.trim())) proven = await consumeReauthCode(u.id, "delete", b.password.trim());
    // A code was typed (in its own field, or six digits in the password field) and it did not match: say so, instead of
    // telling the person to request one they just used.
    const triedCode = !!b.code || (!!b.password && /^\d{6}$/.test(b.password.trim()) && !u.passwordHash);
    if (!proven && triedCode) throw new HttpError(403, "reauth_required", "That code is wrong or expired. Request a new one.", { methods: u.passwordHash ? ["password", "email_code"] : ["email_code"] });
    if (!proven) throw new HttpError(403, "reauth_required", u.passwordHash ? "Enter your password, or the code we emailed you, to delete your account." : "Enter the code we emailed you to delete your account. Tap “Email me a code” first.", { methods: u.passwordHash ? ["password", "email_code"] : ["email_code"] });
    await deleteAccount(ctx, u, `user:${u.id}`, { background: ctx.env.ACCOUNT_DELETE_BACKGROUND });
    return reply.status(204).send();
  });

  // Set or change the password from a signed-in session. Proof: the current password, a recent sign-in on this device or a
  // passkey step-up (`proof`), or an emailed step-up code (`POST /v1/me/reauth-code {purpose:"password"}`). Changing an
  // existing password signs every OTHER device out (whoever knew the old one is out; this session is trusted and stays).
  app.post("/v1/me/password", { preHandler: hooks.requireUser, config: limit }, async (req) => {
    const b = parse(z.object({
      password: Password, current: z.string().max(200).optional(),
      code: z.string().trim().regex(/^\d{6}$/).optional(), proof: z.record(z.string(), z.unknown()).optional(),
    }), req.body);
    const u = userAuth(req).user;
    if (u.kind !== "person") throw forbidden("This account can't have a password");
    await assertSsoNotEnforced(ctx, u.email, u.id, "password_set");
    let how: string | null = null;
    if (await checkPassword(u, b.current)) how = "password";
    if (!how && b.code && await consumeReauthCode(u.id, "password", b.code)) how = "email_code";
    if (!how) how = await recentAuthMethod(ctx, u.id, userAuth(req).deviceId, b.proof);
    if (!how) {
      const hasPasskey = (await listPasskeys(ctx, u.id)).length > 0;
      const methods = [...(u.passwordHash ? ["password"] : []), "email_code", ...(hasPasskey ? ["passkey"] : [])];
      throw new HttpError(403, "reauth_required", b.current && u.passwordHash
        ? "That isn't your current password. Try again, or use an email code instead."
        : u.passwordHash ? "Enter your current password, or use an email code, to change it." : "Confirm it's you with an email code to set a password.", { methods });
    }
    const hash = await argon2.hash(b.password, { type: argon2.argon2id });
    // An emailed code proves the inbox from this very session (as POST /v1/auth/email/verify does), so it also confirms the address.
    const verify = !u.emailVerifiedAt && how === "email_code";
    const [row] = await ctx.db.update(users).set({ passwordHash: hash, ...(verify ? { emailVerifiedAt: new Date(ctx.clock.now()) } : {}) }).where(eq(users.id, u.id)).returning();
    await writeAudit(ctx.db, { userId: u.id, actor: `device:${userAuth(req).deviceId}`, action: u.passwordHash ? "auth.password_changed" : "auth.password_set", meta: { via: how } });
    if (verify) await writeAudit(ctx.db, { userId: u.id, actor: `device:${userAuth(req).deviceId}`, action: "auth.email_verified", meta: { via: "password_code" } });
    const [here] = await ctx.db.select({ name: devices.name }).from(devices).where(eq(devices.id, userAuth(req).deviceId));
    if (u.passwordHash) {
      // Same path as sign-out and password reset (revokeDevice: refresh tokens die, the edge drops the sockets). Paired
      // computers and browser extensions stay connected (their tokens are scoped, lib/auth.ts); platform-held runtime devices stay too.
      const others = await ctx.db.select({ id: devices.id }).from(devices)
        .where(and(eq(devices.userId, u.id), isNull(devices.revokedAt), ne(devices.id, userAuth(req).deviceId), ne(devices.publicKey, PLATFORM_HELD), notInArray(devices.platform, ["node", "browser"])));
      for (const d of others) await revokeDevice(ctx, d.id, "password_changed");
      await writeAudit(ctx.db, { userId: u.id, actor: `device:${userAuth(req).deviceId}`, action: "auth.password_changed_signout", meta: { devices: others.length } });
      notifySecurity(ctx, u, { kind: "password_changed", subject: "Your Vixi AI password was changed", what: "The password of your Vixi AI account was just changed. Every other signed-in app and browser was signed out; connected computers stay connected (remove any you do not recognise in Settings).", device: here?.name, ip: req.ip });
    } else {
      notifySecurity(ctx, u, { kind: "password_set", subject: "A password was added to your Vixi AI account", what: "A password was just added to your Vixi AI account. It can now be used to sign in.", device: here?.name, ip: req.ip });
    }
    return { user: userDto(row!) };
  });

  // ---- Download my data (services/account-export.ts) ----
  app.post("/v1/account/export", { preHandler: hooks.requireUser, config: limit }, async (req, reply) => {
    const r = await requestExport(ctx, userAuth(req).user, userAuth(req).deviceId);
    return reply.status(r.created ? 202 : 200).send(r.record);
  });
  app.get("/v1/account/export", auth, async (req, reply) => reply.header("cache-control", "no-store").send(await currentExport(ctx, userAuth(req).user.id)));
  app.get<{ Params: { id: string } }>("/v1/account/export/:id/download", auth, async (req, reply) => {
    const { body, filename } = await downloadExport(ctx, userAuth(req).user.id, parse(z.string().uuid(), req.params.id), userAuth(req).deviceId);
    return reply.header("content-type", "application/zip").header("content-disposition", `attachment; filename="${filename}"`)
      .header("cache-control", "private, no-store").send(body);
  });

  app.get("/v1/devices", auth, async (req) => {
    // Signed-out devices are history, not "Signed in": hide them unless asked (?include=revoked).
    const q = parse(z.object({ include: z.enum(["revoked"]).optional() }), req.query ?? {});
    const all = q.include === "revoked";
    const rows = await ctx.db.select().from(devices).where(all ? eq(devices.userId, userAuth(req).user.id) : and(eq(devices.userId, userAuth(req).user.id), isNull(devices.revokedAt))).orderBy(desc(devices.createdAt));
    // `replacedBy` (computed, never stored): an offline browser device a newer one of the same os and base name took over after
    // a re-install of the extension. Clients fold those away; nothing is revoked here.
    const browsers = rows.filter((d) => d.platform === "browser" && !d.revokedAt);
    const online = browsers.length > 1 ? await devicesOnline(ctx, browsers) : null;
    const replaced = online ? replacedBy(browsers, (id) => online.get(id)) : null;
    return rows.map((d) => ({ ...deviceDto(d, userAuth(req).deviceId), current: d.id === userAuth(req).deviceId, ...(replaced?.has(d.id) ? { replacedBy: replaced.get(d.id) } : {}) }));
  });

  // Rename one of the caller's own devices or paired computers (the name shows in Devices, approvals and audit).
  app.patch<{ Params: { id: string } }>("/v1/devices/:id", auth, async (req) => {
    const id = parse(z.string().uuid(), req.params.id);
    const b = parse(z.object({ name: z.string().trim().min(1).max(80).refine((n) => !/[\u0000-\u001f\u007f‪-‮⁦-⁩]/.test(n), "name can't contain control characters") }), req.body);
    await assertDeviceNameFree(ctx.db, userAuth(req).user.id, id, b.name); // 409 name_taken
    const [d] = await ctx.db.update(devices).set({ name: b.name }).where(and(eq(devices.id, id), eq(devices.userId, userAuth(req).user.id), isNull(devices.revokedAt))).returning();
    if (!d) throw notFound("Device not found");
    await writeAudit(ctx.db, { userId: userAuth(req).user.id, actor: `device:${userAuth(req).deviceId}`, action: "device.rename", target: d.id, meta: { name: b.name } });
    await announceComputerChange(ctx, d);
    return { ...deviceDto(d, userAuth(req).deviceId), current: d.id === userAuth(req).deviceId };
  });

  app.delete<{ Params: { id: string } }>("/v1/devices/:id", auth, async (req, reply) => {
    const id = parse(z.string().uuid(), req.params.id);
    const [d] = await ctx.db.select().from(devices).where(and(eq(devices.id, id), eq(devices.userId, userAuth(req).user.id)));
    if (!d) throw notFound("Device not found");
    if (d.revokedAt) return reply.status(204).send(); // already removed: a no-op (no second audit row, no re-announce)
    await revokeDevice(ctx, d.id, "user_revoked");
    await writeAudit(ctx.db, { userId: userAuth(req).user.id, actor: `device:${userAuth(req).deviceId}`, action: "device.revoke", target: d.id });
    return reply.status(204).send();
  });

  // Push token for one of the caller's own devices (the mobile app registers its Expo, APNs or FCM push token after sign-in).
  app.post<{ Params: { id: string } }>("/v1/devices/:id/push-token", auth, async (req, reply) => {
    const id = parse(z.string().uuid(), req.params.id);
    const b = parse(z.object({ token: z.string().min(10).max(4096), provider: z.enum(PUSH_PROVIDERS).default("expo"), localEventReminders: z.boolean().optional() }), req.body);
    if (!validPushToken(b.provider, b.token)) throw invalid(`token is not a valid ${({ expo: "Expo", apns: "APNs", fcm: "FCM", webpush: "web push" })[b.provider]} push token`);
    const [d] = await ctx.db.select().from(devices).where(and(eq(devices.id, id), eq(devices.userId, userAuth(req).user.id), isNull(devices.revokedAt)));
    if (!d) throw notFound("Device not found");
    const [prevTok] = await ctx.db.select({ local: pushTokens.localEventReminders }).from(pushTokens).where(eq(pushTokens.deviceId, d.id)); // docs/TIME.md: kept across token refreshes
    await registerPushToken(ctx, userAuth(req).user.id, d.id, b.token, b.provider);
    if (typeof b.localEventReminders === "boolean" || prevTok?.local) await ctx.db.update(pushTokens).set({ localEventReminders: typeof b.localEventReminders === "boolean" ? b.localEventReminders : true }).where(eq(pushTokens.deviceId, d.id));
    await writeAudit(ctx.db, { userId: userAuth(req).user.id, actor: `device:${userAuth(req).deviceId}`, action: "device.push_token", target: d.id, meta: { provider: b.provider } });
    return reply.status(204).send();
  });
  // Browsers subscribe to web push with this VAPID public key (404 = web push not configured on this deployment).
  app.get("/v1/push/vapid", async (_req, reply) => {
    if (!ctx.env.VAPID_PUBLIC_KEY || !ctx.env.VAPID_PRIVATE_KEY) throw notFound("Web push is not configured");
    return reply.header("cache-control", "public, max-age=3600").send({ publicKey: ctx.env.VAPID_PUBLIC_KEY });
  });
  app.delete<{ Params: { id: string } }>("/v1/devices/:id/push-token", auth, async (req, reply) => {
    const id = parse(z.string().uuid(), req.params.id);
    // Idempotent for the caller's own device (204 with or without a token); someone else's or no device is 404.
    const [own] = await ctx.db.select({ id: devices.id }).from(devices).where(and(eq(devices.id, id), eq(devices.userId, userAuth(req).user.id)));
    if (!own) throw notFound("Device not found");
    await ctx.db.delete(pushTokens).where(and(eq(pushTokens.deviceId, id), eq(pushTokens.userId, userAuth(req).user.id)));
    return reply.status(204).send();
  });

  app.get("/v1/instance", auth, async (req) => ctx.orchestrator.state(userAuth(req).user.id));
  // At capacity the person is in line: not an error. 202 + the asleep state with `queue` (position, ETA); calling wake
  // again (clients do every 30 s) keeps the place. The edge's internal wake keeps the 429 (its held requests rely on it).
  app.post("/v1/instance/wake", auth, async (req, reply) => {
    const uid = userAuth(req).user.id;
    try { return await ctx.orchestrator.wake(uid, `device:${userAuth(req).deviceId}`); } catch (err) {
      if (!isCapacity(err)) throw err;
      return reply.status(202).send(await ctx.orchestrator.state(uid));
    }
  });
  app.post("/v1/instance/sleep", auth, async (req) => {
    const b = parse(z.object({ force: z.boolean().optional() }), req.body);
    return ctx.orchestrator.sleep(userAuth(req).user.id, { force: b.force, actor: `device:${userAuth(req).deviceId}`, reason: "user" });
  });

  app.get("/v1/settings", auth, async (req) => getSettings(ctx.db, userAuth(req).user.id));
  // Chat notifications (docs/NOTIFICATIONS.md): one change at a time (global / event / workspace / project / chat), then
  // every open screen of the person follows (settings.notify).
  // `projectChats`: the chats of projects that have an override (the apps' own local notices resolve the project level too).
  app.get("/v1/settings/notify", auth, async (req) => {
    const notify = (await getSettings(ctx.db, userAuth(req).user.id)).notify;
    return { ...notify, projectChats: await projectChatsOf(ctx, userAuth(req).user.id, Object.keys(notify.projects)) };
  });
  app.patch("/v1/settings/notify", auth, async (req) => {
    const uid = userAuth(req).user.id;
    const notify = await patchNotifyPrefs(ctx.db, uid, req.body);
    await ctx.events.event(uid, "settings.notify", notify).catch(() => 0);
    return notify;
  });
  app.patch("/v1/settings", auth, async (req) => {
    // `proof` (passkey step-up assertion), `password` and `code` (emailed, purpose "auto") only confirm the person for an
    // Auto-mode loosening; never stored.
    if (req.body != null && (typeof req.body !== "object" || Array.isArray(req.body))) throw invalid("Settings must be a JSON object");
    const { proof, password, code, ...body } = { ...((req.body ?? {}) as Record<string, unknown>) };
    const uid = userAuth(req).user.id;
    // Plan gates (docs/BILLING.md): turning these ON needs Pro; turning them off is always allowed.
    if (typeof body.keepAwakeUntil === "string" && Date.parse(body.keepAwakeUntil) > ctx.clock.now()) await requireFeature(ctx.db, uid, "keepAwake", ctx.clock.now());
    if (body.bestOfTwo === true) await requireFeature(ctx.db, uid, "bestOfTwo", ctx.clock.now());
    // Auto mode (docs/AUTO-MODE.md): allowing a risky action to run without asking needs a human proof, so the agent can never
    // widen its own permissions. Raising a spending limit needs the same proof (a stolen session must not lift its own
    // ceiling). Tightening either is instant. reviewMode is the per-chat mode switch: never gated here.
    let loosened = false;
    const capKeys = (["spendCapPerTxn", "spendCapMonthly"] as const).filter((k) => k in body);
    if ("autoAllow" in body || capKeys.length) {
      const cur = await getSettings(ctx.db, uid);
      const next = AutoAllow.safeParse(body.autoAllow);
      loosened = "autoAllow" in body && next.success && loosensAutoAllow(cur.autoAllow, next.data);
      const raises = capKeys.some((k) => typeof body[k] === "number" && (body[k] as number) > cur[k]);
      if (loosened || raises) {
        const u = userAuth(req).user;
        let how: string | null = await recentAuthMethod(ctx, uid, userAuth(req).deviceId, proof);
        if (!how && await checkPassword(u, password)) how = "password";
        if (!how && typeof code === "string" && /^\d{6}$/.test(code.trim()) && await consumeReauthCode(uid, "auto", code.trim())) how = "email_code";
        if (!how) {
          // Every account has a way that works here: a passkey or the password when it has one, Google for a Google
          // account without a password, and always a code mailed to the account address (QA-013: Google-only accounts had none).
          const hasPasskey = (await listPasskeys(ctx, uid)).length > 0;
          const ways: Array<[string, string]> = [
            ...(hasPasskey ? [["passkey", "use your passkey"] as [string, string]] : []),
            ...(await googleReauthOffered(ctx, u) ? [["google", "confirm with Google"] as [string, string]] : []),
            ...(u.passwordHash ? [["password", "enter your password"] as [string, string]] : []),
            ["email_code", "use a code we email you"],
          ];
          const said = ways.length > 1 ? `${ways.slice(0, -1).map((w) => w[1]).join(", ")} or ${ways[ways.length - 1]![1]}` : ways[0]![1];
          // The limits message also names the way every client version has: a fresh sign-in on this device.
          throw new HttpError(403, "reauth_required", loosened
            ? `To let Vixi do more on its own, confirm it's you: ${said}.`
            : `To raise a spending limit, confirm it's you: ${said}. Signing out and back in on this device also works for the next 10 minutes.`,
          { methods: ways.map((w) => w[0]), reason: loosened ? "auto_allow" : "spend_limit" });
        }
      }
    }
    // The default coding engine must be connected (a stored but unusable choice would be silently ignored).
    if (body.codingDefaultEngine != null) {
      const conns = await listConnections(ctx, uid);
      const err = engineChoiceError(body.codingDefaultEngine, (id) => conns.find((c) => c.id === id)?.state ?? "not_connected");
      if (err) throw err;
    }
    const s = await patchSettings(ctx.db, uid, body, ctx.clock.now());
    // The Settings-owned Morning brief runs at the same local time in the new zone (calendar/morning-brief.ts).
    if ("timeZone" in body) await followTimeZone(ctx, uid).catch((e) => ctx.log.warn({ err: String(e), userId: uid }, "morning brief tz follow failed"));
    // Open payment requests carry their limit state: refresh it on every device when limits change.
    if (["spendCapPerTxn", "spendCapMonthly", "currency"].some((k) => k in body)) await republishOpen(ctx, uid);
    // What the running agent enforces (approvals, auto mode, limits, engine): apply now, not at its next poll (~60 s),
    // whatever client made the change.
    if (["reviewMode", "autoAllow", "spendCapPerTxn", "spendCapMonthly", "currency", "codingDefaultEngine", "compactionLimit"].some((k) => k in body)) await ctx.orchestrator.refreshInstance(uid, ["settings"]);
    await writeAudit(ctx.db, { userId: uid, actor: `device:${userAuth(req).deviceId}`, action: "settings.update", meta: { keys: Object.keys(body) } });
    if ("autoAllow" in body) await writeAudit(ctx.db, { userId: uid, actor: `device:${userAuth(req).deviceId}`, action: "settings.auto_allow", meta: { loosened, allowed: autoAllowList(s.autoAllow) } });
    return s;
  });

  app.get("/v1/audit", auth, async (req) => listAudit(ctx.db, userAuth(req).user.id, 200, userAuth(req).deviceId));

  // ---- node pairing (B5) ----
  app.post("/v1/nodes/pair/start", { config: limit }, async (req) => {
    // The name and OS are shown on the "Allow this computer?" consent page: control and bidi-override characters could scramble or
    // spoof the question, so they are removed here (TST-crit-multidevice-w3-007).
    const clean = (max: number) => z.string().max(200).transform((v) => v.replace(/[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩﻿]/g, "").trim()).pipe(z.string().min(1).max(max));
    const b = parse(z.object({ name: clean(80), os: clean(40), publicKey: z.string().regex(/^[A-Za-z0-9_-]{43}$/) }), req.body);
    const now = ctx.clock.now();
    await purgeOldPairings(ctx);
    // Who is asking, for the approve screen ("is this the device I just started connecting?").
    const [p] = await ctx.db.insert(nodePairings).values({
      code: pairCode(), name: b.name, os: b.os, publicKey: b.publicKey, requesterIp: req.ip ?? null, requesterAgent: coarseAgent(req.headers["user-agent"]),
      expiresAt: new Date(now + PAIR_TTL_MS), createdAt: new Date(now),
    }).returning();
    return { code: p!.code, pairingId: p!.id, expiresIn: PAIR_TTL_MS / 1000 };
  });

  app.post("/v1/nodes/pair/poll", { config: { rateLimit: { max: 120, timeWindow: "1 minute" } } }, async (req) => {
    const b = parse(z.object({ pairingId: z.string().uuid() }), req.body);
    const [p] = await ctx.db.select().from(nodePairings).where(eq(nodePairings.id, b.pairingId));
    if (!p) throw notFound("Pairing not found");
    if (p.state === "pending") return { state: p.expiresAt.getTime() < ctx.clock.now() ? "expired" : "pending" };
    if (p.state === "expired") return { state: "expired" };
    if (p.state === "delivered") return redeliverPairing(ctx, p); // tokens again for 2 minutes (a lost response), then none
    // approved → deliver tokens (the same pairingId may fetch a fresh pair for 2 minutes: services/pairing.ts).
    const [claimed] = await ctx.db.update(nodePairings).set({ state: "delivered" }).where(and(eq(nodePairings.id, p.id), eq(nodePairings.state, "approved"))).returning();
    if (!claimed) return { state: "approved", deviceId: p.deviceId };
    await markPairingDelivered(ctx, p.id);
    const [user] = await ctx.db.select().from(users).where(eq(users.id, p.userId!));
    const [device] = await ctx.db.select().from(devices).where(eq(devices.id, p.deviceId!));
    const r = await authResult(ctx, user!, device!);
    return { state: "approved", accessToken: r.accessToken, refreshToken: r.refreshToken, deviceId: device!.id };
  });

  // Computers the person paired. The platform's own runtime devices (a teammate's or a workflow's: platform "node", publicKey
  // platform-held, made by control) are not computers: they must never use up the Free plan's one computer.
  const pairedComputers = (db: Pick<typeof ctx.db, "select">, userId: string) =>
    db.select({ id: devices.id }).from(devices).where(and(eq(devices.userId, userId), eq(devices.platform, "node"), ne(devices.publicKey, PLATFORM_HELD), isNull(devices.revokedAt)));

  // One computer on Free and Plus; more need Pro (docs/BILLING.md). Browsers never count. null = pairing is allowed.
  async function computerLimit(db: typeof ctx.db, userId: string, os: string, now: number) {
    if (isBrowserOs(os)) return null;
    const nodes = await pairedComputers(db, userId);
    if (nodes.length < 1) return null;
    const message = await featureGate(db, userId, "multipleComputers", now);
    return message ? { feature: "multipleComputers" as const, message } : null;
  }

  // What a pending code would connect (the web approve page names it before Allow). No tokens; rate-limited against guessing.
  app.get<{ Querystring: { code?: string } }>("/v1/nodes/pair/info", { ...auth, config: { rateLimit: { max: 30, timeWindow: "1 minute" } } }, async (req) => {
    const code = normalizeCode(parse(PairCode, req.query.code ?? ""));
    const now = ctx.clock.now();
    const [p] = await ctx.db.select().from(nodePairings)
      .where(and(eq(nodePairings.code, code), eq(nodePairings.state, "pending"), gt(nodePairings.expiresAt, new Date(now))));
    if (!p) throw notFound("Code not found or expired");
    return { name: p.name, os: p.os, expiresIn: Math.max(0, Math.floor((p.expiresAt.getTime() - now) / 1000)), platform: isBrowserOs(p.os) ? "browser" : "node",
      limit: (await pairedDeviceWithKey(ctx.db, userAuth(req).user.id, p.publicKey, "node")) ? null : await computerLimit(ctx.db, userAuth(req).user.id, p.os, now),
      // Additive: where the code was requested from. Approve screens show it with "Only allow this if you just started
      // connecting a device yourself".
      requester: { ip: p.requesterIp, agent: p.requesterAgent } };
  });

  // Rate-limited like /info: a signed-in attacker must not be able to try codes in bulk.
  app.post("/v1/nodes/pair/approve", { ...auth, config: { rateLimit: { max: 20, timeWindow: "1 minute" } } }, async (req) => {
    const b = parse(z.object({ code: PairCode }), req.body);
    // Only a person's own app or web session may approve: a paired computer or browser (or its stolen token) must never be
    // able to add more devices to the account.
    const [approver] = await ctx.db.select({ platform: devices.platform }).from(devices).where(eq(devices.id, userAuth(req).deviceId));
    if (!approver || approver.platform === "node" || approver.platform === "browser") throw forbidden("Open Vixi AI on your phone or in your browser, signed in as yourself, to allow a new device.");
    const code = normalizeCode(b.code);
    const now = ctx.clock.now();
    const [p] = await ctx.db.select().from(nodePairings)
      .where(and(eq(nodePairings.code, code), eq(nodePairings.state, "pending"), gt(nodePairings.expiresAt, new Date(now))));
    if (!p) throw notFound("Code not found or expired");
    const userId = userAuth(req).user.id;
    // Browsers (Hermes for Chrome, Safari…) pair through the same flow but are their own platform (docs/BROWSER.md)
    // and don't count toward the computer limit.
    const browser = isBrowserOs(p.os);
    // One computer on Free and Plus; more need Pro (docs/BILLING.md). Count + insert under a per-user advisory lock so
    // two approvals at once can't both see zero computers.
    const d = await ctx.db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${userId}, 7321))`);
      // A concurrent approval of the same code may have finished while this one waited for the lock: that is a conflict, not a plan limit.
      const [still] = await tx.select({ id: nodePairings.id }).from(nodePairings).where(and(eq(nodePairings.id, p.id), eq(nodePairings.state, "pending")));
      if (!still) throw conflict("Pairing already handled");
      // The same machine pairing again (same device key): its row is reused, and it is not one more computer.
      const prior = await pairedDeviceWithKey(tx, userId, p.publicKey, browser ? "browser" : "node");
      if (!browser && !prior) {
        const nodes = await pairedComputers(tx, userId);
        if (nodes.length >= 1) await requireFeature(ctx.db, userId, "multipleComputers", ctx.clock.now());
      }
      const [dev] = prior ? await tx.update(devices).set({ os: p.os.toLowerCase() }).where(eq(devices.id, prior.id)).returning() : await tx.insert(devices).values({
        userId, name: await uniqueDeviceName(tx, userId, p.name, browser ? "browser" : "node"), platform: browser ? "browser" : "node", os: p.os.toLowerCase(), publicKey: p.publicKey, createdAt: new Date(now),
      }).returning();
      const [ok] = await tx.update(nodePairings).set({ state: "approved", userId, deviceId: dev!.id })
        .where(and(eq(nodePairings.id, p.id), eq(nodePairings.state, "pending"))).returning();
      if (!ok) throw conflict("Pairing already handled"); // rolls back the device insert
      return dev!;
    });
    await writeAudit(ctx.db, { userId, actor: `device:${userAuth(req).deviceId}`, action: browser ? "browser.pair" : "node.pair", target: d.id, meta: { name: d.name, os: p.os, requesterIp: p.requesterIp, requesterAgent: p.requesterAgent } });
    notifySecurity(ctx, userAuth(req).user, {
      kind: "device_paired", subject: browser ? "A browser was connected to your Vixi AI account" : "A computer was connected to your Vixi AI account",
      what: `${browser ? "A browser" : "A computer"} was just connected to your Vixi AI account. Vixi can now work on it. If you didn't connect it, remove it under Devices.`,
      device: `${d.name} (${p.os}${p.requesterAgent ? `, ${p.requesterAgent}` : ""})`, ip: p.requesterIp,
    });
    const connectionId = browser ? (p.os.toLowerCase() === "safari" ? "safari" : "chrome") : "computers";
    const conn = (await listConnections(ctx, userId)).find((c) => c.id === connectionId);
    await ctx.events.event(userId, "connection", conn ?? { id: connectionId, state: "connected", account: d.name });
    return { deviceId: d.id, name: d.name };
  });
}
