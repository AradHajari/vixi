import { timingSafeEqual } from "node:crypto";
// W3.2 auth: password, magic link, OAuth sign-in (Google when configured), refresh with device signature, logout.
import { verify as verifySig } from "@hermes/client";
import { DeviceInfo, refreshSigningString } from "@hermes/protocol";
import argon2 from "argon2";
import { and, desc, eq, gt, isNotNull, isNull, lt, ne, or, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Ctx } from "../context";
import { connectionFlows, devices, magicCodes, passkeys, refreshTokens, users } from "../db/schema";
import { type AuthHooks, authResult, devEchoAllowed, type DeviceRow, isDeletedAccountEmail, revokeDevice, revokeDevices, type UserRow, userDto, userAuth } from "../lib/auth";
import { hmac, numericCode, pkce, randomToken, sha256 } from "../lib/crypto";
import { clientUpdateRequired, conflict, HttpError, IDP_INITIATED_MESSAGE, invalid, notConfigured, notFound, unauthorized, upstream } from "../lib/errors";
import { passkeySignInOptions, passkeySignInVerify } from "../services/passkeys";
import { parse } from "../lib/validate";
import { recoversRotatedToken } from "../lib/refresh-reuse";
import { writeAudit } from "../services/audit";
import { applyEntitlements } from "../services/entitlements";
import { AGENT_EMAIL_DOMAIN, autoJoin } from "../lib/org";
import { assertMayRegister } from "../services/self-hosted";
import { assertSsoNotEnforced } from "@closed";
import { bumpCounter, finishGoogleReauth, GOOGLE_OAUTH, googleClaims, REAUTH_GOOGLE, reauthPage } from "../services/reauth";
import { notifySecurity } from "../services/email";
import { redisKey } from "../lib/redis";

/** Deleted accounts are tombstoned at deleted.invalid (services/account-deletion.ts); nobody can sign in or up as one. */
export const Email = z.string().trim().toLowerCase().email().max(254).refine((e) => !e.endsWith("@deleted.invalid"), "This email address can't be used");
export const Password = z.string().min(8).max(200);
export const Name = z.string().trim().min(1).max(80);
const MAGIC_TTL_MS = 10 * 60_000;
const MAGIC_MAX_ATTEMPTS = 5;
/** Codes one requester (IP) may have sent to one address per window. Keyed by address AND requester, so a stranger asking for
 *  codes to someone else's address uses up their own bucket, not the owner's. */
const MAGIC_SENDS_PER_WINDOW = 5;
/** Ceiling for one address across all requesters: bounds inbox flooding and how many codes can be live at once. */
const MAGIC_SENDS_PER_ADDRESS = 15;
const MAGIC_SEND_WINDOW_MS = 15 * 60_000;
/** Wrong codes one address may collect in MAGIC_FAIL_WINDOW_MS before code sign-in for it locks until the window passes
 *  (a 6-digit code survives 5 tries per code; this caps the tries across fresh codes). */
const MAGIC_FAIL_MAX = 100;
const MAGIC_FAIL_WINDOW_MS = 24 * 3_600_000;
/** A refresh token nobody used for this long is dead: an abandoned device does not stay signed in forever. */
const REFRESH_IDLE_MS = 90 * 86_400_000;
const SKEW_S = 120;
const REUSE_GRACE_MS = 60_000;

// Used to equalize timing when the account does not exist.
let dummyHash: Promise<string> | null = null;
const dummy = () => (dummyHash ??= argon2.hash(randomToken(16), { type: argon2.argon2id }));

/** Sign-in only mints app/web devices; `node` and `browser` devices come from the pairing flow (or the platform itself). */
export const SignInDevice = DeviceInfo.extend({ platform: z.enum(["ios", "android", "web", "desktop"]) });

function safeEqual(a: string, b: string) {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/** The live device for this key (renamed and touched), or a new one. `created` = a new device row was minted. Only a real
 *  sign-in calls this, so it stamps `authenticatedAt` (what the recent-sign-in step-up reads); pairing never does. */
export async function findOrCreateDevice(ctx: Ctx, userId: string, info: DeviceInfo): Promise<{ device: DeviceRow; created: boolean }> {
  // A sign-in racing the account's deletion must not leave a live device (and refresh token) on the tombstone.
  const [owner] = await ctx.db.select({ email: users.email }).from(users).where(eq(users.id, userId));
  if (!owner || isDeletedAccountEmail(owner.email)) throw unauthorized("Account deleted");
  const [existing] = await ctx.db.select().from(devices)
    .where(and(eq(devices.userId, userId), eq(devices.publicKey, info.publicKey), isNull(devices.revokedAt)));
  const now = new Date(ctx.clock.now());
  if (existing) {
    const [d] = await ctx.db.update(devices).set({ name: info.name, platform: info.platform, lastSeenAt: now, authenticatedAt: now }).where(eq(devices.id, existing.id)).returning();
    return { device: d!, created: false };
  }
  const [d] = await ctx.db.insert(devices).values({ userId, name: info.name, platform: info.platform, publicKey: info.publicKey, lastSeenAt: now, createdAt: now, authenticatedAt: now }).returning();
  return { device: d!, created: true };
}

export async function promoteIfAdmin(ctx: Ctx, u: UserRow): Promise<UserRow> {
  if (u.role !== "admin" && ctx.env.ADMIN_EMAILS.map((e) => e.toLowerCase()).includes(u.email)) {
    const [r] = await ctx.db.update(users).set({ role: "admin" }).where(eq(users.id, u.id)).returning();
    await writeAudit(ctx.db, { userId: u.id, actor: "system", action: "user.promote_admin" });
    // Admin = complimentary Pro: the model key gets Pro's models now, not at the next billing reconcile (5 min).
    await applyEntitlements(ctx, u.id, "system:promote_admin").catch((err) => ctx.log.warn({ err: String(err), userId: u.id }, "admin entitlements failed"));
    return r!;
  }
  return u;
}

/**
 * "I am 16 or older" (privacy policy). Clients that have the checkbox send `ageConfirmed: true`; an explicit false is
 * always refused. Until every client sends it, absence is accepted and recorded (REQUIRE_AGE_CONFIRMED=1 flips that).
 */
const AgeConfirmed = z.boolean().optional();
function checkAge(ctx: Ctx, age: boolean | undefined) {
  if (age === false || (age === undefined && ctx.env.REQUIRE_AGE_CONFIRMED)) throw invalid("You need to confirm you are 16 or older to create an account");
}

/** Agent (AI teammate) addresses are ours; nobody can sign up with one. */
export function assertUsableEmail(email: string) {
  if (email.endsWith(`@${AGENT_EMAIL_DOMAIN}`) || email.endsWith(`.${AGENT_EMAIL_DOMAIN}`)) throw invalid("This email address can't be used to sign up");
}

/** The only place a sign-up creates an account (no password = the caller just proved the address). */
async function createUser(ctx: Ctx, email: string, name: string, passwordHash: string | null, age?: boolean): Promise<UserRow> {
  checkAge(ctx, age);
  assertUsableEmail(email);
  await assertMayRegister(ctx, email, passwordHash === null);
  const role = ctx.env.ADMIN_EMAILS.map((e) => e.toLowerCase()).includes(email) ? "admin" : "user";
  const at = new Date(ctx.clock.now());
  const [u] = await ctx.db.insert(users).values({ email, name, passwordHash, role, emailVerifiedAt: passwordHash ? null : at, createdAt: at }).onConflictDoNothing().returning();
  if (!u) throw conflict("An account with this email already exists");
  await writeAudit(ctx.db, { userId: u.id, actor: "user", action: "user.signup", meta: { ageConfirmed: age ?? null } });
  ctx.orchestrator.provisionInBackground(u.id);
  return u;
}

async function ensureInstance(ctx: Ctx, userId: string) {
  const row = await ctx.orchestrator.get(userId);
  if (!row) ctx.orchestrator.provisionInBackground(userId);
}

/**
 * The person just proved they own the address. If the account was only ever created with a password nobody verified,
 * whoever set that password may be an attacker who pre-registered the victim's email: drop the password, any passkey added
 * from such a session and every existing session before this sign-in continues. `clearedPassword` tells the caller to say so
 * (AuthResult.notice) and offer a new password; the owner who set the password themselves avoids this by confirming the
 * address from their own session first (POST /v1/auth/email/verify).
 */
export async function markEmailVerified(ctx: Ctx, user: UserRow, o: { notify?: boolean } = {}): Promise<{ user: UserRow; clearedPassword: boolean }> {
  if (user.emailVerifiedAt) return { user, clearedPassword: false };
  const takeover = !!user.passwordHash;
  if (takeover) {
    const old = await ctx.db.select({ id: devices.id }).from(devices).where(and(eq(devices.userId, user.id), isNull(devices.revokedAt)));
    await revokeDevices(ctx, old.map((d) => d.id), "email_verified_takeover");
    // A passkey can only exist here if it was registered from a session the unverified password minted: same trust, same fate.
    const keys = await ctx.db.delete(passkeys).where(eq(passkeys.userId, user.id)).returning({ id: passkeys.id });
    await writeAudit(ctx.db, { userId: user.id, actor: "system", action: "auth.unverified_password_cleared", meta: { devices: old.length, passkeys: keys.length } });
  }
  const [u] = await ctx.db.update(users).set({ emailVerifiedAt: new Date(ctx.clock.now()), ...(takeover ? { passwordHash: null } : {}) }).where(eq(users.id, user.id)).returning();
  if (takeover && o.notify !== false) {
    await ctx.email.sendNotice?.(u!.email, {
      kind: "password_cleared", subject: "Your Vixi AI password was removed",
      text: "Someone just confirmed this email address by signing in to Vixi AI with an emailed code, Google or single sign-on. "
        + "The password on this account was set before the address was confirmed, so for your security we removed it and signed out every other device. "
        + "If that was you, choose a new password in Settings, or keep signing in with email codes. If it wasn't you, sign in with an email code and review your devices.",
      url: `${ctx.env.HERMES_WEB_URL.replace(/\/$/, "")}/app/settings#password`,
    }).catch((err) => ctx.log.warn({ err: String(err) }, "password_cleared notice failed"));
  }
  return { user: u!, clearedPassword: takeover };
}

/** Wrong codes entered for `email` inside the lock window (attempts count failures only: a success gives its attempt back). */
async function magicFailures(ctx: Ctx, email: string, now: number): Promise<{ n: number; retryAfterSec: number }> {
  const [f] = await ctx.db.select({ n: sql<number>`coalesce(sum(${magicCodes.attempts}), 0)::int`, first: sql<Date | null>`min(${magicCodes.createdAt}) filter (where ${magicCodes.attempts} > 0)` }).from(magicCodes)
    .where(and(eq(magicCodes.email, email), gt(magicCodes.createdAt, new Date(now - MAGIC_FAIL_WINDOW_MS))));
  const first = f?.first ? new Date(f.first).getTime() : now;
  return { n: f?.n ?? 0, retryAfterSec: Math.max(60, Math.ceil((first + MAGIC_FAIL_WINDOW_MS - now) / 1000)) };
}
function magicLocked(retryAfterSec: number) {
  return new HttpError(429, "rate_limited", `Too many attempts with wrong codes for this address. Sign in another way, or try a code again in about ${Math.ceil(retryAfterSec / 3600)} h.`, { retryAfterSec });
}

/**
 * Claims one attempt at the emailed codes for `email` and consumes them when one matches. Every still-valid code works (a
 * resend does not kill the one already in the inbox); a match uses up all of them. Shared by every route that accepts a
 * sign-in code (sign-in, password reset, confirm-from-session) so there is one place to audit.
 */
export async function claimEmailCode(ctx: Ctx, email: string, code: string): Promise<void> {
  const now = ctx.clock.now();
  const live = await ctx.db.select().from(magicCodes)
    .where(and(eq(magicCodes.email, email), isNull(magicCodes.usedAt), gt(magicCodes.expiresAt, new Date(now))))
    .orderBy(desc(magicCodes.createdAt)).limit(MAGIC_SENDS_PER_ADDRESS);
  const newest = live[0];
  if (!newest) throw unauthorized("Code expired; request a new one");
  const failed = await magicFailures(ctx, email, now);
  if (failed.n >= MAGIC_FAIL_MAX) throw magicLocked(failed.retryAfterSec);
  // Atomic claim of one attempt (on the newest code): concurrent guesses can't all read the same counter.
  const [claimed] = await ctx.db.update(magicCodes).set({ attempts: sql`${magicCodes.attempts} + 1` })
    .where(and(eq(magicCodes.id, newest.id), lt(magicCodes.attempts, MAGIC_MAX_ATTEMPTS))).returning({ id: magicCodes.id });
  if (!claimed) throw unauthorized("Too many attempts; request a new code");
  const hash = hmac(ctx.env.JWT_SECRET, `${email}:${code}`);
  const row = live.find((r) => safeEqual(hash, r.codeHash));
  if (!row) throw unauthorized("Wrong code");
  // Single use even under a race: only the request that flips usedAt wins.
  const [used] = await ctx.db.update(magicCodes).set({ usedAt: new Date(now) }).where(and(eq(magicCodes.id, row.id), isNull(magicCodes.usedAt))).returning({ id: magicCodes.id });
  if (!used) throw unauthorized("Code expired; request a new one");
  // A success is not a failed attempt, and the address's other live codes die with the one used.
  await ctx.db.update(magicCodes).set({ attempts: sql`greatest(${magicCodes.attempts} - 1, 0)` }).where(eq(magicCodes.id, newest.id));
  await ctx.db.update(magicCodes).set({ usedAt: new Date(now) }).where(and(eq(magicCodes.email, email), isNull(magicCodes.usedAt)));
}

/**
 * Emails a fresh 6-digit code to `email`; codes already sent stay valid until they expire. Send limits: per address +
 * requesting IP (so someone else asking for codes cannot starve the owner), under a higher per-address ceiling. No codes go
 * out while the address is locked for wrong codes. Returns the code for the dev echo.
 */
async function sendEmailCode(ctx: Ctx, email: string, ip: string | undefined): Promise<string> {
  const code = numericCode();
  const now = ctx.clock.now();
  const ipHash = ip ? hmac(ctx.env.JWT_SECRET, `magic-ip:${ip}`).slice(0, 32) : "";
  const mine = sql`coalesce(${magicCodes.ipHash}, '') = ${ipHash}`;
  const [sent] = await ctx.db.select({
    n: sql<number>`count(*)::int`, first: sql<Date | null>`min(${magicCodes.createdAt})`,
    mine: sql<number>`(count(*) filter (where ${mine}))::int`, firstMine: sql<Date | null>`min(${magicCodes.createdAt}) filter (where ${mine})`,
  }).from(magicCodes).where(and(eq(magicCodes.email, email), gt(magicCodes.createdAt, new Date(now - MAGIC_SEND_WINDOW_MS))));
  const over = (sent?.mine ?? 0) >= MAGIC_SENDS_PER_WINDOW ? sent!.firstMine : (sent?.n ?? 0) >= MAGIC_SENDS_PER_ADDRESS ? sent!.first : null;
  if (over) {
    const wait = Math.max(30, Math.ceil((new Date(over).getTime() + MAGIC_SEND_WINDOW_MS - now) / 1000));
    throw new HttpError(429, "rate_limited", "Too many codes were requested for this address. Wait a few minutes, or use the latest code we sent.", { retryAfterSec: wait });
  }
  const failed = await magicFailures(ctx, email, now);
  if (failed.n >= MAGIC_FAIL_MAX) throw magicLocked(failed.retryAfterSec);
  await ctx.db.insert(magicCodes).values({ email, codeHash: hmac(ctx.env.JWT_SECRET, `${email}:${code}`), expiresAt: new Date(now + MAGIC_TTL_MS), ipHash, createdAt: new Date(now) });
  await ctx.email.sendMagicCode(email, code);
  return code;
}

export async function signIn(ctx: Ctx, user: UserRow, info: DeviceInfo, method: string, o: { ip?: string } = {}) {
  // Agent users never sign in (any method); they act through their instance only.
  if (user.kind !== "person") throw unauthorized("This account can't sign in");
  // Enterprise SSO enforcement: only SSO sign-ins pass for members of an enforcing org (break-glass owner excepted).
  if (!method.startsWith("sso_")) await assertSsoNotEnforced(ctx, user.email, user.id, method);
  user = await promoteIfAdmin(ctx, user);
  // An emailed code, Google or SSO sign-in proves the address; a password or a passkey does not. A password reset proved
  // it already (it called markEmailVerified itself before setting the new password).
  let clearedPassword = false;
  if (method === "magic_link" || method === "google" || method.startsWith("sso_")) ({ user, clearedPassword } = await markEmailVerified(ctx, user));
  if (user.emailVerifiedAt) await autoJoin(ctx, user);
  const { device, created } = await findOrCreateDevice(ctx, user.id, info);
  // "New device" on the Activity page means the first time this kind of device (same name and platform) signs in to the
  // account: a browser that signs out and back in mints a fresh row but is not new to the person.
  let familiar = false;
  if (created) {
    const [seen] = await ctx.db.select({ id: devices.id }).from(devices)
      .where(and(eq(devices.userId, user.id), eq(devices.name, info.name), eq(devices.platform, info.platform), ne(devices.id, device.id))).limit(1);
    familiar = !!seen;
    // Security email for a sign-in from a device the account has not seen. Not for the account's very first device (sign-up)
    // or a password reset (that sends its own "password changed").
    if (!familiar && method !== "password_signup" && method !== "password_reset") {
      const [other] = await ctx.db.select({ id: devices.id }).from(devices).where(and(eq(devices.userId, user.id), ne(devices.id, device.id), ne(devices.publicKey, "platform-held"))).limit(1);
      if (other) notifySecurity(ctx, user, { kind: "new_sign_in", subject: "New sign-in to your Vixi AI account", what: "Your Vixi AI account was just signed in to on a new device.", device: info.name, ip: o.ip });
    }
  }
  await writeAudit(ctx.db, { userId: user.id, actor: `device:${device.id}`, action: "auth.login", meta: { method, platform: info.platform, newDevice: created && !familiar } });
  const r = await authResult(ctx, user, device);
  return clearedPassword ? { ...r, notice: "password_cleared" as const } : r;
}

/**
 * Browser sign-in finish shared by Google and enterprise SSO: a one-time `exchange` (5 min) that the web app trades at
 * POST /v1/auth/oauth/exchange (with its device key) for the session. Returns the web callback URL.
 */
export async function browserExchangeUrl(ctx: Ctx, userId: string, data: { device: DeviceInfo | null; method: string }, app = false): Promise<string> {
  const exchange = randomToken(24);
  await ctx.db.insert(connectionFlows).values({
    connectionId: `signin:${data.method}`, kind: "oidc", state: "complete", userId, oauthState: sha256(exchange), data,
    expiresAt: new Date(ctx.clock.now() + 5 * 60_000),
  });
  return `${app ? APP_AUTH_RETURN : `${ctx.env.HERMES_WEB_URL}/auth/callback`}?exchange=${encodeURIComponent(exchange)}`;
}
/** Mobile sign-ins (SSO started with `?app=1`) return to the app's own scheme instead of the web callback. */
export const APP_AUTH_RETURN = "tavix://auth/callback";

const GOOGLE = GOOGLE_OAUTH;

export function authRoutes(app: FastifyInstance, ctx: Ctx, hooks: AuthHooks, limit: object) {
  app.post("/v1/auth/signup", { config: limit }, async (req, reply) => {
    const b = parse(z.object({ email: Email, password: Password, name: Name, device: SignInDevice, ageConfirmed: AgeConfirmed }), req.body);
    await assertSsoNotEnforced(ctx, b.email, null, "password_signup");
    const hash = await argon2.hash(b.password, { type: argon2.argon2id });
    const user = await createUser(ctx, b.email, b.name, hash, b.ageConfirmed);
    return reply.status(201).send(await signIn(ctx, user, b.device, "password_signup"));
  });

  // The four `unauthorized` texts below ("Wrong email or password", "Code expired", "Too many attempts", "Wrong code") are
  // matched by prefix in packages/ui/src/lib/auth-errors.ts and apps/mobile/src/lib/signInError.ts: keep them in step.
  app.post("/v1/auth/login", { config: limit }, async (req) => {
    const b = parse(z.object({ email: Email, password: z.string().min(1).max(200), device: SignInDevice }), req.body);
    // Per-account throttle on top of the per-IP limiter: distributed guessing at one address stops after LOGIN_FAIL_MAX misses.
    // Unknown addresses count the same, so the response never reveals whether an account exists.
    // Atomic: every attempt takes its number BEFORE the password is checked, so parallel guesses cannot all pass a stale
    // count. Fails closed when Redis is down (so does the route limiter in front of this): no count, no password check.
    const failKey = redisKey("login-fail", b.email);
    const attempt = await bumpCounter(ctx.redis, failKey, ctx.env.LOGIN_FAIL_WINDOW_SEC);
    if (attempt > ctx.env.LOGIN_FAIL_MAX) {
      const ttl = Math.max(1, await ctx.redis.ttl(failKey).catch(() => ctx.env.LOGIN_FAIL_WINDOW_SEC));
      throw new HttpError(429, "rate_limited", `Too many sign-in attempts for this account. Try again in ${Math.ceil(ttl / 60)} min, or sign in with an emailed code.`, { retryAfterSec: ttl });
    }
    const [user] = await ctx.db.select().from(users).where(eq(users.email, b.email));
    const ok = await argon2.verify(user?.passwordHash ?? (await dummy()), b.password).catch(() => false);
    if (!user || !user.passwordHash || !ok || user.kind !== "person") throw unauthorized("Wrong email or password");
    await ctx.redis.del(failKey).catch(() => 0);
    await ensureInstance(ctx, user.id);
    return signIn(ctx, user, b.device, "password", { ip: req.ip });
  });

  app.post("/v1/auth/magic/start", { config: limit }, async (req) => {
    const b = parse(z.object({ email: Email }), req.body);
    const [known] = await ctx.db.select({ id: users.id }).from(users).where(eq(users.email, b.email));
    await assertSsoNotEnforced(ctx, b.email, known?.id ?? null, "magic_link");
    const code = await sendEmailCode(ctx, b.email, req.ip);
    // Staging-only test hook. With MAGIC_DEV_ECHO_KEY set, the code is echoed only to callers presenting it,
    // so a public staging URL can't be used to sign in as other people.
    return devEchoAllowed(ctx, req) ? { sent: true, devCode: code } : { sent: true };
  });

  app.post("/v1/auth/magic/verify", { config: limit }, async (req) => {
    const b = parse(z.object({ email: Email, code: z.string().trim().regex(/^\d{6}$/), device: SignInDevice, name: Name.optional(), ageConfirmed: AgeConfirmed }), req.body);
    await claimEmailCode(ctx, b.email, b.code);
    let [user] = await ctx.db.select().from(users).where(eq(users.email, b.email));
    if (user && user.kind !== "person") throw unauthorized("This account can't sign in");
    if (!user) {
      await assertSsoNotEnforced(ctx, b.email, null, "magic_link");
      user = await createUser(ctx, b.email, b.name ?? b.email.split("@")[0]!, null, b.ageConfirmed);
    } else await ensureInstance(ctx, user.id);
    return signIn(ctx, user, b.device, "magic_link", { ip: req.ip });
  });

  // ---- Confirm the address from the signed-in session (keeps the password: whoever holds this session set it) ----
  app.post("/v1/auth/email/verify/start", { preHandler: hooks.requireUser, config: limit }, async (req) => {
    const u = userAuth(req).user;
    if (u.emailVerifiedAt) return { sent: false, verified: true };
    const code = await sendEmailCode(ctx, u.email, req.ip);
    return devEchoAllowed(ctx, req) ? { sent: true, devCode: code } : { sent: true };
  });

  app.post("/v1/auth/email/verify", { preHandler: hooks.requireUser, config: limit }, async (req) => {
    const b = parse(z.object({ code: z.string().trim().regex(/^\d{6}$/) }), req.body);
    let u = userAuth(req).user;
    if (!u.emailVerifiedAt) {
      await claimEmailCode(ctx, u.email, b.code);
      // Deliberately not markEmailVerified: the caller holds a session minted by this account's password and just proved the
      // inbox, so the password is theirs. Password and devices stay.
      const [row] = await ctx.db.update(users).set({ emailVerifiedAt: new Date(ctx.clock.now()) })
        .where(and(eq(users.id, u.id), isNull(users.emailVerifiedAt))).returning();
      if (row) {
        u = row;
        await autoJoin(ctx, u);
        await writeAudit(ctx.db, { userId: u.id, actor: `device:${userAuth(req).deviceId}`, action: "auth.email_verified", meta: { via: "session" } });
      } else [u] = (await ctx.db.select().from(users).where(eq(users.id, u.id))) as [UserRow];
    }
    return { user: userDto(u) };
  });

  // ---- Forgot password: an emailed code (POST /v1/auth/magic/start) proves the inbox, then a new password signs in ----
  app.post("/v1/auth/password/reset", { config: limit }, async (req) => {
    const b = parse(z.object({ email: Email, code: z.string().trim().regex(/^\d{6}$/), password: Password, device: SignInDevice }), req.body);
    await claimEmailCode(ctx, b.email, b.code);
    // No enumeration risk: the caller just proved they own this inbox.
    let [user] = await ctx.db.select().from(users).where(eq(users.email, b.email));
    if (!user) throw notFound("No Vixi AI account uses this email. Create one instead.");
    if (user.kind !== "person") throw unauthorized("This account can't sign in");
    await assertSsoNotEnforced(ctx, b.email, user.id, "password_reset");
    // Proving the inbox clears an unverified (possibly planted) password and its sessions first, exactly like a code sign-in.
    // No "password removed" email here: the person is choosing a new one right now.
    ({ user } = await markEmailVerified(ctx, user, { notify: false }));
    const hash = await argon2.hash(b.password, { type: argon2.argon2id });
    [user] = (await ctx.db.update(users).set({ passwordHash: hash }).where(eq(users.id, user.id)).returning()) as [UserRow];
    // Whoever knew the old password is out: every session ends (platform-held runtime devices are not sessions).
    const rows = await ctx.db.select({ id: devices.id }).from(devices).where(and(eq(devices.userId, user.id), isNull(devices.revokedAt), sql`${devices.publicKey} <> 'platform-held'`));
    await revokeDevices(ctx, rows.map((d) => d.id), "password_reset");
    await writeAudit(ctx.db, { userId: user.id, actor: "user", action: "auth.password_reset", meta: { devices: rows.length } });
    await ensureInstance(ctx, user.id);
    notifySecurity(ctx, user, { kind: "password_changed", subject: "Your Vixi AI password was changed", what: "The password of your Vixi AI account was just reset with a code sent to this address. Every other device was signed out.", device: b.device.name, ip: req.ip });
    return signIn(ctx, user, b.device, "password_reset", { ip: req.ip });
  });

  // ---- Passkey sign-in (discoverable credentials; web only for now) ----
  app.post("/v1/auth/passkey/options", { config: limit }, async () => passkeySignInOptions(ctx));

  app.post("/v1/auth/passkey/verify", { config: limit }, async (req) => {
    const b = parse(z.object({ response: z.record(z.string(), z.unknown()), device: SignInDevice }), req.body);
    const user = await passkeySignInVerify(ctx, b.response);
    await assertSsoNotEnforced(ctx, user.email, user.id, "passkey");
    await ensureInstance(ctx, user.id);
    // "passkey" proves the credential, not the inbox: signIn leaves emailVerifiedAt alone.
    return signIn(ctx, user, b.device, "passkey", { ip: req.ip });
  });

  // ---- OAuth sign-in (Google when G-5 exists; Apple needs G-6) ----
  app.post<{ Params: { provider: string } }>("/v1/auth/oauth/:provider/start", { config: limit }, async (req) => {
    const provider = req.params.provider;
    if (provider === "apple") throw notConfigured("Sign in with Apple isn't available yet. Use your email or Google instead.");
    if (provider !== "google") throw invalid("Unknown provider");
    if (!ctx.env.GOOGLE_CLIENT_ID || !ctx.env.GOOGLE_CLIENT_SECRET) throw notConfigured("Google sign-in isn't available on this server yet. Use your email instead.");
    // The device that starts the flow is the only one that may finish it (see /exchange): its public key is bound here.
    if (!(req.body && typeof req.body === "object" && "device" in req.body)) throw clientUpdateRequired();
    const b = parse(z.object({ device: SignInDevice, ageConfirmed: AgeConfirmed, app: z.boolean().optional() }), req.body);
    const { verifier, challenge } = pkce();
    const state = randomToken(24);
    await ctx.db.insert(connectionFlows).values({
      connectionId: "signin:google", kind: "oidc", oauthState: state, data: { verifier, device: b.device, ...(b.ageConfirmed !== undefined ? { ageConfirmed: b.ageConfirmed } : {}), ...(b.app ? { app: true } : {}) },
      expiresAt: new Date(ctx.clock.now() + 10 * 60_000),
    });
    const u = new URL(GOOGLE.auth);
    u.search = new URLSearchParams({
      client_id: ctx.env.GOOGLE_CLIENT_ID, redirect_uri: `${ctx.env.HERMES_API_URL}/v1/auth/oauth/google/callback`, response_type: "code",
      scope: "openid email profile", state, code_challenge: challenge, code_challenge_method: "S256", prompt: "select_account",
    }).toString();
    return { url: u.toString() };
  });

  app.get<{ Querystring: { code?: string; state?: string; error?: string } }>("/v1/auth/oauth/google/callback", async (req, reply) => {
    const { code, state, error } = req.query;
    if (!state) throw invalid("Missing code or state");
    const [flow] = await ctx.db.select().from(connectionFlows).where(and(eq(connectionFlows.oauthState, state), eq(connectionFlows.state, "pending")));
    if (!flow || flow.expiresAt.getTime() < ctx.clock.now()) throw invalid("Sign-in expired; try again");
    // "Confirm it's you" with Google (services/reauth.ts): never signs anyone in; a plain page tells the person to go back.
    if (flow.connectionId === REAUTH_GOOGLE) {
      const [owner] = flow.userId ? await ctx.db.select().from(users).where(eq(users.id, flow.userId)) : [];
      try {
        if (!owner) throw invalid("This confirmation link was already used. Try again from Vixi AI.");
        await finishGoogleReauth(ctx, flow, { code, error }, owner.email);
        return reply.type("text/html; charset=utf-8").header("cache-control", "no-store")
          .send(reauthPage(true, "Go back to Vixi AI. It carries on by itself."));
      } catch (e) {
        if (!(e instanceof HttpError)) throw e;
        return reply.status(e.status).type("text/html; charset=utf-8").header("cache-control", "no-store").send(reauthPage(false, e.message));
      }
    }
    const data = flow.data as { verifier: string; device: DeviceInfo | null; ageConfirmed?: boolean; app?: boolean };
    // Installed apps (flow started with `app: true`) must never be left on a JSON error in the system browser: every failure
    // from here on goes back to the app's own scheme, like routes/sso.ts.
    try {
    if (error) throw invalid(`Google stopped the sign-in (${error})`);
    if (!code) throw invalid("Missing code or state");
    const claims = await googleClaims(ctx, code, data.verifier);
    if (!claims.email || claims.email_verified === false) throw unauthorized("Google account has no verified email");
    const email = claims.email.toLowerCase();
    let [user] = await ctx.db.select().from(users).where(eq(users.email, email));
    await assertSsoNotEnforced(ctx, email, user?.id ?? null, "google");
    if (!user) user = await createUser(ctx, email, claims.name ?? email.split("@")[0]!, null, data.ageConfirmed);
    const exchange = randomToken(24);
    await ctx.db.update(connectionFlows).set({ state: "complete", userId: user.id, oauthState: sha256(exchange), data: { device: data.device }, expiresAt: new Date(ctx.clock.now() + 5 * 60_000) })
      .where(eq(connectionFlows.id, flow.id));
    // Installed apps (start sent `app: true`) finish at their own scheme; the exchange is still bound to the device key.
    return reply.redirect(`${data.app ? APP_AUTH_RETURN : `${ctx.env.HERMES_WEB_URL}/auth/callback`}?exchange=${encodeURIComponent(exchange)}`);
    } catch (e) {
      if (!data.app) throw e;
      return reply.redirect(`${APP_AUTH_RETURN}?error=${encodeURIComponent(e instanceof HttpError ? e.message : "Sign-in failed. Try again.")}`, 303);
    }
  });

  app.post("/v1/auth/oauth/exchange", { config: limit }, async (req) => {
    const b = parse(z.object({ exchange: z.string().min(10), device: SignInDevice }), req.body);
    const [match] = await ctx.db.select().from(connectionFlows)
      .where(and(eq(connectionFlows.oauthState, sha256(b.exchange)), eq(connectionFlows.kind, "oidc"), eq(connectionFlows.state, "complete"), gt(connectionFlows.expiresAt, new Date(ctx.clock.now()))));
    if (!match?.userId) throw unauthorized("Sign-in link expired");
    // Bind to the device that STARTED the flow (login CSRF, security review H1): a link minted for someone else's device
    // (an attacker who finished the IdP step in their own browser) must not sign a different device in. A flow with no
    // recorded device (older start, SAML IdP-initiated) cannot be exchanged: start the sign-in from the app instead.
    const bound = (match.data as { device?: { publicKey?: string } | null } | null)?.device?.publicKey;
    if (!bound) throw unauthorized(IDP_INITIATED_MESSAGE);
    if (!safeEqual(bound, b.device.publicKey)) {
      // Do not burn the row: the real device may still finish. Same message as an expired link (no oracle).
      throw unauthorized("Sign-in link expired");
    }
    const [used] = await ctx.db.update(connectionFlows).set({ state: "expired" })
      .where(and(eq(connectionFlows.id, match.id), eq(connectionFlows.state, "complete"))).returning({ id: connectionFlows.id });
    if (!used) throw unauthorized("Sign-in link expired");
    const [user] = await ctx.db.select().from(users).where(eq(users.id, match.userId));
    await ensureInstance(ctx, user!.id);
    // Enterprise SSO (routes/sso.ts) completes through this same exchange; its flow rows record the method.
    const method = (match.data as { method?: string } | null)?.method;
    return signIn(ctx, user!, b.device, method === "sso_oidc" || method === "sso_saml" ? method : "google", { ip: req.ip });
  });

  // ---- refresh with Ed25519 device signature; rotation + reuse detection ----
  app.post("/v1/auth/refresh", { config: limit }, async (req) => {
    const b = parse(z.object({ deviceId: z.string().uuid(), refreshToken: z.string().min(10), ts: z.number().int(), sig: z.string().min(10) }), req.body);
    const now = ctx.clock.now();
    if (Math.abs(now / 1000 - b.ts) > SKEW_S) throw unauthorized("Clock skew too large");
    const [device] = await ctx.db.select().from(devices).where(eq(devices.id, b.deviceId));
    if (!device || device.revokedAt) throw unauthorized("Device revoked");
    if (!verifySig(device.publicKey, refreshSigningString(device.id, b.ts), b.sig)) throw unauthorized("Bad device signature");
    const [tok] = await ctx.db.select().from(refreshTokens).where(eq(refreshTokens.tokenHash, sha256(b.refreshToken)));
    if (!tok || tok.deviceId !== device.id || tok.revokedAt) throw unauthorized("Invalid refresh token");
    // Idle expiry: every use rotates the token, so the live token's createdAt is when this device last refreshed.
    if (!tok.rotatedAt && now - tok.createdAt.getTime() > REFRESH_IDLE_MS) {
      await revokeDevice(ctx, device.id, "idle_expired");
      await writeAudit(ctx.db, { userId: device.userId, actor: "system", action: "device.revoke", target: device.id, meta: { reason: "idle_expired" } });
      throw unauthorized("Session expired; sign in again");
    }
    const [rotated] = await ctx.db.update(refreshTokens).set({ rotatedAt: new Date(now) })
      .where(and(eq(refreshTokens.id, tok.id), isNull(refreshTokens.rotatedAt))).returning();
    if (!rotated && !recoversRotatedToken(device, tok, now)) { // a computer or browser extension that lost its new token gets a new pair (lib/refresh-reuse.ts)
      // Two tabs of the same browser share one device key and race to refresh; the loser presents the token the
      // winner just rotated. Inside a short window (and with a valid device signature) that is not theft.
      if (tok.rotatedAt && now - tok.rotatedAt.getTime() < REUSE_GRACE_MS) throw unauthorized("Refresh token already rotated");
      // An already-rotated token was presented again: assume theft and revoke the device.
      await revokeDevice(ctx, device.id, "refresh_token_reuse");
      await writeAudit(ctx.db, { userId: device.userId, actor: "system", action: "device.revoke", target: device.id, meta: { reason: "refresh_token_reuse" } });
      throw unauthorized("Refresh token reuse detected; device signed out");
    }
    const [user] = await ctx.db.select().from(users).where(eq(users.id, device.userId));
    if (user!.kind !== "person") throw unauthorized("This account can't sign in");
    if (isDeletedAccountEmail(user!.email)) {
      await revokeDevice(ctx, device.id, "account_deleted");
      throw unauthorized("Account deleted");
    }
    const [d] = await ctx.db.update(devices).set({ lastSeenAt: new Date(now) }).where(eq(devices.id, device.id)).returning();
    // Opportunistic purge of dead tokens past the idle window (rotated or revoked; nothing can use them): this device's
    // on every refresh, everyone's now and then. Never fails the refresh.
    const dead = and(lt(refreshTokens.createdAt, new Date(now - REFRESH_IDLE_MS)), or(isNotNull(refreshTokens.rotatedAt), isNotNull(refreshTokens.revokedAt)));
    await ctx.db.delete(refreshTokens).where(Math.random() < 0.02 ? dead : and(eq(refreshTokens.deviceId, device.id), dead))
      .catch((err) => ctx.log.warn({ err: String(err) }, "refresh token purge failed"));
    return authResult(ctx, await promoteIfAdmin(ctx, user!), d!);
  });

  app.post("/v1/auth/logout", { preHandler: hooks.requireUser }, async (req, reply) => {
    await revokeDevice(ctx, userAuth(req).deviceId, "logout");
    await writeAudit(ctx.db, { userId: userAuth(req).user.id, actor: `device:${userAuth(req).deviceId}`, action: "auth.logout", target: userAuth(req).deviceId });
    return reply.status(204).send();
  });

  // Sign out everywhere: every device of the caller (this one included) loses its session. Platform-held devices
  // (workflow runtime) are not sessions and stay.
  app.post("/v1/auth/logout-all", { preHandler: hooks.requireUser, config: limit }, async (req, reply) => {
    const uid = userAuth(req).user.id;
    const rows = await ctx.db.select({ id: devices.id }).from(devices).where(and(eq(devices.userId, uid), isNull(devices.revokedAt), sql`${devices.publicKey} <> 'platform-held'`));
    await revokeDevices(ctx, rows.map((d) => d.id), "logout_all");
    await writeAudit(ctx.db, { userId: uid, actor: `device:${userAuth(req).deviceId}`, action: "auth.logout_all", meta: { devices: rows.length } });
    return reply.status(204).send();
  });
}

