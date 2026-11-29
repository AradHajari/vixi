// Passkeys (WebAuthn, user verification required) for signing in and approving payments on the web (docs/PAYMENTS.md D7/D8),
// and the mobile biometric payment key. Adding either needs a recent sign-in on that device or a passkey assertion.
import { createHash } from "node:crypto";
import { verify as verifySig } from "@hermes/client";
import { base64url, paymentApprovalString, paymentHash, type LimitRaise, type RouteKind } from "@hermes/protocol";
import {
  generateAuthenticationOptions, generateRegistrationOptions, verifyAuthenticationResponse, verifyRegistrationResponse,
  type AuthenticationResponseJSON, type RegistrationResponseJSON,
} from "@simplewebauthn/server";
import { and, eq, isNotNull, isNull } from "drizzle-orm";
import type { Ctx } from "../context";
import { devices, mandates, passkeys, paymentMethods, users } from "../db/schema";
import { HttpError, invalid, notFound, unauthorized } from "../lib/errors";
import type { UserRow } from "../lib/auth";
import { writeAudit } from "./audit";
import { notifySecurity } from "./email";
import { googleReauthOffered, recentStepUp, type StepUpMethod } from "./reauth";
import { enforcingOrg } from "@closed";
import { redisKey } from "../lib/redis";

const CHALLENGE_TTL_S = 300;
type PasskeyRow = typeof passkeys.$inferSelect;

export function rpId(ctx: Ctx): string {
  return ctx.env.WEBAUTHN_RP_ID ?? new URL(ctx.env.HERMES_WEB_URL).hostname;
}
export function expectedOrigins(ctx: Ctx): string[] {
  if (ctx.env.WEBAUTHN_ORIGINS.length) return ctx.env.WEBAUTHN_ORIGINS;
  const web = new URL(ctx.env.HERMES_WEB_URL);
  const out = [web.origin];
  if (web.hostname.startsWith("www.")) out.push(`${web.protocol}//app.${web.hostname.slice(4)}${web.port ? `:${web.port}` : ""}`);
  return out;
}

export const passkeyDto = (p: PasskeyRow) => ({ id: p.id, name: p.name, createdAt: p.createdAt.toISOString(), lastUsedAt: p.lastUsedAt?.toISOString() ?? null });

export async function listPasskeys(ctx: Ctx, userId: string) {
  const rows = await ctx.db.select().from(passkeys).where(eq(passkeys.userId, userId));
  return rows.map(passkeyDto);
}

/** The ways this account can confirm it's the person right now, for `details.methods` of a 403 `reauth_required`:
 *  `passkey` (a step-up assertion: `POST /v1/passkeys/step-up/options`), and, in place with no sign-out (`POST /v1/me/reauth/confirm`
 *  or Google's `POST /v1/me/reauth/google/start`), `password`, `email_code` and `google`. An account its company holds to single
 *  sign-on gets only the passkey (a password, code or Google would bypass the SSO): signing in again through SSO is then the way. */
export async function stepUpMethods(ctx: Ctx, userId: string): Promise<string[]> {
  const [u] = await ctx.db.select().from(users).where(eq(users.id, userId));
  const hasPasskey = (await ctx.db.select({ id: passkeys.id }).from(passkeys).where(eq(passkeys.userId, userId)).limit(1)).length > 0;
  const out: string[] = hasPasskey ? ["passkey"] : [];
  if (!u || u.kind !== "person") return out;
  const sso = await enforcingOrg(ctx, u.email.toLowerCase(), u.id);
  if (sso && !sso.breakGlass) return out;
  if (u.passwordHash) out.push("password");
  out.push("email_code");
  if (await googleReauthOffered(ctx, u)) out.push("google");
  return out;
}

const reauth = async (ctx: Ctx, userId: string) => new HttpError(403, "reauth_required",
  "For your security, confirm it's you first (with your password, an emailed code, Google or a passkey), or sign out and sign in again on this device, then add it within 10 minutes.",
  { methods: await stepUpMethods(ctx, userId), reason: "passkey" });

/** How the person proved it is them just now: a real sign-in on this device within RECENT_AUTH_MS (devices.authenticatedAt:
 * pairing a computer or browser is not a sign-in, and such devices never count), a Google / password / emailed-code
 * confirmation on this device within RECENT_AUTH_MS (services/reauth.ts recordStepUp: Google's callback and
 * `POST /v1/me/reauth/confirm`; none of them leave the session), or a fresh passkey step-up assertion (`POST /v1/passkeys/step-up/options`
 * first). null when none. Consumes the passkey step-up challenge. */
export async function recentAuthMethod(ctx: Ctx, userId: string, deviceId: string, proof: unknown): Promise<"recent_sign_in" | StepUpMethod | "passkey" | null> {
  const [d] = await ctx.db.select().from(devices).where(and(eq(devices.id, deviceId), eq(devices.userId, userId), isNull(devices.revokedAt)));
  if (!d) return null;
  const signedInAt = d.platform === "node" || d.platform === "browser" ? null : d.authenticatedAt;
  if (signedInAt && ctx.clock.now() - signedInAt.getTime() <= ctx.env.RECENT_AUTH_MS) return "recent_sign_in";
  const step = await recentStepUp(ctx, userId, deviceId);
  if (step) return step;
  if (proof) {
    const key = redisKey("webauthn", "stepup", userId, deviceId);
    const challenge = await ctx.redis.getdel(key);
    if (challenge && await verifyAssertion(ctx, userId, proof, challenge).catch(() => null)) return "passkey";
  }
  return null;
}

/** Recent sign-in on this device, an in-place confirmation (Google, password, emailed code), else a fresh passkey assertion. */
async function requireRecentAuth(ctx: Ctx, userId: string, deviceId: string, proof: unknown) {
  const how = await recentAuthMethod(ctx, userId, deviceId, proof);
  if (!how) throw await reauth(ctx, userId);
  return how;
}

/** Options for a step-up assertion before adding another passkey (when the sign-in isn't recent). */
export async function stepUpOptions(ctx: Ctx, userId: string, deviceId: string) {
  const rows = await ctx.db.select().from(passkeys).where(eq(passkeys.userId, userId));
  if (!rows.length) throw await reauth(ctx, userId);
  const opts = await generateAuthenticationOptions({
    rpID: rpId(ctx), userVerification: "required", timeout: 120_000,
    allowCredentials: rows.map((r) => ({ id: r.credentialId, transports: (r.transports as string[] | null) ?? undefined })),
  });
  await ctx.redis.set(redisKey("webauthn", "stepup", userId, deviceId), opts.challenge, "EX", CHALLENGE_TTL_S);
  return opts;
}

export async function registrationOptions(ctx: Ctx, userId: string, deviceId: string, b: { name?: string; proof?: unknown }) {
  await requireRecentAuth(ctx, userId, deviceId, b.proof);
  const [u] = await ctx.db.select().from(users).where(eq(users.id, userId));
  if (!u) throw notFound("User not found");
  const existing = await ctx.db.select().from(passkeys).where(eq(passkeys.userId, userId));
  if (existing.length >= 10) throw invalid("You already have 10 passkeys. Remove one first.");
  const opts = await generateRegistrationOptions({
    rpName: "Vixi AI", rpID: rpId(ctx), userName: u.email, userDisplayName: u.name,
    userID: createHash("sha256").update(`hermes-user:${u.id}`).digest(),
    attestationType: "none", timeout: 120_000,
    excludeCredentials: existing.map((p) => ({ id: p.credentialId, transports: (p.transports as never) ?? undefined })),
    // Discoverable ("resident") credentials, so every new passkey also works for passkey sign-in (no email typed first).
    authenticatorSelection: { residentKey: "required", userVerification: "required" },
    supportedAlgorithmIDs: [-7, -257],
  });
  await ctx.redis.set(redisKey("webauthn", "reg", userId, deviceId), JSON.stringify({ challenge: opts.challenge, name: (b.name ?? "").trim().slice(0, 60) }), "EX", CHALLENGE_TTL_S);
  return opts;
}

export async function registrationVerify(ctx: Ctx, userId: string, deviceId: string, response: unknown, o: { ip?: string } = {}) {
  const raw = await ctx.redis.getdel(redisKey("webauthn", "reg", userId, deviceId));
  if (!raw) throw invalid("Passkey setup timed out. Try again.");
  const { challenge, name } = JSON.parse(raw) as { challenge: string; name: string };
  let v;
  try {
    v = await verifyRegistrationResponse({
      response: response as RegistrationResponseJSON, expectedChallenge: challenge, expectedOrigin: expectedOrigins(ctx),
      expectedRPID: rpId(ctx), requireUserVerification: true,
    });
  } catch {
    throw invalid("That passkey couldn't be verified.");
  }
  if (!v.verified || !v.registrationInfo) throw invalid("That passkey couldn't be verified.");
  const info = v.registrationInfo;
  const [d] = await ctx.db.select().from(devices).where(eq(devices.id, deviceId));
  const [row] = await ctx.db.insert(passkeys).values({
    userId, credentialId: info.credential.id, publicKey: base64url(info.credential.publicKey), counter: info.credential.counter,
    transports: info.credential.transports ?? null, name: name || `Passkey on ${d?.name ?? "this device"}`, backedUp: info.credentialBackedUp,
    createdAt: new Date(ctx.clock.now()),
  }).onConflictDoNothing().returning();
  if (!row) throw invalid("That passkey is already registered.");
  await writeAudit(ctx.db, { userId, actor: `device:${deviceId}`, action: "passkey.add", target: row.id, meta: { name: row.name } });
  await passkeyNotice(ctx, userId, deviceId, "passkey_added", "A passkey was added to your Vixi AI account", `The passkey “${row.name}” was added to your Vixi AI account. It can sign in and approve payments.`, o.ip);
  return passkeyDto(row);
}

/** Removing a passkey needs the same proof as adding one: a stolen session must not be able to strip the account's strongest
 *  factor. `proof` is a passkey step-up assertion (`POST /v1/passkeys/step-up/options` first), for when the sign-in isn't recent. */
export async function deletePasskey(ctx: Ctx, userId: string, id: string, deviceId: string, o: { proof?: unknown; ip?: string } = {}) {
  if (!(await recentAuthMethod(ctx, userId, deviceId, o.proof))) {
    throw new HttpError(403, "reauth_required", "For your security, confirm it's you before removing a passkey (with a passkey, your password, an emailed code or Google), or sign out and sign in again on this device and remove it within 10 minutes.", { methods: await stepUpMethods(ctx, userId), reason: "passkey_remove" });
  }
  const [r] = await ctx.db.delete(passkeys).where(and(eq(passkeys.id, id), eq(passkeys.userId, userId))).returning();
  if (!r) throw notFound("Passkey not found");
  await writeAudit(ctx.db, { userId, actor: `device:${deviceId}`, action: "passkey.remove", target: id, meta: { name: r.name } });
  await passkeyNotice(ctx, userId, deviceId, "passkey_removed", "A passkey was removed from your Vixi AI account", `The passkey “${r.name}” was removed from your Vixi AI account.`, o.ip);
}

/** Security email for a passkey change (services/email.ts notifySecurity: never blocks, never throws). */
async function passkeyNotice(ctx: Ctx, userId: string, deviceId: string, kind: string, subject: string, what: string, ip?: string) {
  try {
    const [u] = await ctx.db.select({ email: users.email, kind: users.kind }).from(users).where(eq(users.id, userId));
    const [d] = await ctx.db.select({ name: devices.name }).from(devices).where(eq(devices.id, deviceId));
    if (u) notifySecurity(ctx, u, { kind, subject, what, device: d?.name, ip });
  } catch (err) { ctx.log.warn({ err: String(err), kind }, "security notice failed"); }
}

/** WebAuthn request options whose challenge binds payment + route (+ card) + timestamp (+ a limit raise) (docs/PAYMENTS.md D6/D7, v3). */
export async function paymentAssertionOptions(ctx: Ctx, userId: string, b: { paymentId: string; route: RouteKind; paymentMethodId: string | null; ts: number; raise?: LimitRaise | null }) {
  const [p] = await ctx.db.select().from(mandates).where(and(eq(mandates.id, b.paymentId), eq(mandates.userId, userId)));
  if (!p) throw notFound("Payment not found");
  if (!(p.routes as Array<{ kind: string }>).some((r) => r.kind === b.route)) throw invalid("That way to pay isn't offered for this payment.");
  let methodId: string | null = null;
  if (b.route === "network_token") {
    const [m] = b.paymentMethodId ? await ctx.db.select().from(paymentMethods).where(and(eq(paymentMethods.id, b.paymentMethodId), eq(paymentMethods.userId, userId), isNull(paymentMethods.removedAt))) : [];
    if (!m) throw invalid("Choose a saved card.");
    methodId = m.id;
  }
  const rows = await ctx.db.select().from(passkeys).where(eq(passkeys.userId, userId));
  if (!rows.length) throw new HttpError(409, "conflict", "Add a passkey first to approve payments in the browser.");
  const hash = paymentHash({
    id: p.id, merchant: { name: p.merchant, domain: p.merchantDomain }, purpose: p.purpose, amountMinor: p.amountMinor, currency: p.currency,
    items: p.items as never, expiresAt: p.expiresAt.toISOString(), routes: p.routes as never,
  }, userId, b.route, methodId);
  const challenge = createHash("sha256").update(paymentApprovalString(hash, b.ts, b.raise)).digest();
  return generateAuthenticationOptions({
    rpID: rpId(ctx), userVerification: "required", timeout: 120_000, challenge: new Uint8Array(challenge),
    allowCredentials: rows.map((r) => ({ id: r.credentialId, transports: (r.transports as string[] | null) ?? undefined })),
  });
}

async function verifyAssertion(ctx: Ctx, userId: string, response: unknown, expectedChallenge: string) {
  const resp = response as AuthenticationResponseJSON;
  if (!resp || typeof resp.id !== "string") return null;
  const [pk] = await ctx.db.select().from(passkeys).where(and(eq(passkeys.credentialId, resp.id), eq(passkeys.userId, userId)));
  if (!pk) return null;
  return verifyAgainstRow(ctx, pk, resp, expectedChallenge);
}

/** Verifies an assertion against one stored passkey (UV required) and advances its counter. null when it doesn't verify. */
async function verifyAgainstRow(ctx: Ctx, pk: PasskeyRow, resp: AuthenticationResponseJSON, expectedChallenge: string) {
  const v = await verifyAuthenticationResponse({
    response: resp, expectedChallenge, expectedOrigin: expectedOrigins(ctx), expectedRPID: rpId(ctx), requireUserVerification: true,
    credential: { id: pk.credentialId, publicKey: Buffer.from(pk.publicKey, "base64url") as unknown as Uint8Array<ArrayBuffer>, counter: pk.counter, transports: (pk.transports as never) ?? undefined },
  });
  if (!v.verified || !v.authenticationInfo.userVerified) return null;
  // Counter regression (cloned authenticator) is rejected by the library when both counters are non-zero.
  await ctx.db.update(passkeys).set({ counter: v.authenticationInfo.newCounter, lastUsedAt: new Date(ctx.clock.now()) }).where(eq(passkeys.id, pk.id));
  return { passkeyId: pk.id, credentialId: pk.credentialId };
}

// ---- passkey sign-in (no account known yet: discoverable credentials, the authenticator picks the account) ----
const signInKey = (challenge: string) => redisKey("webauthn", "signin", challenge);

/** Request options without allowCredentials; the single-use challenge lives CHALLENGE_TTL_S in Redis. */
export async function passkeySignInOptions(ctx: Ctx) {
  const opts = await generateAuthenticationOptions({ rpID: rpId(ctx), userVerification: "required", timeout: 120_000 });
  await ctx.redis.set(signInKey(opts.challenge), "1", "EX", CHALLENGE_TTL_S);
  return opts;
}

/** Verifies a sign-in assertion: the challenge must be one we issued (consumed here), the credential one we know. */
export async function passkeySignInVerify(ctx: Ctx, response: unknown): Promise<UserRow> {
  const resp = response as AuthenticationResponseJSON;
  let challenge: string | null = null;
  try {
    const cd = JSON.parse(Buffer.from(String(resp?.response?.clientDataJSON ?? ""), "base64url").toString("utf8")) as { challenge?: unknown };
    if (typeof cd.challenge === "string") challenge = cd.challenge;
  } catch { /* malformed: treated as expired below */ }
  if (!challenge || typeof resp?.id !== "string" || !(await ctx.redis.getdel(signInKey(challenge)))) throw unauthorized("Passkey sign-in expired. Try again.");
  const [pk] = await ctx.db.select().from(passkeys).where(eq(passkeys.credentialId, resp.id));
  if (!pk) throw unauthorized("That passkey isn't registered with Vixi AI.");
  const ok = await verifyAgainstRow(ctx, pk, resp, challenge).catch(() => null);
  if (!ok) {
    await writeAudit(ctx.db, { userId: pk.userId, actor: "system", action: "auth.passkey_failed", target: pk.id });
    throw unauthorized("That passkey couldn't be verified.");
  }
  const [u] = await ctx.db.select().from(users).where(eq(users.id, pk.userId));
  if (!u || u.kind !== "person") throw unauthorized("This account can't sign in");
  return u;
}

/** Verifies a payment approval assertion against the bound challenge. */
export async function verifyPaymentPasskey(ctx: Ctx, userId: string, response: unknown, challenge: string) {
  return verifyAssertion(ctx, userId, response, challenge);
}

/** Mobile: registers this device's biometric-bound payment key (Ed25519 public key, base64url, 32 bytes). */
export async function registerPaymentKey(ctx: Ctx, userId: string, deviceId: string, publicKey: string, proof?: unknown) {
  if (!/^[A-Za-z0-9_-]{43}$/.test(publicKey)) throw invalid("Invalid public key");
  await requireRecentAuth(ctx, userId, deviceId, proof);
  await ctx.db.update(devices).set({ paymentPublicKey: publicKey, paymentKeyAt: new Date(ctx.clock.now()) }).where(and(eq(devices.id, deviceId), eq(devices.userId, userId)));
  await writeAudit(ctx.db, { userId, actor: `device:${deviceId}`, action: "payment_key.register", target: deviceId });
  return { ok: true as const };
}


/**
 * Checks an Ed25519 signature by the calling device's biometric payment key (POST /devices/payment-key) over `message`.
 * Shared by payments (`pay:v3`) and money approvals (`approval:v1:…`). Returns null when it verifies, else the reason.
 */
export async function verifyPaymentKeySignature(
  ctx: Ctx, userId: string, deviceId: string, message: string, sig: unknown,
): Promise<null | "no_payment_key" | "bad_signature"> {
  const [dev] = await ctx.db.select({ key: devices.paymentPublicKey }).from(devices)
    .where(and(eq(devices.id, deviceId), eq(devices.userId, userId), isNull(devices.revokedAt)));
  if (!dev?.key) return "no_payment_key";
  if (typeof sig !== "string" || !verifySig(dev.key, message, sig)) return "bad_signature";
  return null;
}

/**
 * Public keys of the user's devices that hold a biometric payment key (not revoked). Used by a paired computer to verify that a
 * Mac computer-use approval answered on the phone was really signed by the phone's key (the instance only relays the answer).
 * Public material only.
 */
export async function listPaymentKeys(ctx: Ctx, userId: string) {
  const rows = await ctx.db.select({ id: devices.id, key: devices.paymentPublicKey, platform: devices.platform, name: devices.name, at: devices.paymentKeyAt })
    .from(devices).where(and(eq(devices.userId, userId), isNull(devices.revokedAt), isNotNull(devices.paymentPublicKey)));
  return {
    keys: rows.filter((r) => r.key && r.platform !== "node" && r.platform !== "browser")
      .map((r) => ({ deviceId: r.id, publicKey: r.key as string, platform: r.platform, name: r.name, registeredAt: r.at ? r.at.toISOString() : null })),
  };
}
