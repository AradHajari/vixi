// Codex (ChatGPT) device-code login, ported from shopify-pagebuilder-hermes-agent/runtime/chatgpt/pagebuilder_chatgpt.py.
// The client polls; each poll makes at most one call to OpenAI, spaced by the server-issued interval.
import type { Ctx } from "../context";
import { upstream } from "../lib/errors";

export const MIN_POLL_INTERVAL_S = 3;
export const LOGIN_MAX_WAIT_S = 15 * 60;

const urls = (issuer: string) => ({
  usercode: `${issuer}/api/accounts/deviceauth/usercode`,
  token: `${issuer}/api/accounts/deviceauth/token`,
  oauthToken: `${issuer}/oauth/token`,
  redirect: `${issuer}/deviceauth/callback`,
  verification: `${issuer}/codex/device`,
});

const headers = { accept: "application/json", "content-type": "application/json", "user-agent": "hermes-cloud-control" };

export interface CodexStart { userCode: string; deviceAuthId: string; interval: number; expiresIn: number; verificationUri: string }

export async function codexStart(ctx: Ctx): Promise<CodexStart> {
  const u = urls(ctx.env.CODEX_ISSUER);
  let res: Response;
  try {
    res = await ctx.fetch(u.usercode, { method: "POST", headers, body: JSON.stringify({ client_id: ctx.env.CODEX_CLIENT_ID }) });
  } catch {
    throw upstream("Could not reach OpenAI to start the sign-in.");
  }
  if (res.status === 429) throw upstream("OpenAI is rate-limiting sign-in requests right now. Wait a minute and try again.");
  if (res.status !== 200) throw upstream(`OpenAI answered the sign-in request with status ${res.status}.`);
  const d = (await res.json().catch(() => ({}))) as { user_code?: string; device_auth_id?: string; interval?: number | string; expires_in?: number | string };
  const userCode = String(d.user_code ?? "").trim();
  const deviceAuthId = String(d.device_auth_id ?? "").trim();
  if (!userCode || !deviceAuthId) throw upstream("OpenAI's sign-in response was incomplete.");
  return {
    userCode, deviceAuthId,
    interval: Math.max(MIN_POLL_INTERVAL_S, Number(d.interval) || 5),
    expiresIn: Math.min(LOGIN_MAX_WAIT_S, Math.max(30, Number(d.expires_in) || LOGIN_MAX_WAIT_S)),
    verificationUri: u.verification,
  };
}

export type CodexPoll =
  | { state: "pending" }
  | { state: "complete"; authJson: string; account: { email: string | null; plan: string | null; accountId: string | null } }
  | { state: "failed"; error: string };

export function decodeJwtClaims(token: string): Record<string, unknown> {
  try { return JSON.parse(Buffer.from(token.split(".")[1] ?? "", "base64url").toString("utf8")) as Record<string, unknown>; } catch { return {}; }
}

export function accountFromAccessToken(token: string) {
  const c = decodeJwtClaims(token);
  const profile = (c["https://api.openai.com/profile"] ?? {}) as Record<string, unknown>;
  const auth = (c["https://api.openai.com/auth"] ?? {}) as Record<string, unknown>;
  const text = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);
  return { email: text(profile.email) ?? text(c.email), plan: text(auth.chatgpt_plan_type), accountId: text(auth.chatgpt_account_id) };
}

/** One poll step. Returns pending while the user has not approved yet (403/404 or 429). */
export async function codexPoll(ctx: Ctx, f: { deviceAuthId: string; userCode: string }): Promise<CodexPoll> {
  const u = urls(ctx.env.CODEX_ISSUER);
  let poll: Response;
  try {
    poll = await ctx.fetch(u.token, { method: "POST", headers, body: JSON.stringify({ device_auth_id: f.deviceAuthId, user_code: f.userCode }) });
  } catch {
    return { state: "pending" }; // transient
  }
  if (poll.status === 403 || poll.status === 404 || poll.status === 429) return { state: "pending" };
  if (poll.status !== 200) return { state: "failed", error: `OpenAI answered the sign-in check with status ${poll.status}.` };
  const code = (await poll.json().catch(() => ({}))) as { authorization_code?: string; code_verifier?: string };
  if (!code.authorization_code || !code.code_verifier) return { state: "failed", error: "OpenAI's sign-in confirmation was incomplete." };
  const tr = await ctx.fetch(u.oauthToken, {
    method: "POST",
    headers: { accept: "application/json", "content-type": "application/x-www-form-urlencoded", "user-agent": headers["user-agent"] },
    body: new URLSearchParams({
      grant_type: "authorization_code", code: code.authorization_code, redirect_uri: u.redirect, client_id: ctx.env.CODEX_CLIENT_ID, code_verifier: code.code_verifier,
    }),
  });
  if (tr.status !== 200) return { state: "failed", error: `OpenAI rejected the sign-in with status ${tr.status}.` };
  const t = (await tr.json().catch(() => ({}))) as { access_token?: string; refresh_token?: string; id_token?: string };
  if (!t.access_token || !t.refresh_token) return { state: "failed", error: "OpenAI did not return a usable sign-in token." };
  const account = accountFromAccessToken(t.access_token);
  // Codex CLI auth.json layout (~/.codex/auth.json).
  const authJson = JSON.stringify({
    OPENAI_API_KEY: null,
    tokens: { id_token: t.id_token ?? null, access_token: t.access_token, refresh_token: t.refresh_token, account_id: account.accountId },
    last_refresh: new Date(ctx.clock.now()).toISOString(),
  });
  return { state: "complete", authJson, account };
}
