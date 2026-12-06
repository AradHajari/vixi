// Shopify connect dialog (components/app/shopify-connect.tsx): the pure parts, unit tested in shopify-connect.test.ts.
import { looksLikeAdminToken, normalizeShopDomain } from "@hermes/protocol";

export { looksLikeAdminToken };

export type ShopInput = { kind: "empty" } | { kind: "invalid" } | { kind: "ok"; shop: string };

/** What the user typed in "Store address": `acme`, `ACME.myshopify.com`, `https://acme.myshopify.com/admin` → ok. */
export function shopInput(raw: string): ShopInput {
  if (!raw.trim()) return { kind: "empty" };
  const shop = normalizeShopDomain(raw);
  return shop ? { kind: "ok", shop } : { kind: "invalid" };
}

/** The store's own app-development page in Shopify admin, so the user never has to find it through the menus. */
export function adminAppsUrl(shop: string): string {
  const handle = shop.replace(/\.myshopify\.com$/i, "");
  return `https://admin.shopify.com/store/${encodeURIComponent(handle)}/settings/apps/development`;
}

/** `use_token`: this deployment has no Shopify app (501 `not_configured`), so switch to the Admin API token path. */
export function connectErrorAction(e: unknown): "use_token" | "show" {
  const o = (e ?? {}) as { status?: unknown; code?: unknown };
  return o.status === 501 || o.code === "not_configured" ? "use_token" : "show";
}
