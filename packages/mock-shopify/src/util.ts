// Small shared helpers for the Shopify Admin mock.
export type Rec = Record<string, any>;

export const MOCK_SHOP = "demo-store.myshopify.com";
export const MOCK_TOKEN = "shpat_mock_0000000000000000000000000000";
export const API_VERSION = "2026-04";

/** Scopes granted to the default mock token: the Hermes "core" tier plus a few reads. */
export const DEFAULT_SCOPES = [
  "read_legal_policies", "read_purchase_options", "write_content", "write_customers", "write_discounts", "write_draft_orders",
  "write_files", "write_fulfillments", "write_gift_cards", "write_inventory", "write_locales", "write_locations", "write_markets",
  "write_marketing_events", "write_metaobject_definitions", "write_metaobjects", "write_online_store_navigation",
  "write_online_store_pages", "write_order_edits", "write_orders", "write_price_rules", "write_products", "write_publications",
  "write_purchase_options", "write_reports", "write_returns", "write_script_tags", "write_shipping", "write_themes", "write_translations",
];

/** write_x grants read_x (Shopify's own rule). */
export function scopeGranted(granted: Iterable<string>, needed: string): boolean {
  const g = granted instanceof Set ? granted : new Set(granted);
  if (g.has(needed)) return true;
  return needed.startsWith("read_") && g.has(`write_${needed.slice(5)}`);
}

export function gid(type: string, n: number | string): string {
  return `gid://shopify/${type}/${n}`;
}
export function parseGid(id: string): { type: string; num: string; raw: string } | null {
  const m = /^gid:\/\/shopify\/([A-Za-z0-9]+)\/([^?]+)(\?.*)?$/.exec(String(id));
  return m ? { type: m[1]!, num: m[2]!, raw: String(id) } : null;
}

/** Deterministic PRNG (mulberry32). */
export function prng(seed: number) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    int: (min: number, max: number) => Math.floor(next() * (max - min + 1)) + min,
    pick: <T>(arr: readonly T[]): T => arr[Math.floor(next() * arr.length)]!,
    chance: (p: number) => next() < p,
  };
}

export const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
export const amount = (n: number | string) => (typeof n === "string" ? n : round2(n).toFixed(2));
export const num = (v: unknown): number => (v == null || v === "" ? 0 : Number(v));

export function money(n: number | string, currencyCode = "USD") {
  return { __typename: "MoneyV2", amount: amount(n), currencyCode };
}
export function moneyBag(n: number | string, currencyCode = "USD") {
  return { __typename: "MoneyBag", shopMoney: money(n, currencyCode), presentmentMoney: money(n, currencyCode) };
}

export function slugify(s: string): string {
  return s.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "untitled";
}
export const stripHtml = (s: string) => String(s ?? "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
export const iso = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");
export const DAY = 86_400_000;

export function userError(field: Array<string | number> | null, message: string, code?: string) {
  return { field: field ? field.map(String) : null, message, ...(code ? { code } : {}) };
}

export function b64(s: string): string {
  return Buffer.from(s, "utf8").toString("base64");
}
export function unb64(s: string): string {
  try { return Buffer.from(s, "base64").toString("utf8"); } catch { return ""; }
}
