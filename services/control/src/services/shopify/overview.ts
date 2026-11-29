// shopify_store_overview: one parallel fan-out of small independent queries; a failed section never fails the call.
import type { Ctx } from "../../context";
import { executeGraphql } from "./transport";
import type { NormalizedResult, ShopBinding } from "./types";

const COUNT = "count precision";

/** Exported so tests can validate every query against the local SDL. `$since` = ISO date 7 days back. */
export const OVERVIEW_QUERIES: Record<string, { query: string; vars?: (sinceIso: string) => Record<string, unknown> }> = {
  shop: { query: `query OverviewShop { shop { name myshopifyDomain currencyCode ianaTimezone plan { displayName shopifyPlus } primaryDomain { url } } }` },
  counts: { query: `query OverviewCounts { products: productsCount { ${COUNT} } collections: collectionsCount { ${COUNT} } customers: customersCount { ${COUNT} } orders: ordersCount { ${COUNT} } }` },
  orders_7d: {
    query: `query OverviewOrders7d($q: String!) { count: ordersCount(query: $q) { ${COUNT} } orders(first: 250, query: $q, sortKey: CREATED_AT, reverse: true) { pageInfo { hasNextPage } nodes { totalPriceSet { shopMoney { amount currencyCode } } } } }`,
    vars: (since) => ({ q: `created_at:>=${since}` }),
  },
  unfulfilled: { query: `query OverviewUnfulfilled { unfulfilled: ordersCount(query: "fulfillment_status:unfulfilled status:open") { ${COUNT} } }` },
  low_stock: {
    query: `query OverviewLowStock { productVariants(first: 10, query: "inventory_quantity:<=5") { nodes { id displayName sku inventoryQuantity product { id title } } } }`,
  },
  live_theme: { query: `query OverviewTheme { themes(first: 1, roles: [MAIN]) { nodes { id name role updatedAt } } }` },
  locations: { query: `query OverviewLocations { locations(first: 20) { nodes { id name isActive fulfillsOnlineOrders } } }` },
};

export interface OverviewSection { ok: boolean; data?: unknown; error?: string; missing_scope?: string; hint?: string; partial?: boolean }

/** `read_orders` etc. from an "Access denied ... Required access: `read_orders`" error. */
function missingScope(r: NormalizedResult): string | null {
  for (const e of r.errors) {
    const denied = e.extensions?.code === "ACCESS_DENIED" || /access denied|required access/i.test(e.message);
    if (!denied) continue;
    const ra = e.extensions?.requiredAccess;
    const m = (typeof ra === "string" ? ra : e.message).match(/\b((?:read|write|unauthenticated_read)_[a-z_]+)\b/);
    return m ? m[1]! : "unknown";
  }
  return null;
}

async function section(ctx: Ctx, b: ShopBinding, q: string, vars: Record<string, unknown>, shape: (data: any) => unknown): Promise<OverviewSection> {
  try {
    const r = await executeGraphql(ctx, b, q, vars, { retryReads: true });
    const scope = missingScope(r);
    const hasData = r.data != null && typeof r.data === "object" && Object.values(r.data as object).some((v) => v != null);
    if (r.errors.length && !hasData) {
      return {
        ok: false, error: r.errors.map((e) => e.message).join("; ").slice(0, 300),
        ...(scope ? { missing_scope: scope, hint: scope === "unknown" ? "Reconnect the store and grant the missing access." : `Reconnect the store and grant the ${scope} scope to see this.` } : {}),
      };
    }
    const out: OverviewSection = { ok: true, data: shape(r.data) };
    if (r.errors.length) {
      out.partial = true; out.error = r.errors.map((e) => e.message).join("; ").slice(0, 300);
      if (scope) { out.missing_scope = scope; out.hint = scope === "unknown" ? "Reconnect the store and grant the missing access." : `Reconnect the store and grant the ${scope} scope to see all of this.`; }
    }
    return out;
  } catch (e) {
    const code = (e as { code?: string }).code;
    return { ok: false, error: `${code ? `${code}: ` : ""}${(e as Error).message}`.slice(0, 300) };
  }
}

const count = (c: any) => (c && typeof c.count === "number" ? { count: c.count, ...(c.precision && c.precision !== "EXACT" ? { atLeast: true } : {}) } : null);

export async function storeOverview(ctx: Ctx, b: ShopBinding): Promise<Record<string, unknown>> {
  const now = ctx.clock.now();
  const since = new Date(now - 7 * 86_400_000).toISOString();
  const shapes: Record<string, (d: any) => unknown> = {
    shop: (d) => d.shop,
    counts: (d) => ({ products: count(d.products), collections: count(d.collections), customers: count(d.customers), orders: count(d.orders) }),
    orders_7d: (d) => {
      const nodes: any[] = d.orders?.nodes ?? [];
      let gross = 0; let currency: string | null = null;
      for (const n of nodes) { const m = n?.totalPriceSet?.shopMoney; const a = Number(m?.amount); if (Number.isFinite(a)) gross += a; if (m?.currencyCode) currency = m.currencyCode; }
      const total = count(d.count);
      const sampled = !!d.orders?.pageInfo?.hasNextPage;
      return { since, orders: total?.count ?? nodes.length, grossSales: Math.round(gross * 100) / 100, currency, ...(sampled ? { grossSalesSampled: true, note: "Gross sales cover the 250 most recent orders of the week." } : {}) };
    },
    unfulfilled: (d) => count(d.unfulfilled),
    low_stock: (d) => ({ threshold: 5, variants: d.productVariants?.nodes ?? [] }),
    live_theme: (d) => d.themes?.nodes?.[0] ?? null,
    locations: (d) => d.locations?.nodes ?? [],
  };
  const names = Object.keys(OVERVIEW_QUERIES);
  const results = await Promise.all(names.map((n) => section(ctx, b, OVERVIEW_QUERIES[n]!.query, OVERVIEW_QUERIES[n]!.vars?.(since) ?? {}, shapes[n]!)));
  const sections: Record<string, OverviewSection> = {};
  names.forEach((n, i) => { sections[n] = results[i]!; });
  return { shop: b.shop, generatedAt: new Date(now).toISOString(), sections };
}
