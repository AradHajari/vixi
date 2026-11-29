// "Confirm it's you" for an account that has no password and no passkey (QA-013): it signed in with Google or an emailed code,
// more than RECENT_AUTH_MS ago. Allowing Vixi to do more in Auto mode (and the other step-up actions that read
// recentAuthMethod) then accepts a fresh Google confirmation of the SAME address on THIS device. The confirmation lives in
// Redis for RECENT_AUTH_MS, keyed by user and device, exactly like a fresh sign-in on that device.
import { and, eq, sql } from "drizzle-orm";
import type { Ctx } from "../context";
import { audit, connectionFlows, type users } from "../db/schema";
import { pkce, randomToken } from "../lib/crypto";
import { forbidden, HttpError, notConfigured, upstream } from "../lib/errors";
import { writeAudit } from "./audit";
import { assertSsoNotEnforced, enforcingOrg } from "@closed";
import { redisKey } from "../lib/redis";

export const GOOGLE_OAUTH = { auth: "https://accounts.google.com/o/oauth2/v2/auth", token: "https://oauth2.googleapis.com/token" };
/** connection_flows.connection_id of a Google step-up (the sign-in callback serves both; this one never signs anyone in). */
export const REAUTH_GOOGLE = "reauth:google";
const FLOW_TTL_MS = 10 * 60_000;

/** Atomic attempt counter (INCR + EXPIRE NX in one MULTI); lives in lib/counter.ts, re-exported for existing callers. */
export { bumpCounter } from "../lib/counter";

const recentKey = (userId: string, deviceId: string) => redisKey("reauth", "recent", userId, deviceId);

/** How a device confirmed it's the person (a step-up, not the sign-in itself): Google, the account password or a code
 *  emailed to the account address (POST /v1/me/reauth/confirm). */
export type StepUpMethod = "google" | "password" | "email_code";
const STEP_UP = /^(google|password|email_code):(\d+)$/;

/** How this device confirmed it's the person within RECENT_AUTH_MS (a step-up, not the sign-in itself), or null. */
export async function recentStepUp(ctx: Ctx, userId: string, deviceId: string): Promise<StepUpMethod | null> {
  const v = await ctx.redis.get(recentKey(userId, deviceId));
  const m = v ? STEP_UP.exec(v) : null;
  return m && Number(m[2]) > ctx.clock.now() ? (m[1] as StepUpMethod) : null;
}

/** Records that THIS device confirmed it's the person (the expiry is in the value, the app clock decides, and on the key). */
export async function recordStepUp(ctx: Ctx, userId: string, deviceId: string, method: StepUpMethod): Promise<void> {
  await ctx.redis.set(recentKey(userId, deviceId), `${method}:${ctx.clock.now() + ctx.env.RECENT_AUTH_MS}`, "PX", ctx.env.RECENT_AUTH_MS);
}

export const googleConfigured = (ctx: Ctx) => !!ctx.env.GOOGLE_CLIENT_ID && !!ctx.env.GOOGLE_CLIENT_SECRET;
/** Whether "Confirm with Google" is offered to this account: no password (that is offered instead), not held to its
 *  company's single sign-on (Google would bypass it), and an address Google vouches for (a Gmail address, or the account
 *  has signed in with Google before). The emailed code is always offered as well. */
export async function googleReauthOffered(ctx: Ctx, u: typeof users.$inferSelect): Promise<boolean> {
  if (!googleConfigured(ctx) || u.passwordHash) return false;
  const sso = await enforcingOrg(ctx, u.email.toLowerCase(), u.id);
  if (sso && !sso.breakGlass) return false;
  if (/@(gmail|googlemail)\.com$/i.test(u.email)) return true;
  const [hit] = await ctx.db.select({ id: audit.id }).from(audit)
    .where(and(eq(audit.userId, u.id), eq(audit.action, "auth.login"), sql`${audit.meta}->>'method' = 'google'`)).limit(1);
  return !!hit;
}
export const googleRedirectUri = (ctx: Ctx) => `${ctx.env.HERMES_API_URL}/v1/auth/oauth/google/callback`;

/** Google's id_token claims for an authorization code (PKCE). The token comes straight from Google over TLS. */
export async function googleClaims(ctx: Ctx, code: string, verifier: string): Promise<{ email?: string; email_verified?: boolean; name?: string }> {
  const res = await ctx.fetch(GOOGLE_OAUTH.token, {
    method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code, client_id: ctx.env.GOOGLE_CLIENT_ID!, client_secret: ctx.env.GOOGLE_CLIENT_SECRET!, code_verifier: verifier,
      grant_type: "authorization_code", redirect_uri: googleRedirectUri(ctx),
    }),
  });
  if (!res.ok) throw upstream(`Google token exchange failed (${res.status})`);
  const tok = (await res.json()) as { id_token?: string };
  return tok.id_token ? JSON.parse(Buffer.from(tok.id_token.split(".")[1] ?? "", "base64url").toString("utf8")) : {};
}

/** The Google page that confirms it's this person (the account's own address is suggested). Opened in a new window or the
 *  system browser; the app polls GET /v1/me/reauth until it says `recent`. */
export async function startGoogleReauth(ctx: Ctx, user: typeof users.$inferSelect, deviceId: string): Promise<{ url: string }> {
  if (!googleConfigured(ctx)) throw notConfigured("Confirming with Google isn't available on this server.");
  // An account its company holds to single sign-on confirms through that, never Google (same rule as Google sign-in).
  await assertSsoNotEnforced(ctx, user.email, user.id, "google_reauth");
  const { verifier, challenge } = pkce();
  const state = randomToken(24);
  await ctx.db.insert(connectionFlows).values({
    connectionId: REAUTH_GOOGLE, kind: "oidc", oauthState: state, userId: user.id, data: { verifier, deviceId },
    expiresAt: new Date(ctx.clock.now() + FLOW_TTL_MS),
  });
  const u = new URL(GOOGLE_OAUTH.auth);
  u.search = new URLSearchParams({
    client_id: ctx.env.GOOGLE_CLIENT_ID!, redirect_uri: googleRedirectUri(ctx), response_type: "code", scope: "openid email",
    state, code_challenge: challenge, code_challenge_method: "S256", prompt: "select_account", login_hint: user.email,
  }).toString();
  return { url: u.toString() };
}

/** The callback half: the flow is used up first (no replay), then Google must vouch for the account's own address. */
export async function finishGoogleReauth(ctx: Ctx, flow: typeof connectionFlows.$inferSelect, q: { code?: string; error?: string }, email: string): Promise<void> {
  const [used] = await ctx.db.update(connectionFlows).set({ state: "complete" })
    .where(and(eq(connectionFlows.id, flow.id), eq(connectionFlows.state, "pending"))).returning({ id: connectionFlows.id });
  if (!used) throw new HttpError(400, "invalid", "This confirmation link was already used. Try again from Vixi AI.");
  if (q.error || !q.code) throw new HttpError(400, "invalid", "Google stopped the confirmation. Try again from Vixi AI.");
  const data = flow.data as { verifier: string; deviceId: string };
  const claims = await googleClaims(ctx, q.code, data.verifier);
  if (!claims.email || claims.email_verified === false || claims.email.toLowerCase() !== email.toLowerCase()) {
    throw forbidden(`That Google account isn't the one you use for Vixi AI. Choose ${email} and try again.`);
  }
  await recordStepUp(ctx, flow.userId!, data.deviceId, "google");
  await writeAudit(ctx.db, { userId: flow.userId!, actor: `device:${data.deviceId}`, action: "auth.reauth", meta: { via: "google" } });
}

/** A plain page for the browser window the confirmation ran in (the app notices by itself). */
export function reauthPage(ok: boolean, message: string): string {
  const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  const title = ok ? "You're confirmed" : "Not confirmed";
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>`
    + `<style>body{font:16px/1.5 system-ui,sans-serif;margin:0;display:grid;place-items:center;min-height:100vh;background:#fafaf9;color:#1c1917}`
    + `main{max-width:420px;padding:24px}h1{font-size:20px;margin:0 0 8px}@media(prefers-color-scheme:dark){body{background:#1c1917;color:#fafaf9}}</style></head>`
    + `<body><main><h1>${title}</h1><p>${esc(message)}</p></main></body></html>`;
}
