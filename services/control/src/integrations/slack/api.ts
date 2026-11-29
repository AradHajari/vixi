// Minimal Slack Web API client (form-encoded POSTs, which every method accepts) with an injectable fetch, plus the
// v0 request signature check used by the Events, slash command and interactivity endpoints.
import { createHmac, timingSafeEqual } from "node:crypto";

export const SLACK_API = "https://slack.com/api";
export const SLACK_AUTHORIZE = "https://slack.com/oauth/v2/authorize";
export const REPLAY_WINDOW_S = 5 * 60;

export const BOT_SCOPES = [
  "app_mentions:read", "channels:history", "channels:read", "groups:history", "groups:read", "chat:write", "chat:write.customize",
  "commands", "im:history", "im:read", "im:write", "users:read", "users:read.email", "reactions:read", "files:read",
] as const;

/** Errors that mean the install is gone: the app is disabled for the org when one comes back. */
export const DEAD_TOKEN_ERRORS = new Set(["invalid_auth", "token_revoked", "account_inactive", "not_authed", "team_disabled", "app_uninstalled"]);

export class SlackApiError extends Error {
  constructor(readonly method: string, readonly code: string) { super(`Slack ${method}: ${code}`); }
}

export type SlackParams = Record<string, string | number | boolean | undefined | null | object>;

export class SlackApi {
  constructor(private token: string | null, private fetchImpl: typeof fetch) {}

  async call<T = Record<string, unknown>>(method: string, params: SlackParams = {}, auth?: { basic: string }): Promise<T & { ok: true }> {
    const body = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      if (v === undefined || v === null) continue;
      body.set(k, typeof v === "object" ? JSON.stringify(v) : String(v));
    }
    const headers: Record<string, string> = { "content-type": "application/x-www-form-urlencoded" };
    if (auth) headers.authorization = `Basic ${auth.basic}`;
    else if (this.token) headers.authorization = `Bearer ${this.token}`;
    const res = await this.fetchImpl(`${SLACK_API}/${method}`, { method: "POST", headers, body: body.toString() });
    if (res.status === 429) throw new SlackApiError(method, "ratelimited");
    const json = (await res.json().catch(() => ({ ok: false, error: `http_${res.status}` }))) as { ok: boolean; error?: string };
    if (!json.ok) throw new SlackApiError(method, json.error ?? "error");
    return json as T & { ok: true };
  }

  postMessage(p: { channel: string; text: string; blocks?: unknown[]; thread_ts?: string | null; username?: string; icon_url?: string; icon_emoji?: string; unfurl_links?: boolean }) {
    return this.call<{ ts: string; channel: string }>("chat.postMessage", { unfurl_links: false, ...p });
  }
  postEphemeral(p: { channel: string; user: string; text: string; blocks?: unknown[]; thread_ts?: string | null }) {
    return this.call("chat.postEphemeral", p);
  }
  async openDm(user: string): Promise<string> {
    const r = await this.call<{ channel: { id: string } }>("conversations.open", { users: user });
    return r.channel.id;
  }
  async channelInfo(channel: string) {
    return (await this.call<{ channel: SlackChannelInfo }>("conversations.info", { channel })).channel;
  }
  async members(channel: string): Promise<string[]> {
    const out: string[] = [];
    let cursor: string | undefined;
    for (let i = 0; i < 20; i++) {
      const r = await this.call<{ members: string[]; response_metadata?: { next_cursor?: string } }>("conversations.members", { channel, limit: 500, cursor });
      out.push(...r.members);
      cursor = r.response_metadata?.next_cursor || undefined;
      if (!cursor) break;
    }
    return out;
  }
  async userInfo(user: string) {
    return (await this.call<{ user: SlackUserInfo }>("users.info", { user })).user;
  }
  async lookupByEmail(email: string) {
    return (await this.call<{ user: SlackUserInfo }>("users.lookupByEmail", { email })).user;
  }
  publishHome(user: string, blocks: unknown[]) {
    return this.call("views.publish", { user_id: user, view: { type: "home", blocks } });
  }
}

export interface SlackChannelInfo { id: string; name?: string; is_im?: boolean; is_mpim?: boolean; is_private?: boolean; is_ext_shared?: boolean; is_shared?: boolean; is_org_shared?: boolean }
export interface SlackUserInfo { id: string; name?: string; real_name?: string; deleted?: boolean; is_bot?: boolean; is_app_user?: boolean; is_restricted?: boolean; is_stranger?: boolean; profile?: { email?: string; real_name?: string } }

/** POSTs a response_url payload (slash commands and interactivity). */
export async function respond(fetchImpl: typeof fetch, url: string, payload: Record<string, unknown>) {
  if (!/^https:\/\/hooks\.slack\.com\//.test(url)) throw new Error("not a Slack response_url");
  const res = await fetchImpl(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) });
  if (!res.ok) throw new Error(`response_url ${res.status}`);
}

/**
 * Slack request signing v0: `v0=hex(HMAC-SHA256(signing secret, "v0:" + ts + ":" + raw body))`, timestamp within
 * 5 minutes of now (replay window). Constant-time comparison.
 */
export function verifySlackSignature(secret: string, o: { timestamp: string | undefined; signature: string | undefined; body: string; nowMs: number }): "ok" | "stale" | "bad" {
  if (!o.timestamp || !o.signature || !/^\d{1,12}$/.test(o.timestamp)) return "bad";
  if (Math.abs(o.nowMs / 1000 - Number(o.timestamp)) > REPLAY_WINDOW_S) return "stale";
  const expected = `v0=${createHmac("sha256", secret).update(`v0:${o.timestamp}:${o.body}`).digest("hex")}`;
  const a = Buffer.from(expected);
  const b = Buffer.from(o.signature);
  return a.length === b.length && timingSafeEqual(a, b) ? "ok" : "bad";
}

export function signSlackBody(secret: string, timestamp: string, body: string) {
  return `v0=${createHmac("sha256", secret).update(`v0:${timestamp}:${body}`).digest("hex")}`;
}
