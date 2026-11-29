// Push notifications (Vixi AI for Work approvals, access requests, teammate digests): the mobile app registers a push
// token per device (`POST /v1/devices/:id/push-token`): an Expo token, or (Capacitor shell) a raw APNs hex token / FCM
// registration token with `provider: "apns" | "fcm"`. Control sends Expo through the Expo push API, APNs through
// token-auth HTTP/2 (APNS_* env), FCM through HTTP v1 (FCM_SERVICE_ACCOUNT_JSON) and browser subscriptions
// (`provider: "webpush"`, token = JSON PushSubscription) through VAPID web push (VAPID_* env). A provider with no credentials is
// logged once per send and skipped; it never throws.
// This plugs into notify.ts's setPushSender() hook, so every notifyUser() with push (approvals, escalations, access
// requests, digests) reaches the person's phones. Tokens of revoked devices are never used; Expo's
// `DeviceNotRegistered` receipts drop the token. Real delivery needs the app's FCM/APNs credentials in Expo (BLOCKED).
import { createCipheriv, createECDH, createHmac, createSign, createPrivateKey, randomBytes, sign as cryptoSign } from "node:crypto";
import http2 from "node:http2";
import { and, eq, inArray, isNull } from "drizzle-orm";
import type { Ctx } from "../context";
import { devices, pushTokens } from "../db/schema";
import { setPushSender, type PushMessage, type PushSender } from "./notify";

export const EXPO_PUSH_URL = "https://exp.host/--/api/v2/push/send";
/** Expo push tokens: ExponentPushToken[...] / ExpoPushToken[...]. */
export const EXPO_TOKEN = /^Expo(nent)?PushToken\[[A-Za-z0-9_-]{10,200}\]$/;
/** Raw APNs device tokens are 32 bytes (64 hex chars; longer ones exist on newer iOS). */
export const APNS_TOKEN = /^[0-9a-fA-F]{64,200}$/;
/** FCM registration tokens: long opaque strings of URL-safe characters plus ':'. */
export const FCM_TOKEN = /^[A-Za-z0-9_:.\-]{100,4096}$/;
export const PUSH_PROVIDERS = ["expo", "apns", "fcm", "webpush"] as const;
export type PushProvider = (typeof PUSH_PROVIDERS)[number];
/** Browser push services we deliver to (endpoint hosts; anything else is refused so control never POSTs to arbitrary URLs). */
export const WEBPUSH_HOST = /(^|\.)(googleapis\.com|mozilla\.com|mozaws\.net|push\.apple\.com|notify\.windows\.com)$/;
export interface WebPushSubscription { endpoint: string; keys: { p256dh: string; auth: string } }
/** Parses a JSON PushSubscription token: https endpoint on a known push service, p256dh = 65-byte point, auth = 16 bytes. */
export function parseWebPushToken(token: string): WebPushSubscription | null {
  try {
    const j = JSON.parse(token) as Partial<WebPushSubscription>;
    if (typeof j.endpoint !== "string" || typeof j.keys?.p256dh !== "string" || typeof j.keys?.auth !== "string") return null;
    const u = new URL(j.endpoint);
    if (u.protocol !== "https:" || !WEBPUSH_HOST.test(u.hostname)) return null;
    const p = Buffer.from(j.keys.p256dh, "base64url"), a = Buffer.from(j.keys.auth, "base64url");
    if (p.length !== 65 || p[0] !== 4 || a.length !== 16) return null;
    return { endpoint: j.endpoint, keys: { p256dh: j.keys.p256dh, auth: j.keys.auth } };
  } catch { return null; }
}
/** True when `token` has the shape of the named provider's tokens. */
export function validPushToken(provider: PushProvider, token: string): boolean {
  if (provider === "webpush") return token.length <= 4096 && !!parseWebPushToken(token);
  return provider === "expo" ? EXPO_TOKEN.test(token) : provider === "apns" ? APNS_TOKEN.test(token) : FCM_TOKEN.test(token);
}
/** Approvals and "needs your input" go out high priority on the approvals channel. */
const urgent = (m: { kind: string }) => m.kind === "approval" || m.kind === "session_input" || m.kind === "node_approval" || m.kind === "helper_input";
const BATCH = 100; // Expo accepts up to 100 messages per request

interface ExpoTicket { status: "ok" | "error"; id?: string; message?: string; details?: { error?: string } }

interface Row { token: string; deviceId: string; provider: PushProvider }

export interface PushOutcome { /** Tokens the notice was meant for. */ tokens: number; /** How many a provider accepted. */ accepted: number }

/** Every provider runs on its own: one that throws (an outage, a bad credential) never keeps the others from sending. */
async function sendAll(ctx: Ctx, m: PushMessage, rows: Row[]): Promise<PushOutcome> {
  const senders: Array<[PushProvider, (ctx: Ctx, m: PushMessage, rows: Row[]) => Promise<number>]> = [["expo", sendExpo], ["apns", sendApns], ["fcm", sendFcm], ["webpush", sendWebPush]];
  let accepted = 0;
  for (const [provider, send] of senders) {
    const mine = rows.filter((r) => r.provider === provider);
    if (!mine.length) continue;
    try { accepted += await send(ctx, m, mine); }
    catch (err) { ctx.log.warn({ err: String(err), kind: m.kind, provider, devices: mine.length }, "push provider failed"); }
  }
  return { tokens: rows.length, accepted };
}

/** sendPush with the numbers a caller needs to decide whether the notice went out at all (dedupe keys, retries). */
export async function sendPushDetailed(ctx: Ctx, m: PushMessage): Promise<PushOutcome> {
  const rows: Row[] = await ctx.db.select({ token: pushTokens.token, deviceId: pushTokens.deviceId, provider: pushTokens.provider }).from(pushTokens)
    .innerJoin(devices, eq(devices.id, pushTokens.deviceId))
    .where(and(eq(pushTokens.userId, m.userId), isNull(devices.revokedAt), ...(m.deviceIds?.length ? [inArray(pushTokens.deviceId, m.deviceIds)] : [])));
  return sendAll(ctx, m, rows);
}

/** Sends one notice to every active device of the user that registered a token, per provider. Returns how many were accepted. */
export async function sendPush(ctx: Ctx, m: PushMessage): Promise<number> {
  return (await sendPushDetailed(ctx, m)).accepted;
}
export const sendExpoPush = sendPush;
/** sendPush limited to the user's devices without local event reminders (calendar `event_reminder` pushes). */
export async function sendPushSkippingLocalReminders(ctx: Ctx, m: PushMessage): Promise<number> {
  const rows: Row[] = await ctx.db.select({ token: pushTokens.token, deviceId: pushTokens.deviceId, provider: pushTokens.provider }).from(pushTokens)
    .innerJoin(devices, eq(devices.id, pushTokens.deviceId))
    .where(and(eq(pushTokens.userId, m.userId), isNull(devices.revokedAt), eq(pushTokens.localEventReminders, false)));
  return (await sendAll(ctx, m, rows)).accepted;
}

async function sendExpo(ctx: Ctx, m: PushMessage, rows: Row[]): Promise<number> {
  if (!rows.length) return 0;
  const url = ctx.env.EXPO_PUSH_URL || EXPO_PUSH_URL;
  const headers: Record<string, string> = { accept: "application/json", "content-type": "application/json", "accept-encoding": "gzip, deflate" };
  if (ctx.env.EXPO_ACCESS_TOKEN) headers.authorization = `Bearer ${ctx.env.EXPO_ACCESS_TOKEN}`;
  let ok = 0;
  for (let i = 0; i < rows.length; i += BATCH) {
    const chunk = rows.slice(i, i + BATCH);
    const messages = chunk.map((r) => ({
      to: r.token, title: m.title.slice(0, 120), body: m.body.slice(0, 180), sound: "default", priority: urgent(m) ? "high" : "default",
      channelId: urgent(m) ? "approvals" : "default",
      // The app deep-links with `url` (e.g. /app/work/approvals?id=…); `kind` lets it group and badge.
      data: { url: m.url, kind: m.kind, ...(m.data ?? {}) },
    }));
    // One failed batch (Expo down, 429, 5xx) must not stop the next batch or the other providers.
    let res: Response;
    try { res = await ctx.fetch(url, { method: "POST", headers, body: JSON.stringify(messages) }); }
    catch (err) { ctx.log.warn({ err: String(err), kind: m.kind }, "expo push failed"); continue; }
    if (!res.ok) { ctx.log.warn({ kind: m.kind, status: res.status }, "expo push failed"); continue; }
    const body = (await res.json().catch(() => ({}))) as { data?: ExpoTicket[] };
    const tickets = Array.isArray(body.data) ? body.data : [];
    const dead: string[] = [];
    tickets.forEach((t, j) => {
      if (t.status === "ok") ok++;
      else if (t.details?.error === "DeviceNotRegistered" && chunk[j]) dead.push(chunk[j]!.deviceId);
    });
    // Only the token that was reported dead goes: the device may have registered a new one meanwhile.
    for (const r of chunk.filter((r) => dead.includes(r.deviceId))) await ctx.db.delete(pushTokens).where(and(eq(pushTokens.deviceId, r.deviceId), eq(pushTokens.token, r.token)));
    const failed = tickets.filter((t) => t.status === "error" && t.details?.error !== "DeviceNotRegistered");
    if (failed.length) ctx.log.warn({ kind: m.kind, errors: failed.map((t) => t.details?.error ?? t.message ?? "error").slice(0, 5) }, "expo push tickets failed");
  }
  return ok;
}

const b64u = (b: Buffer | string) => Buffer.from(b).toString("base64url");
const dropTokens = (ctx: Ctx, deviceIds: string[]) => deviceIds.length ? ctx.db.delete(pushTokens).where(inArray(pushTokens.deviceId, deviceIds)) : Promise.resolve();

// ---- APNs (token auth, HTTP/2) -------------------------------------------------------------------------------------
export interface ApnsRequest { host: string; token: string; jwt: string; topic: string; payload: string; priority: "10" | "5"; collapseId?: string }
export interface ApnsResult { status: number; reason?: string }
export type ApnsTransport = (r: ApnsRequest) => Promise<ApnsResult>;

/** Default transport: one HTTP/2 request per token (APNs requires HTTP/2; Node's fetch is HTTP/1.1). */
const http2Transport: ApnsTransport = (r) => new Promise((resolve, reject) => {
  const c = http2.connect(`https://${r.host}`);
  c.on("error", reject);
  const req = c.request({
    ":method": "POST", ":path": `/3/device/${r.token}`, authorization: `bearer ${r.jwt}`, "apns-topic": r.topic,
    "apns-push-type": "alert", "apns-priority": r.priority, "content-type": "application/json",
  });
  let status = 0; let buf = "";
  req.setTimeout(10_000, () => { req.close(); reject(new Error("apns timeout")); });
  req.on("response", (h) => { status = Number(h[":status"] ?? 0); });
  req.on("data", (d: Buffer) => { buf += d.toString(); });
  req.on("end", () => { c.close(); let reason: string | undefined; try { reason = (JSON.parse(buf) as { reason?: string }).reason; } catch { /* empty body on 200 */ } resolve({ status, reason }); });
  req.on("error", (e) => { c.close(); reject(e); });
  req.end(r.payload);
});
let apnsTransport: ApnsTransport = http2Transport;
/** Tests plug a fake in; null restores the real HTTP/2 transport. */
export function setApnsTransport(t: ApnsTransport | null) { apnsTransport = t ?? http2Transport; }

let apnsJwt: { key: string; iat: number; jwt: string } | null = null;
/** ES256 provider token, cached for 40 minutes (APNs wants one refreshed between 20 and 60 minutes). */
export function apnsProviderToken(keyPem: string, keyId: string, teamId: string, nowMs: number): string {
  const cacheKey = `${keyId}|${teamId}|${keyPem.length}`;
  if (apnsJwt && apnsJwt.key === cacheKey && nowMs - apnsJwt.iat < 40 * 60_000) return apnsJwt.jwt;
  const iat = Math.floor(nowMs / 1000);
  const head = b64u(JSON.stringify({ alg: "ES256", kid: keyId }));
  const body = b64u(JSON.stringify({ iss: teamId, iat }));
  const sig = cryptoSign("sha256", Buffer.from(`${head}.${body}`), { key: createPrivateKey(keyPem), dsaEncoding: "ieee-p1363" });
  const jwt = `${head}.${body}.${b64u(sig)}`;
  apnsJwt = { key: cacheKey, iat: nowMs, jwt };
  return jwt;
}

async function sendApns(ctx: Ctx, m: PushMessage, rows: Row[]): Promise<number> {
  if (!rows.length) return 0;
  const { APNS_KEY_P8, APNS_KEY_ID, APNS_TEAM_ID } = ctx.env;
  if (!APNS_KEY_P8 || !APNS_KEY_ID || !APNS_TEAM_ID) { ctx.log.info({ kind: m.kind, devices: rows.length }, "apns push skipped: APNS_KEY_P8/APNS_KEY_ID/APNS_TEAM_ID not configured"); return 0; }
  let jwt: string;
  try { jwt = apnsProviderToken(APNS_KEY_P8.replace(/\\n/g, "\n"), APNS_KEY_ID, APNS_TEAM_ID, ctx.clock.now()); }
  catch (err) { ctx.log.warn({ err: String(err) }, "apns push skipped: bad APNS_KEY_P8"); return 0; }
  const host = ctx.env.APNS_ENV === "sandbox" ? "api.sandbox.push.apple.com" : "api.push.apple.com";
  const payload = JSON.stringify({
    aps: { alert: { title: m.title.slice(0, 120), body: m.body.slice(0, 180) }, sound: "default", "thread-id": m.kind },
    url: m.url, kind: m.kind, ...(m.data ?? {}),
  });
  let ok = 0; const dead: string[] = [];
  for (const r of rows) {
    try {
      const res = await apnsTransport({ host, token: r.token, jwt, topic: ctx.env.APNS_TOPIC || "dev.tavix.app", payload, priority: urgent(m) ? "10" : "5" });
      if (res.status === 200) ok++;
      else if (res.status === 410 || res.reason === "BadDeviceToken" || res.reason === "Unregistered") dead.push(r.deviceId);
      else ctx.log.warn({ kind: m.kind, status: res.status, reason: res.reason }, "apns push failed");
    } catch (err) { ctx.log.warn({ err: String(err), kind: m.kind }, "apns push failed"); }
  }
  await dropTokens(ctx, dead);
  return ok;
}

// ---- FCM (HTTP v1, service-account OAuth) --------------------------------------------------------------------------
interface ServiceAccount { project_id: string; client_email: string; private_key: string; token_uri?: string }
let fcmAccess: { exp: number; token: string; email: string } | null = null;

function serviceAccount(raw: string | undefined): ServiceAccount | null {
  if (!raw) return null;
  try {
    const j = JSON.parse(raw.trim().startsWith("{") ? raw : Buffer.from(raw, "base64").toString("utf8")) as Partial<ServiceAccount>;
    return j.project_id && j.client_email && j.private_key ? (j as ServiceAccount) : null;
  } catch { return null; }
}

async function fcmAccessToken(ctx: Ctx, sa: ServiceAccount): Promise<string> {
  const now = ctx.clock.now();
  if (fcmAccess && fcmAccess.email === sa.client_email && fcmAccess.exp - 60_000 > now) return fcmAccess.token;
  const uri = sa.token_uri || "https://oauth2.googleapis.com/token";
  const iat = Math.floor(now / 1000);
  const unsigned = `${b64u(JSON.stringify({ alg: "RS256", typ: "JWT" }))}.${b64u(JSON.stringify({ iss: sa.client_email, scope: "https://www.googleapis.com/auth/firebase.messaging", aud: uri, iat, exp: iat + 3600 }))}`;
  const sig = createSign("RSA-SHA256").update(unsigned).sign(sa.private_key);
  const res = await ctx.fetch(uri, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: `${unsigned}.${b64u(sig)}` }) });
  if (!res.ok) throw new Error(`fcm oauth ${res.status}`);
  const j = (await res.json()) as { access_token?: string; expires_in?: number };
  if (!j.access_token) throw new Error("fcm oauth: no access_token");
  fcmAccess = { exp: now + (j.expires_in ?? 3600) * 1000, token: j.access_token, email: sa.client_email };
  return j.access_token;
}

async function sendFcm(ctx: Ctx, m: PushMessage, rows: Row[]): Promise<number> {
  if (!rows.length) return 0;
  const sa = serviceAccount(ctx.env.FCM_SERVICE_ACCOUNT_JSON);
  if (!sa) { ctx.log.info({ kind: m.kind, devices: rows.length }, "fcm push skipped: FCM_SERVICE_ACCOUNT_JSON not configured"); return 0; }
  let access: string;
  try { access = await fcmAccessToken(ctx, sa); }
  catch (err) { ctx.log.warn({ err: String(err) }, "fcm push skipped: could not get an access token"); return 0; }
  const url = `${ctx.env.FCM_URL || "https://fcm.googleapis.com"}/v1/projects/${encodeURIComponent(sa.project_id)}/messages:send`;
  const data: Record<string, string> = { url: m.url, kind: m.kind };
  for (const [k, v] of Object.entries(m.data ?? {})) data[k] = typeof v === "string" ? v : JSON.stringify(v); // FCM data values must be strings
  let ok = 0; const dead: string[] = [];
  for (const r of rows) {
    try {
      const res = await ctx.fetch(url, { method: "POST", headers: { authorization: `Bearer ${access}`, "content-type": "application/json" }, body: JSON.stringify({ message: {
        token: r.token, notification: { title: m.title.slice(0, 120), body: m.body.slice(0, 180) }, data,
        android: { priority: urgent(m) ? "HIGH" : "NORMAL", notification: { channel_id: urgent(m) ? "approvals" : "default" } },
      } }) });
      if (res.ok) ok++;
      else {
        const e = (await res.json().catch(() => ({}))) as { error?: { status?: string; details?: Array<{ errorCode?: string }> } };
        const code = e.error?.details?.find((d) => d.errorCode)?.errorCode ?? e.error?.status;
        if (res.status === 404 || code === "UNREGISTERED") dead.push(r.deviceId);
        else { if (res.status === 401) fcmAccess = null; ctx.log.warn({ kind: m.kind, status: res.status, code }, "fcm push failed"); }
      }
    } catch (err) { ctx.log.warn({ err: String(err), kind: m.kind }, "fcm push failed"); }
  }
  await dropTokens(ctx, dead);
  return ok;
}

// ---- Web push (RFC 8030 + VAPID RFC 8292 + aes128gcm payload encryption RFC 8291), hand-rolled on node:crypto -------
const hmac256 = (key: Buffer, data: Buffer) => createHmac("sha256", key).update(data).digest();
/** HKDF (RFC 5869) with one output block, enough for every length used here (<= 32). */
const hkdf = (salt: Buffer, ikm: Buffer, info: Buffer, len: number) => hmac256(hmac256(salt, ikm), Buffer.concat([info, Buffer.from([1])])).subarray(0, len);

/** Encrypts `plaintext` for one subscription as a single aes128gcm record (RFC 8291). */
export function encryptWebPush(sub: WebPushSubscription, plaintext: Buffer, salt = randomBytes(16)): Buffer {
  const ephemeral = createECDH("prime256v1");
  ephemeral.generateKeys();
  const uaPublic = Buffer.from(sub.keys.p256dh, "base64url");
  const authSecret = Buffer.from(sub.keys.auth, "base64url");
  const asPublic = ephemeral.getPublicKey();
  const shared = ephemeral.computeSecret(uaPublic);
  const ikm = hkdf(authSecret, shared, Buffer.concat([Buffer.from("WebPush: info\0"), uaPublic, asPublic]), 32);
  const cek = hkdf(salt, ikm, Buffer.from("Content-Encoding: aes128gcm\0"), 16);
  const nonce = hkdf(salt, ikm, Buffer.from("Content-Encoding: nonce\0"), 12);
  const c = createCipheriv("aes-128-gcm", cek, nonce);
  const body = Buffer.concat([c.update(Buffer.concat([plaintext, Buffer.from([2])])), c.final(), c.getAuthTag()]);
  const head = Buffer.alloc(21); salt.copy(head, 0); head.writeUInt32BE(4096, 16); head[20] = asPublic.length;
  return Buffer.concat([head, asPublic, body]);
}

/** VAPID `Authorization` header value for an endpoint (ES256 JWT valid 12 h). Keys are base64url (raw point / raw scalar). */
export function vapidAuth(endpoint: string, publicKey: string, privateKey: string, subject: string, nowMs: number): string {
  const pub = Buffer.from(publicKey, "base64url");
  if (pub.length !== 65 || pub[0] !== 4) throw new Error("VAPID_PUBLIC_KEY must be a 65-byte uncompressed P-256 point (base64url)");
  const key = createPrivateKey({ format: "jwk", key: { kty: "EC", crv: "P-256", d: privateKey, x: b64u(pub.subarray(1, 33)), y: b64u(pub.subarray(33)) } });
  const unsigned = `${b64u(JSON.stringify({ typ: "JWT", alg: "ES256" }))}.${b64u(JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(nowMs / 1000) + 12 * 3600, sub: subject }))}`;
  const sig = cryptoSign("sha256", Buffer.from(unsigned), { key, dsaEncoding: "ieee-p1363" });
  return `vapid t=${unsigned}.${b64u(sig)}, k=${publicKey}`;
}

async function sendWebPush(ctx: Ctx, m: PushMessage, rows: Row[]): Promise<number> {
  if (!rows.length) return 0;
  const { VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT } = ctx.env;
  if (!VAPID_PUBLIC_KEY || !VAPID_PRIVATE_KEY) { ctx.log.info({ kind: m.kind, devices: rows.length }, "web push skipped: VAPID_PUBLIC_KEY/VAPID_PRIVATE_KEY not configured"); return 0; }
  // The service worker reads this JSON: title/body, the url to open, and data to tell whether an open window already shows it.
  const payload = Buffer.from(JSON.stringify({ title: m.title.slice(0, 120), body: m.body.slice(0, 180), url: m.url, kind: m.kind, data: m.data ?? {} }));
  let ok = 0; const dead: string[] = [];
  for (const r of rows) {
    const sub = parseWebPushToken(r.token);
    if (!sub) { dead.push(r.deviceId); continue; }
    try {
      const res = await ctx.fetch(sub.endpoint, { method: "POST", headers: {
        authorization: vapidAuth(sub.endpoint, VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT, ctx.clock.now()),
        "content-encoding": "aes128gcm", "content-type": "application/octet-stream", ttl: "86400",
        urgency: urgent(m) ? "high" : "normal",
      }, body: new Uint8Array(encryptWebPush(sub, payload)) });
      if (res.ok) ok++;
      else if (res.status === 404 || res.status === 410) dead.push(r.deviceId);
      else ctx.log.warn({ kind: m.kind, status: res.status }, "web push failed");
    } catch (err) { ctx.log.warn({ err: String(err), kind: m.kind }, "web push failed"); }
  }
  await dropTokens(ctx, dead);
  return ok;
}

export const expoPushSender: PushSender = async (ctx, m) => { await sendPush(ctx, m); };

/** Registers (or replaces) the push token of one of the caller's own active devices. */
export async function registerPushToken(ctx: Ctx, userId: string, deviceId: string, token: string, provider: PushProvider = "expo") {
  const now = new Date(ctx.clock.now());
  await ctx.db.transaction(async (tx) => {
    // A token moves with the app install: drop it from any other device first.
    await tx.delete(pushTokens).where(eq(pushTokens.token, token));
    await tx.insert(pushTokens).values({ deviceId, userId, provider, token, createdAt: now, updatedAt: now })
      .onConflictDoUpdate({ target: pushTokens.deviceId, set: { token, provider, updatedAt: now, lastError: null } });
  });
}

/** Turns on push delivery (Expo, APNs, FCM) (unless PUSH_PROVIDER=off). */
export function initPush(ctx: Ctx) {
  if (ctx.env.PUSH_PROVIDER === "off") return;
  setPushSender(expoPushSender);
}
