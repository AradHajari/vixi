// Shopify app install (OAuth authorization-code grant). docs/SHOPIFY.md "oauth.ts".
// start: authorize URL with a one-time `state` kept in connection_flows (kind shopify_oauth).
// callback: HMAC over the sorted query (timingSafeEqual), shop regex, state claimed atomically (a replay finds it complete), code exchange.
import { createHmac, timingSafeEqual } from "node:crypto";
import { normalizeShopDomain, SHOPIFY_SCOPES } from "@hermes/protocol";
import { and, eq } from "drizzle-orm";
import type { Ctx } from "../../context";
import { connectionFlows } from "../../db/schema";
import { randomToken } from "../../lib/crypto";
import { invalid, notConfigured } from "../../lib/errors";
import { probeShop, saveStore } from "./stores";

const FLOW_TTL_MS = 15 * 60_000;

export const oauthConfigured = (ctx: Ctx) => !!(ctx.env.SHOPIFY_CLIENT_ID && ctx.env.SHOPIFY_CLIENT_SECRET);
export const requestedScopes = (ctx: Ctx): string[] => SHOPIFY_SCOPES[ctx.env.SHOPIFY_SCOPES_TIER];
export const redirectUri = (ctx: Ctx) => `${ctx.env.HERMES_API_URL.replace(/\/$/, "")}/v1/shopify/oauth/callback`;

/** Shopify's signature: hex HMAC-SHA256 of `k=v&k=v` (keys sorted, `hmac` removed) with the app secret. */
export function oauthHmac(secret: string, query: Record<string, string>): string {
  const msg = Object.keys(query).filter((k) => k !== "hmac").sort().map((k) => `${k}=${query[k]}`).join("&");
  return createHmac("sha256", secret).update(msg).digest("hex");
}

export function verifyOauthHmac(secret: string, query: Record<string, unknown>): boolean {
  const given = typeof query.hmac === "string" ? query.hmac : "";
  if (!/^[0-9a-f]{64}$/i.test(given)) return false;
  const flat: Record<string, string> = {};
  for (const [k, v] of Object.entries(query)) if (typeof v === "string") flat[k] = v;
  const want = Buffer.from(oauthHmac(secret, flat), "hex");
  const got = Buffer.from(given, "hex");
  return want.length === got.length && timingSafeEqual(want, got);
}

/** `POST /v1/shopify/connect/start {shop}` → the authorize URL. */
export async function startInstall(ctx: Ctx, userId: string, shopInput: string): Promise<{ url: string }> {
  if (!oauthConfigured(ctx)) throw notConfigured("The Shopify app is not configured on this deployment. Connect with a custom-app Admin API token instead.");
  const shop = normalizeShopDomain(shopInput);
  if (!shop) throw invalid("Enter the store address, like yourstore.myshopify.com");
  const state = randomToken(24);
  await ctx.db.insert(connectionFlows).values({
    userId, connectionId: "shopify", kind: "shopify_oauth", oauthState: state, data: { shop }, expiresAt: new Date(ctx.clock.now() + FLOW_TTL_MS),
  });
  const u = new URL(`https://${shop}/admin/oauth/authorize`);
  u.searchParams.set("client_id", ctx.env.SHOPIFY_CLIENT_ID!);
  u.searchParams.set("scope", requestedScopes(ctx).join(","));
  u.searchParams.set("redirect_uri", redirectUri(ctx));
  u.searchParams.set("state", state);
  return { url: u.toString() };
}

export type CallbackResult = { ok: true; shop: string } | { ok: false; status: number; message: string };

/** The public redirect target. Never throws for user-caused failures; returns the page text to show. */
export async function handleCallback(ctx: Ctx, query: Record<string, unknown>): Promise<CallbackResult> {
  if (!oauthConfigured(ctx)) return { ok: false, status: 501, message: "Shopify is not configured" };
  if (!verifyOauthHmac(ctx.env.SHOPIFY_CLIENT_SECRET!, query)) return { ok: false, status: 400, message: "Invalid Shopify signature" };
  const shop = typeof query.shop === "string" ? normalizeShopDomain(query.shop) : null;
  if (!shop || typeof query.shop !== "string" || query.shop.toLowerCase() !== shop) return { ok: false, status: 400, message: "Invalid store" };
  const state = typeof query.state === "string" ? query.state : "";
  const code = typeof query.code === "string" ? query.code : "";
  if (!state) return { ok: false, status: 400, message: "Missing state" };
  const [seen] = await ctx.db.select().from(connectionFlows).where(and(eq(connectionFlows.oauthState, state), eq(connectionFlows.kind, "shopify_oauth")));
  const expired = { ok: false, status: 400, message: "This link expired. Try connecting again." } as const;
  if (!seen || seen.state !== "pending" || !seen.userId || seen.expiresAt.getTime() < ctx.clock.now()) return expired;
  if ((seen.data as { shop?: string }).shop !== shop) return { ok: false, status: 400, message: "This install was started for a different store" };
  // Claim the flow atomically: a second callback with the same state (a replay) finds it already used.
  const [flow] = await ctx.db.update(connectionFlows).set({ state: "complete" })
    .where(and(eq(connectionFlows.id, seen.id), eq(connectionFlows.state, "pending"))).returning();
  if (!flow) return expired;
  return exchange(ctx, seen.userId, shop, code, flow.id);
}

async function exchange(ctx: Ctx, userId: string, shop: string, code: string, flowId: string): Promise<CallbackResult> {
  const fail = async (error: string, message: string, status = 502): Promise<CallbackResult> => {
    await ctx.db.update(connectionFlows).set({ state: "failed", error }).where(eq(connectionFlows.id, flowId));
    return { ok: false, status, message };
  };
  if (!code) return fail("no_code", "Shopify did not send an authorization code", 400);
  let res: Response;
  try {
    res = await ctx.fetch(`https://${shop}/admin/oauth/access_token`, {
      method: "POST", headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ client_id: ctx.env.SHOPIFY_CLIENT_ID, client_secret: ctx.env.SHOPIFY_CLIENT_SECRET, code }),
    });
  } catch { return fail("token_exchange_failed", "Could not reach Shopify"); }
  const body = (await res.json().catch(() => ({}))) as { access_token?: unknown; scope?: unknown };
  if (!res.ok || typeof body.access_token !== "string" || !body.access_token) return fail(`token_exchange_${res.status}`, "Shopify did not accept the install");
  const token = body.access_token;
  let scopes = typeof body.scope === "string" ? body.scope.split(",").map((s) => s.trim()).filter(Boolean) : [];
  let probe;
  try { probe = await probeShop(ctx, shop, token); }
  catch { return fail("verify_failed", "Installed, but the store could not be verified"); }
  if (probe.scopes.length) scopes = probe.scopes;
  await saveStore(ctx, userId, { shop, token, scopes: [...new Set(scopes)].sort(), installKind: "oauth", probe, actor: "user" });
  return { ok: true, shop };
}
