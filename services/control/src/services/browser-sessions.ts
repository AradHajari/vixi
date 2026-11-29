// Per-site browser sessions (QA-160): when a user signs in to a site themselves in the cloud browser (Continue with Google /
// Apple, SSO, 2FA), the instance keeps that site's cookies here so Vixi stays signed in after the browser closes or the
// instance restarts. Cookies are a hidden (`system`) vault item per site, envelope-encrypted like every secret, readable
// only by that user's instance, never shown in chat. The user sees a "Saved site logins" row for the site with its method.
import { SOCIAL_PROVIDER_NAMES, isSocialProvider } from "@hermes/protocol";
import type { Ctx } from "../context";
import { invalid, notFound } from "../lib/errors";
import { writeAudit } from "./audit";
import { setConnection } from "./connections";

export const BROWSER_SESSION = "browser_session";
const SITE_LOGINS = "site_logins";
const MAX_COOKIES = 150;
const MAX_BYTES = 200_000;
const SITE = /^[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?\.[a-z]{2,}$/;

export function cleanSite(raw: unknown): string {
  const s = String(raw ?? "").trim().toLowerCase();
  let host = s;
  try { host = new URL(/^[a-z][a-z0-9+.-]*:\/\//.test(s) ? s : `https://${s}`).hostname; } catch { /* below */ }
  host = host.replace(/^www\./, "");
  if (!SITE.test(host)) throw invalid("site must be a website address like instacart.com");
  return host;
}

const sessionItems = async (ctx: Ctx, userId: string, site: string) =>
  (await ctx.vault.listSystem(userId, BROWSER_SESSION)).filter((i) => i.name === site);

/** Keep the cookies a sign-in left for `site`, and show the site under Saved site logins with how the user signed in. */
export async function saveBrowserSession(ctx: Ctx, userId: string, actor: string, input: { site: unknown; provider?: unknown; cookies: unknown }) {
  const site = cleanSite(input.site);
  if (!Array.isArray(input.cookies) || !input.cookies.length) throw invalid("cookies required");
  const cookies = input.cookies.slice(0, MAX_COOKIES).filter((c): c is Record<string, unknown> => !!c && typeof c === "object" && typeof (c as { name?: unknown }).name === "string");
  const body = JSON.stringify(cookies);
  if (!cookies.length || body.length > MAX_BYTES) throw invalid("cookies too large");
  const provider = isSocialProvider(input.provider) ? input.provider : null;
  for (const old of await sessionItems(ctx, userId, site)) await ctx.vault.delete(userId, old.id, ["system"]);
  const ref = await ctx.vault.put(userId, { service: BROWSER_SESSION, name: site, origin: `https://${site}`, kind: "system", values: { cookies: body } });
  // The visible row: one per site and method. A password login for the same site stays its own row.
  const label = provider ? SOCIAL_PROVIDER_NAMES[provider] : "your own sign-in";
  const name = `${site} · ${label}`.slice(0, 120);
  for (const i of (await ctx.vault.list(userId)).filter((x) => x.service === SITE_LOGINS && x.name === name)) await ctx.vault.delete(userId, i.id);
  const itemId = await ctx.vault.put(userId, { service: SITE_LOGINS, name, origin: `https://${site}`, values: { site, method: provider ?? "browser" } });
  await setConnection(ctx, userId, SITE_LOGINS, { state: "connected", account: name, vaultItemId: itemId });
  await writeAudit(ctx.db, { userId, actor, action: "browser_session.save", target: ref, meta: { site, provider, cookies: cookies.length } });
}

/** The kept cookies for `site` (instance only; audited). */
export async function loadBrowserSession(ctx: Ctx, userId: string, actor: string, siteRaw: string) {
  const site = cleanSite(siteRaw);
  const [item] = await sessionItems(ctx, userId, site);
  if (!item) throw notFound("No kept sign-in for this site");
  const v = await ctx.vault.get(userId, item.id, { kinds: ["system"], touch: true });
  await writeAudit(ctx.db, { userId, actor, action: "browser_session.read", target: item.id, meta: { site } });
  return { site, cookies: JSON.parse(v.values.cookies ?? "[]") as unknown[] };
}

export interface SiteLoginRow { id: string; site: string; method: "password" | "google" | "apple" | "facebook" | "microsoft" | "browser"; savedAt: string; hasSession: boolean }

/** Saved site logins as the Connections card shows them: the site and how the user signs in; never a secret. */
export async function listSiteLogins(ctx: Ctx, userId: string): Promise<SiteLoginRow[]> {
  const items = (await ctx.vault.list(userId)).filter((i) => i.service === SITE_LOGINS);
  const sessions = new Set((await ctx.vault.listSystem(userId, BROWSER_SESSION)).map((i) => i.name));
  const rows: SiteLoginRow[] = [];
  for (const i of items) {
    const v = (await ctx.vault.get(userId, i.id, { kinds: ["user"] })).values;
    const site = String(v.site ?? "");
    if (!site) continue;
    const m = String(v.method ?? "");
    const method = v.password ? "password" : isSocialProvider(m) ? m : "browser";
    rows.push({ id: i.id, site, method, savedAt: i.createdAt, hasSession: sessions.has(site) });
  }
  return rows;
}

/** A sign-in row was deleted by any path (the vault list too): its kept cookies go with it; a password row keeps none. */
export async function dropBrowserSessionOf(ctx: Ctx, userId: string, item: { service: string; values: Record<string, string> }) {
  const site = String(item.values.site ?? "");
  if (item.service !== SITE_LOGINS || !site || item.values.password) return;
  for (const s of await sessionItems(ctx, userId, site)) await ctx.vault.delete(userId, s.id, ["system"]);
}

/** Remove a saved site login; a sign-in row also drops its kept cookies. */
export async function removeSiteLogin(ctx: Ctx, userId: string, actor: string, id: string) {
  const item = await ctx.vault.get(userId, id, { kinds: ["user"] });
  if (item.service !== SITE_LOGINS) throw notFound("Saved login not found");
  await ctx.vault.delete(userId, id);
  const site = String(item.values.site ?? "");
  await dropBrowserSessionOf(ctx, userId, item);
  const rest = (await ctx.vault.list(userId)).filter((i) => i.service === SITE_LOGINS);
  await setConnection(ctx, userId, SITE_LOGINS, rest[0] ? { state: "connected", account: rest[0].name, vaultItemId: rest[0].id } : { state: "not_connected", account: null, vaultItemId: null });
  await writeAudit(ctx.db, { userId, actor, action: "site_login.remove", target: id, meta: { site } });
}
