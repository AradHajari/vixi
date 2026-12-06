import { connect, type ClientHttp2Session } from "node:http2";
import { importPKCS8, SignJWT } from "jose";
import type { PushPayload, PushPlatform, PushSender } from "./push";
import { logger } from "./logger";

/**
 * APNs and FCM senders. The tap target `url` travels as a top-level custom key in the APNs payload
 * and in the FCM `data` map (CONTRACT.md); the apps read it there and open it.
 *
 * Both senders are off unless their credentials are set, and a token the platform reports as gone
 * raises `DeviceGoneError`, so the caller can forget the device.
 */

export class DeviceGoneError extends Error {}

/**
 * The APNs JSON payload: alert, sound, category, and `url` and the other `data` keys beside (not
 * inside) `aps`. An `actionCategory` names the iOS notification category whose buttons the app
 * registered (Approve / Deny / Reply); the grouping `category` then travels as a custom key. A
 * `silent` payload is a background push that only updates the badge and tells the app what closed.
 */
export function apnsPayload(p: PushPayload): Record<string, unknown> {
  const extra: Record<string, unknown> = { ...p.data };
  if (p.url) extra.url = p.url;
  if (p.silent) {
    const aps: Record<string, unknown> = { "content-available": 1 };
    if (p.badge !== undefined) aps.badge = p.badge;
    return { aps, ...extra };
  }
  const passive = p.interruption === "passive";
  const aps: Record<string, unknown> = { alert: { title: p.title, body: p.body } };
  if (!passive) aps.sound = "default";
  if (p.interruption) aps["interruption-level"] = p.interruption;
  if (p.badge !== undefined) aps.badge = p.badge;
  if (p.threadId) aps["thread-id"] = p.threadId;
  if (p.actionCategory) {
    aps.category = p.actionCategory;
    if (p.category) extra.category = p.category;
  } else if (p.category) {
    aps.category = p.category;
  }
  return { aps, ...extra };
}

/** APNs request headers that depend on the payload (alert vs background, collapse id). */
export function apnsHeaders(p: PushPayload): Record<string, string> {
  const headers: Record<string, string> = p.silent
    ? { "apns-push-type": "background", "apns-priority": "5" }
    : { "apns-push-type": "alert", "apns-priority": p.interruption === "passive" ? "5" : "10" };
  if (p.collapseId) headers["apns-collapse-id"] = p.collapseId;
  if (p.expiresAt) headers["apns-expiration"] = String(Math.floor(p.expiresAt.getTime() / 1000));
  return headers;
}

/**
 * The FCM HTTP v1 message. `data` values must be strings.
 *
 * A notification message is shown by the system, which cannot add action buttons. A payload with
 * `actionCategory` (or `silent`) therefore goes as a data-only message: the app's messaging service
 * builds the notification itself, with Approve / Deny / Reply, on the `approvals` channel (or
 * withdraws one that closed). `title`, `body` and the action category then travel in `data`.
 * With `actionable: false` (`FCM_ACTIONABLE=0`: Android builds whose messaging service does not
 * draw approvals) approvals go as ordinary notification messages that open the app, and silent
 * pushes are not sent at all.
 */
export function fcmMessage(token: string, p: PushPayload, actionable = true): Record<string, unknown> | null {
  if (!actionable && p.silent) return null;
  const data: Record<string, string> = { ...p.data };
  if (p.url) data.url = p.url;
  if (p.category) data.category = p.category;
  if (p.badge !== undefined) data.badge = String(p.badge);
  const ttl = p.expiresAt ? { ttl: `${Math.max(0, Math.floor((p.expiresAt.getTime() - Date.now()) / 1000))}s` } : {};
  if (p.actionCategory) data.actionCategory = p.actionCategory;
  if (actionable && (p.silent || p.actionCategory)) {
    if (!p.silent) {
      data.title = p.title;
      data.body = p.body;
      if (p.interruption) data.interruption = p.interruption;
      if (p.collapseId) data.collapseId = p.collapseId;
    }
    return { message: { token, data, android: { priority: "HIGH", ...ttl } } };
  }
  const tag = p.collapseId ?? p.category;
  return {
    message: {
      token,
      notification: { title: p.title, body: p.body },
      ...(Object.keys(data).length ? { data } : {}),
      android: {
        priority: p.interruption === "passive" ? "NORMAL" : "HIGH",
        ...ttl,
        notification: {
          channel_id: "vixi",
          ...(tag ? { tag } : {}),
          ...(p.interruption === "passive" ? { notification_priority: "PRIORITY_LOW" } : {}),
        },
      },
    },
  };
}

// ---------------------------------------------------------------- APNs (token auth, HTTP/2)

export interface ApnsConfig {
  keyId: string;
  teamId: string;
  /** The .p8 key, PEM. */
  privateKey: string;
  bundleId: string;
  production: boolean;
}

/** One HTTP/2 request; replaceable in tests. */
export type Http2Request = (
  origin: string,
  headers: Record<string, string>,
  body: string,
) => Promise<{ status: number; body: string }>;

let apnsSession: { origin: string; session: ClientHttp2Session } | undefined;

const defaultHttp2Request: Http2Request = (origin, headers, body) =>
  new Promise((resolve, reject) => {
    if (!apnsSession || apnsSession.origin !== origin || apnsSession.session.closed || apnsSession.session.destroyed) {
      const session = connect(origin);
      session.on("error", () => session.destroy());
      session.unref();
      apnsSession = { origin, session };
    }
    const req = apnsSession.session.request({ ...headers, ":method": "POST" });
    let status = 0;
    let text = "";
    req.setEncoding("utf8");
    req.setTimeout(10_000, () => req.close());
    req.on("response", (h) => {
      status = Number(h[":status"] ?? 0);
    });
    req.on("data", (chunk: string) => {
      text += chunk;
    });
    req.on("end", () => resolve({ status, body: text }));
    req.on("error", reject);
    req.end(body);
  });

export class ApnsSender implements PushSender {
  private jwt: { value: string; at: number } | undefined;

  constructor(
    private readonly cfg: ApnsConfig,
    private readonly request: Http2Request = defaultHttp2Request,
  ) {}

  /** Provider tokens are reused for up to 50 minutes (Apple refuses ones older than an hour). */
  private async providerToken(): Promise<string> {
    if (this.jwt && Date.now() - this.jwt.at < 50 * 60_000) return this.jwt.value;
    const key = await importPKCS8(this.cfg.privateKey, "ES256");
    const value = await new SignJWT({})
      .setProtectedHeader({ alg: "ES256", kid: this.cfg.keyId })
      .setIssuer(this.cfg.teamId)
      .setIssuedAt()
      .sign(key);
    this.jwt = { value, at: Date.now() };
    return value;
  }

  async send(device: { platform: PushPlatform; token: string }, payload: PushPayload): Promise<void> {
    if (!/^[0-9a-f]{64,200}$/i.test(device.token)) throw new DeviceGoneError("not an APNs device token");
    const origin = this.cfg.production ? "https://api.push.apple.com" : "https://api.sandbox.push.apple.com";
    const res = await this.request(
      origin,
      {
        ":path": `/3/device/${device.token}`,
        authorization: `bearer ${await this.providerToken()}`,
        "apns-topic": this.cfg.bundleId,
        ...apnsHeaders(payload),
        "content-type": "application/json",
      },
      JSON.stringify(apnsPayload(payload)),
    );
    if (res.status === 200) return;
    const reason = safeReason(res.body);
    if (res.status === 410 || reason === "BadDeviceToken" || reason === "Unregistered") throw new DeviceGoneError(`APNs: ${reason}`);
    if (reason === "ExpiredProviderToken") this.jwt = undefined;
    throw new Error(`APNs ${res.status}: ${reason}`);
  }
}

function safeReason(body: string): string {
  try {
    const parsed = JSON.parse(body) as { reason?: unknown };
    return typeof parsed.reason === "string" ? parsed.reason : "unknown";
  } catch {
    return "unknown";
  }
}

// ---------------------------------------------------------------- FCM (HTTP v1, service account)

export interface FcmServiceAccount {
  project_id: string;
  client_email: string;
  private_key: string;
  token_uri?: string;
}

export class FcmSender implements PushSender {
  private access: { value: string; until: number } | undefined;

  constructor(
    private readonly account: FcmServiceAccount,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly actionable = true,
  ) {}

  private async accessToken(): Promise<string> {
    if (this.access && Date.now() < this.access.until) return this.access.value;
    const tokenUri = this.account.token_uri ?? "https://oauth2.googleapis.com/token";
    const key = await importPKCS8(this.account.private_key, "RS256");
    const assertion = await new SignJWT({ scope: "https://www.googleapis.com/auth/firebase.messaging" })
      .setProtectedHeader({ alg: "RS256", typ: "JWT" })
      .setIssuer(this.account.client_email)
      .setAudience(tokenUri)
      .setIssuedAt()
      .setExpirationTime("1h")
      .sign(key);
    const res = await this.fetchImpl(tokenUri, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion }),
    });
    if (!res.ok) throw new Error(`FCM auth ${res.status}`);
    const body = (await res.json()) as { access_token?: unknown; expires_in?: unknown };
    if (typeof body.access_token !== "string") throw new Error("FCM auth returned no token");
    const ttl = typeof body.expires_in === "number" ? body.expires_in : 3600;
    this.access = { value: body.access_token, until: Date.now() + (ttl - 120) * 1000 };
    return body.access_token;
  }

  async send(device: { platform: PushPlatform; token: string }, payload: PushPayload): Promise<void> {
    const message = fcmMessage(device.token, payload, this.actionable);
    if (!message) return;
    const url = `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(this.account.project_id)}/messages:send`;
    const res = await this.fetchImpl(url, {
      method: "POST",
      headers: { authorization: `Bearer ${await this.accessToken()}`, "content-type": "application/json" },
      body: JSON.stringify(message),
    });
    if (res.ok) return;
    const text = await res.text();
    if (res.status === 404 || /UNREGISTERED|registration-token-not-registered/.test(text)) throw new DeviceGoneError("FCM: unregistered");
    if (res.status === 401) this.access = undefined;
    throw new Error(`FCM ${res.status}`);
  }
}

// ---------------------------------------------------------------- routing by platform

export class PlatformPushSender implements PushSender {
  constructor(
    private readonly senders: Partial<Record<PushPlatform, PushSender>>,
    private readonly fallback: PushSender,
  ) {}

  async send(device: { platform: PushPlatform; token: string }, payload: PushPayload): Promise<void> {
    await (this.senders[device.platform] ?? this.fallback).send(device, payload);
  }
}

/** The senders the environment configures; platforms without credentials use `fallback`. */
export function sendersFromEnv(env: NodeJS.ProcessEnv, fallback: PushSender): PushSender {
  const senders: Partial<Record<PushPlatform, PushSender>> = {};
  const { APNS_KEY_ID, APNS_TEAM_ID, APNS_PRIVATE_KEY } = env;
  if (APNS_KEY_ID && APNS_TEAM_ID && APNS_PRIVATE_KEY) {
    senders.ios = new ApnsSender({
      keyId: APNS_KEY_ID,
      teamId: APNS_TEAM_ID,
      privateKey: APNS_PRIVATE_KEY.replaceAll(String.raw`\n`, "\n"),
      bundleId: env.APNS_BUNDLE_ID || "dev.tavix.vixi",
      production: env.APNS_ENVIRONMENT !== "sandbox",
    });
  }
  if (env.FCM_SERVICE_ACCOUNT_JSON) {
    try {
      const account = JSON.parse(env.FCM_SERVICE_ACCOUNT_JSON) as FcmServiceAccount;
      senders.android = new FcmSender(account, fetch, env.FCM_ACTIONABLE !== "0");
    } catch {
      logger.error("FCM_SERVICE_ACCOUNT_JSON is not valid JSON; Android push stays off");
    }
  }
  return new PlatformPushSender(senders, fallback);
}
