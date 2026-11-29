// Access tokens (JWT EdDSA signed with JWT_PRIVATE_KEY, `kid` = key thumbprint; legacy HS256 during the switch; 15 min, claims {sub, did, typ:"access", org, kind[, scp]}) and rotating refresh tokens (docs/API.md).
// `scp` ("node" | "browser") is only on tokens of paired computers and browser extensions: the edge limits those to the
// device channel and the node's own `/u/*` calls (it has no DB). Control never trusts it: `requireUser` re-reads the device row.
// `org` (org id or null) and `kind` ('person'|'agent') are informational: the edge ignores them and guards re-check the DB.
import { hasPermission, type AuthResult, type Device, type Role, type User } from "@hermes/protocol";
import { and, eq, inArray, isNull } from "drizzle-orm";
import type { FastifyReply, FastifyRequest } from "fastify";
import { createPrivateKey, createPublicKey, type KeyObject } from "node:crypto";
import { calculateJwkThumbprint, decodeProtectedHeader, exportJWK, jwtVerify, type JWTPayload, SignJWT } from "jose";
import type { Env } from "../env";
import type { Ctx } from "../context";
import { devices, instances, refreshTokens, users } from "../db/schema";
import { randomToken, safeEqual, sha256 } from "./crypto";
import { forbidden, HttpError, unauthorized, type ErrorCode } from "./errors";
import { activeMembership, type MembershipRow, type OrgRow } from "./org";
import { removeDeviceFromSessions } from "../services/sessions";
import { listConnections, PLATFORM_HELD } from "../services/connections";

/**
 * Staging/dev hook: echo a sign-in code in the API response. With MAGIC_DEV_ECHO_KEY set the caller must present it;
 * without a key it is only honoured in development and test. With NODE_ENV=production control refuses to start with it on.
 */
export function devEchoAllowed(ctx: Ctx, req: { headers: Record<string, unknown> }): boolean {
  if (!ctx.env.MAGIC_DEV_ECHO) return false;
  const key = ctx.env.MAGIC_DEV_ECHO_KEY;
  if (!key) return ctx.env.NODE_ENV === "development" || ctx.env.NODE_ENV === "test";
  return safeEqual(String(req.headers["x-hermes-dev-key"] ?? ""), key);
}

export const ACCESS_TTL_S = 15 * 60;

export type UserRow = typeof users.$inferSelect;
export type DeviceRow = typeof devices.$inferSelect;

export const userDto = (u: UserRow): User => ({
  id: u.id, email: u.email, name: u.name, role: u.role, createdAt: u.createdAt.toISOString(),
  // Booleans only (never the hash): clients offer "Set password" vs "Change password" and "Confirm your email" from these.
  hasPassword: !!u.passwordHash, emailVerified: !!u.emailVerifiedAt,
});
export const deviceDto = (d: DeviceRow, currentId?: string): Device => ({
  id: d.id, name: d.name, platform: d.platform, os: d.os ?? null, createdAt: d.createdAt.toISOString(), lastSeenAt: d.lastSeenAt?.toISOString() ?? null,
  current: currentId ? d.id === currentId : undefined, revokedAt: d.revokedAt?.toISOString() ?? null,
  ...(d.publicKey === PLATFORM_HELD ? { platformHeld: true } : {}),
});

const key = (secret: string) => new TextEncoder().encode(secret);

export type DeviceScope = "node" | "browser";
export interface AccessExtra { org?: string | null; kind?: "person" | "agent"; scope?: DeviceScope | null }

/**
 * A paired computer (vixi-node) or browser extension is a pair of hands, not an account session: its token only reaches the
 * routes those clients really call. Platform-held runtime devices (platform "node", made by control for teammates,
 * workflows and automations) are control's own and stay unscoped.
 */
export function deviceScope(d: Pick<DeviceRow, "platform" | "publicKey">): DeviceScope | null {
  if (d.publicKey === PLATFORM_HELD) return null;
  return d.platform === "node" ? "node" : d.platform === "browser" ? "browser" : null;
}

/**
 * Every control route a scoped device may call with its bearer token, from the shipped clients (pairing, refresh and
 * /v1/config carry no bearer and never get here):
 *  - GET /v1/devices/payment-keys: python/hermes_node control.py `payment_keys` (phone approval public keys)
 *  - POST /v1/auth/logout: hermes_node control.py `logout`, browser-extension control.ts `revoke` fallback
 *  - DELETE /v1/devices/:id for ITSELF only: browser-extension control.ts `revoke`
 *  - /v1/runner*: hermes_node runner.py (the on-device agent runtime, docs/perf/on-device-offload.md; facts, helper-env
 *    and placement: docs/handoffs/multi-device.md §3)
 *  - /v1/coding/report, /v1/coding/requests (+ /:id/done): hermes_node coding_sync.py (Settings > Coding agents, the computer's side)
 */
const DEVICE_SCOPE_ROUTES = new Set(["GET /v1/devices/payment-keys", "POST /v1/auth/logout",
  "GET /v1/runner", "POST /v1/runner/claim", "GET /v1/runner/checkpoint", "GET /v1/runner/layer/:id", "PUT /v1/runner/checkpoint", "POST /v1/runner/heartbeat", "POST /v1/runner/release",
  "POST /v1/runner/facts", "GET /v1/runner/helper-env", "GET /v1/runner/placement",
  "PUT /v1/coding/report", "GET /v1/coding/requests", "POST /v1/coding/requests/:id/done"]);
export function deviceScopeAllows(method: string, route: string | undefined, targetId: string | undefined, deviceId: string): boolean {
  const m = method.toUpperCase();
  if (m === "DELETE" && route === "/v1/devices/:id") return targetId === deviceId;
  return DEVICE_SCOPE_ROUTES.has(`${m} ${route ?? ""}`);
}
export const deviceScopeDenied = () => new HttpError(403, "device_scope", "This device can't do that");

/** What signs and verifies access tokens: the env (EdDSA when JWT_PRIVATE_KEY is set), or a bare HS256 secret (tests, legacy). */
export type AccessKeys = Pick<Env, "JWT_SECRET" | "JWT_PRIVATE_KEY" | "JWT_ACCEPT_HS256"> | string;
interface EdKey { kid: string; priv: KeyObject; pub: KeyObject }
const edKeys = new Map<string, Promise<EdKey>>();
/** Parses the Ed25519 private key once per value; the `kid` is its RFC 7638 thumbprint (the edge derives the same). */
export function edKey(pem: string): Promise<EdKey> {
  let p = edKeys.get(pem);
  if (!p) {
    const priv = pem.includes("-----BEGIN") ? createPrivateKey(pem) : createPrivateKey({ key: Buffer.from(pem.trim(), "base64"), format: "der", type: "pkcs8" });
    if (priv.asymmetricKeyType !== "ed25519") throw new Error("JWT_PRIVATE_KEY must be an Ed25519 key");
    const pub = createPublicKey(priv);
    p = exportJWK(pub).then(calculateJwkThumbprint).then((kid) => ({ kid, priv, pub }));
    edKeys.set(pem, p);
  }
  return p;
}

export async function signAccess(keys: AccessKeys, userId: string, deviceId: string, nowMs: number, extra: AccessExtra = {}) {
  const iat = Math.floor(nowMs / 1000);
  const jwt = new SignJWT({ did: deviceId, typ: "access", org: extra.org ?? null, kind: extra.kind ?? "person", ...(extra.scope ? { scp: extra.scope } : {}) })
    .setSubject(userId).setIssuedAt(iat).setExpirationTime(iat + ACCESS_TTL_S);
  if (typeof keys !== "string" && keys.JWT_PRIVATE_KEY) {
    const k = await edKey(keys.JWT_PRIVATE_KEY);
    return jwt.setProtectedHeader({ alg: "EdDSA", typ: "JWT", kid: k.kid }).sign(k.priv);
  }
  return jwt.setProtectedHeader({ alg: "HS256", typ: "JWT" }).sign(key(typeof keys === "string" ? keys : keys.JWT_SECRET));
}

export async function verifyAccess(keys: AccessKeys, token: string, nowMs: number) {
  try {
    const opts = { currentDate: new Date(nowMs) };
    const h = decodeProtectedHeader(token);
    let payload: JWTPayload;
    if (h.alg === "EdDSA" && typeof keys !== "string" && keys.JWT_PRIVATE_KEY) {
      const k = await edKey(keys.JWT_PRIVATE_KEY);
      if (h.kid !== k.kid) return null;
      ({ payload } = await jwtVerify(token, k.pub, { ...opts, algorithms: ["EdDSA"] }));
    } else if (h.alg === "HS256" && (typeof keys === "string" || keys.JWT_ACCEPT_HS256)) {
      ({ payload } = await jwtVerify(token, key(typeof keys === "string" ? keys : keys.JWT_SECRET), { ...opts, algorithms: ["HS256"] }));
    } else return null;
    if (payload.typ !== "access" || typeof payload.sub !== "string" || typeof payload.did !== "string") return null;
    return {
      userId: payload.sub, deviceId: payload.did,
      org: typeof payload.org === "string" ? payload.org : null, kind: payload.kind === "agent" ? "agent" as const : "person" as const,
    };
  } catch {
    return null;
  }
}

export async function issueRefreshToken(ctx: Ctx, deviceId: string) {
  const token = randomToken(32);
  await ctx.db.insert(refreshTokens).values({ deviceId, tokenHash: sha256(token), createdAt: new Date(ctx.clock.now()) });
  return token;
}

export async function authResult(ctx: Ctx, user: UserRow, device: DeviceRow): Promise<AuthResult> {
  const now = ctx.clock.now();
  return {
    user: userDto(user),
    device: deviceDto(device, device.id),
    accessToken: await signAccess(ctx.env, user.id, device.id, now, {
      org: (await activeMembership(ctx.db, user.id))?.org.id ?? null, kind: user.kind, scope: deviceScope(device),
    }),
    refreshToken: await issueRefreshToken(ctx, device.id),
    expiresIn: ACCESS_TTL_S,
  };
}

/** Revokes a device and all its refresh tokens; the edge drops its sockets via `revoke:<id>`. */
export async function revokeDevice(ctx: Ctx, deviceId: string, reason: string) {
  await revokeDevices(ctx, [deviceId], reason);
}

/** Batch-revokes multiple devices in bulk DB updates + pipelined Redis revocations (BE-17). */
export async function revokeDevices(ctx: Ctx, deviceIds: string[], reason: string) {
  const ids = [...new Set(deviceIds)];
  if (!ids.length) return;
  const now = new Date(ctx.clock.now());
  const rows = await ctx.db.select().from(devices).where(inArray(devices.id, ids));
  await ctx.db.update(devices).set({ revokedAt: now, revokedReason: reason }).where(and(inArray(devices.id, ids), isNull(devices.revokedAt)));
  await ctx.db.update(refreshTokens).set({ revokedAt: now }).where(and(inArray(refreshTokens.deviceId, ids), isNull(refreshTokens.revokedAt)));
  await ctx.events.revokeDevices(ids);
  const announced = new Set<string>();
  for (const row of rows) {
    if (row.platform === "node") {
      await removeDeviceFromSessions(ctx, row.userId, row.id);
      await releaseRevokedRunner(ctx, row.userId, row.id);
    }
    if (row.platform === "browser" || row.platform === "node") {
      const k = `${row.userId}:${row.platform}:${row.os ?? ""}`;
      if (!announced.has(k)) {
        announced.add(k);
        await announceComputerChange(ctx, row);
      }
    }
  }
}

/**
 * A removed computer that runs the agent loses the lease at once: the takeover bumps the gen and drops its runner token,
 * so /internal/instance/*, its tunnel re-auth and its files token stop working. If it was connected, the cloud starts now.
 */
async function releaseRevokedRunner(ctx: Ctx, userId: string, deviceId: string) {
  const inst = await ctx.orchestrator.get(userId);
  if (!inst || inst.runnerKind !== "device" || inst.runnerDeviceId !== deviceId) return;
  await ctx.orchestrator.runnerTakeover(inst, "revoked");
  if (inst.runnerOnline) void ctx.orchestrator.wake(userId, "system:runner-revoked").catch((err) => ctx.log.warn({ err: String(err), userId }, "runner revoke wake failed"));
}

/** Computers and browsers are connections too: after a rename, sign-out or removal (any path), tell the owner's open clients the card changed. */
export async function announceComputerChange(ctx: Ctx, d: { userId: string; platform: string; os: string | null }) {
  if (d.platform !== "browser" && d.platform !== "node") return;
  const id = d.platform === "node" ? "computers" : d.os === "safari" ? "safari" : "chrome";
  const conn = (await listConnections(ctx, d.userId)).find((c) => c.id === id);
  if (conn) await ctx.events.event(d.userId, "connection", conn);
}

export interface AuthInfo { user: UserRow; deviceId: string }
export interface OrgInfo { org: OrgRow; membership: MembershipRow; role: Role }
export type InstanceRow = typeof instances.$inferSelect;

/** Typed route helpers replacing raw `userAuth(req)` / `orgAuth(req)` / `instanceAuth(req)` non-null assertions (BE-25). */
export function userAuth<T = AuthInfo>(req: { auth?: T | null }): T {
  if (!req.auth) throw unauthorized();
  return req.auth;
}
export function orgAuth<T = OrgInfo>(req: { org?: T | null }): T {
  if (!req.org) throw forbidden("You're not in an organization");
  return req.org;
}
export function instanceAuth<T = InstanceRow>(req: { instance?: T | null }): T {
  if (!req.instance) throw unauthorized("Unknown instance token");
  return req.instance;
}
declare module "fastify" {
  interface FastifyRequest {
    auth: AuthInfo | null;
    org: OrgInfo | null;
    instance: typeof instances.$inferSelect | null;
  }
}

function bearer(req: FastifyRequest, scheme: string): string | null {
  const h = req.headers.authorization;
  if (!h) return null;
  const [s, ...rest] = h.split(" ");
  if (!s || s.toLowerCase() !== scheme.toLowerCase()) return null;
  return rest.join(" ").trim() || null;
}

/** A deleted account's tombstone (services/account-deletion.ts): its users row stays, but nothing may sign in as it. */
export const DELETED_DOMAIN = "deleted.invalid";
export const isDeletedAccountEmail = (email: string) => email.toLowerCase().endsWith(`@${DELETED_DOMAIN}`);

export function authHooks(ctx: Ctx) {
  const requireUser = async (req: FastifyRequest, _reply: FastifyReply) => {
    const tok = bearer(req, "Bearer");
    if (!tok) throw unauthorized();
    const claims = await verifyAccess(ctx.env, tok, ctx.clock.now());
    if (!claims) throw unauthorized("Invalid or expired token");
    const [row] = await ctx.db.select({ u: users, d: devices }).from(devices).innerJoin(users, eq(users.id, devices.userId))
      .where(eq(devices.id, claims.deviceId));
    if (!row || row.u.id !== claims.userId || row.d.revokedAt) throw unauthorized("Device revoked");
    if (isDeletedAccountEmail(row.u.email)) throw unauthorized("Account deleted");
    // Scope comes from the device row (never from the token), so it also covers tokens minted before the `scp` claim.
    if (deviceScope(row.d) && !deviceScopeAllows(req.method, req.routeOptions?.url, (req.params as { id?: string } | undefined)?.id, row.d.id)) throw deviceScopeDenied();
    req.auth = { user: row.u, deviceId: row.d.id };
  };
  const requireAdmin = async (req: FastifyRequest, reply: FastifyReply) => {
    await requireUser(req, reply);
    // Role alone is not enough: the address must be on the operator list right now and its inbox proven. A role left over
    // from an old list, or granted at sign-up to an unverified address, opens nothing.
    const u = userAuth(req).user;
    const listed = ctx.env.ADMIN_EMAILS.some((e) => e.trim().toLowerCase() === u.email.toLowerCase());
    if (u.role !== "admin" || !listed || !u.emailVerifiedAt) throw forbidden("Admins only");
  };
  const requireInstance = async (req: FastifyRequest) => {
    const tok = bearer(req, "Instance");
    if (!tok) throw unauthorized();
    const row = await ctx.orchestrator.byToken(tok);
    if (!row) throw unauthorized("Unknown instance token");
    req.instance = row;
  };
  const requireEdge = async (req: FastifyRequest) => {
    const tok = bearer(req, "Edge");
    if (!tok || !safeEqual(tok, ctx.env.EDGE_SHARED_SECRET)) throw unauthorized();
  };
  /** Signed-in person with an active membership in a live org (role from the DB, never from the token). */
  const requireOrg = async (req: FastifyRequest, reply: FastifyReply) => {
    await requireUser(req, reply);
    const m = await activeMembership(ctx.db, userAuth(req).user.id);
    if (!m) throw forbidden("You're not in an organization");
    req.org = { ...m, role: m.membership.role as Role };
  };
  /** requireOrg + the role has `perm` in ROLE_PERMISSIONS (including permissions merged in by other modules). */
  const requirePermission = (perm: string) => async (req: FastifyRequest, reply: FastifyReply) => {
    await requireOrg(req, reply);
    if (!hasPermission(orgAuth(req).role, perm)) throw forbidden(`Your role can't do this (needs ${perm})`);
  };
  return { requireUser, requireAdmin, requireInstance, requireEdge, requireOrg, requirePermission };
}
export type AuthHooks = ReturnType<typeof authHooks>;
