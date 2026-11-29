// Connected Shopify stores (docs/SHOPIFY.md "Engine"): connect by custom-app token or OAuth install, health check, default store,
// settings, disconnect, and the `ShopBinding` every engine call runs with. The token lives in the vault only.
import {
  normalizeShopDomain, SHOPIFY_API_VERSION, shopifyMissingScopes, type ShopifyApprovalMode, type ShopifyStore, type ShopifyStoreStatusLine,
} from "@hermes/protocol";
import { and, asc, desc, eq, ne, sql } from "drizzle-orm";
import type { Ctx } from "../../context";
import { shopifyAgentConnections, shopifyApprovals, shopifyCodingTasks, shopifyStores } from "../../db/schema";
import { invalid, notFound, upstream } from "../../lib/errors";
import { writeAudit } from "../audit";
import { listConnections } from "../connections";
import { errorCode, ShopifyError } from "./errors";
import { executeGraphql } from "./transport";
import type { ShopBinding } from "./types";

export type StoreRow = typeof shopifyStores.$inferSelect;

const CHECK_QUERY = "query HermesStoreCheck { shop { name currencyCode plan { displayName } } currentAppInstallation { accessScopes { handle } } }";

export function toStore(row: StoreRow): ShopifyStore {
  const missing = shopifyMissingScopes(row.scopes);
  return {
    id: row.id, shop: row.shop, name: row.name, state: row.state, isDefault: row.isDefault, installKind: row.installKind,
    scopes: row.scopes ?? null, missingScopes: missing, needsReconnect: row.state === "needs_attention" || missing.length > 0,
    plan: row.plan, currency: row.currency, approvalMode: row.approvalMode, confirmHighRisk: row.confirmHighRisk,
    lastCheckAt: row.lastCheckAt?.toISOString() ?? null, lastCheckOk: row.lastCheckOk, lastCheckError: row.lastCheckError,
    createdAt: row.createdAt.toISOString(),
  };
}

const live = (userId: string) => and(eq(shopifyStores.userId, userId), ne(shopifyStores.state, "disconnected"));

export async function listStoreRows(ctx: Ctx, userId: string): Promise<StoreRow[]> {
  return ctx.db.select().from(shopifyStores).where(live(userId)).orderBy(desc(shopifyStores.isDefault), asc(shopifyStores.createdAt));
}
export async function listStores(ctx: Ctx, userId: string): Promise<ShopifyStore[]> {
  return (await listStoreRows(ctx, userId)).map(toStore);
}

export async function getStoreRow(ctx: Ctx, userId: string, storeId: string): Promise<StoreRow> {
  if (!/^[0-9a-f-]{36}$/i.test(storeId)) throw notFound("Unknown store");
  const [row] = await ctx.db.select().from(shopifyStores).where(and(eq(shopifyStores.id, storeId), eq(shopifyStores.userId, userId)));
  if (!row || row.state === "disconnected") throw notFound("Unknown store");
  return row;
}

/** Tells the clients (store card, Connections list) that a store or the mirrored `shopify` connection changed. */
async function announce(ctx: Ctx, userId: string, row: StoreRow) {
  await ctx.events.event(userId, "shopify_store", toStore(row));
  const conn = (await listConnections(ctx, userId)).find((c) => c.id === "shopify");
  if (conn) await ctx.events.event(userId, "connection", conn);
}

// ---------------------------------------------------------------------------------------------------------------- binding
function makeBinding(ctx: Ctx, row: StoreRow): ShopBinding {
  let token: string | null = null;
  return {
    storeId: row.id, userId: row.userId, shop: row.shop, apiVersion: SHOPIFY_API_VERSION, scopes: row.scopes ?? null,
    approvalMode: row.approvalMode, confirmHighRisk: row.confirmHighRisk,
    async getToken() {
      if (token) return token;
      if (!row.vaultItemId) throw new ShopifyError("NOT_CONNECTED", "This store is not connected.");
      const item = await ctx.vault.get(row.userId, row.vaultItemId, { kinds: ["user"] }).catch(() => null);
      const t = item?.values.access_token ?? item?.values.token;
      if (!t) throw new ShopifyError("NOT_CONNECTED", "The stored Shopify credential is missing. Reconnect the store.");
      return (token = t);
    },
  };
}

/** Resolves the store a call runs against: explicit id or shop, else the default, else the only connected store. */
export async function bindingFor(ctx: Ctx, userId: string, sel: { storeId?: string; shop?: string } = {}): Promise<ShopBinding> {
  const rows = await listStoreRows(ctx, userId);
  let row: StoreRow | undefined;
  if (sel.storeId) row = rows.find((r) => r.id === sel.storeId);
  else if (sel.shop) { const shop = normalizeShopDomain(sel.shop); row = rows.find((r) => r.shop === shop); }
  else row = rows.find((r) => r.isDefault) ?? rows[0];
  if (!row) throw new ShopifyError("NOT_CONNECTED", rows.length || !(sel.storeId || sel.shop) ? "That store is not connected." : "No Shopify store is connected. Connect one under Connections.");
  return makeBinding(ctx, row);
}
export const bindingForRow = (ctx: Ctx, row: StoreRow) => makeBinding(ctx, row);

// ---------------------------------------------------------------------------------------------------------------- probing
interface Probe { name: string | null; currency: string | null; plan: string | null; scopes: string[] }

/** Calls the shop with `token` (before it is stored). Throws HttpError for the connect flows. */
export async function probeShop(ctx: Ctx, shop: string, token: string): Promise<Probe> {
  const b: ShopBinding = {
    storeId: "", userId: "", shop, apiVersion: SHOPIFY_API_VERSION, scopes: null, approvalMode: "all_mutations", confirmHighRisk: true,
    getToken: async () => token,
  };
  let r;
  try { r = await executeGraphql(ctx, b, CHECK_QUERY, {}, { retryReads: true }); }
  catch (e) {
    const code = errorCode(e);
    if (code === "UNAUTHORIZED") throw invalid("Shopify rejected that token. Check the Admin API access token and the store address.");
    if (code === "SHOP_UNAVAILABLE") throw invalid("That store address did not answer. Check the .myshopify.com name.");
    throw upstream("Could not reach Shopify to verify the store. Try again.");
  }
  const d = (r.data ?? {}) as { shop?: { name?: string; currencyCode?: string; plan?: { displayName?: string } }; currentAppInstallation?: { accessScopes?: Array<{ handle: string }> } };
  if (!d.shop) throw invalid("Shopify did not return the store. Check the token and the store address.");
  return {
    name: d.shop.name ?? null, currency: d.shop.currencyCode ?? null, plan: d.shop.plan?.displayName ?? null,
    scopes: [...new Set((d.currentAppInstallation?.accessScopes ?? []).map((s) => s.handle))].sort(),
  };
}

// ---------------------------------------------------------------------------------------------------------------- connect
/** Stores (or replaces) the credential for `shop` and records the store row. Shared by the token and OAuth paths. */
export async function saveStore(ctx: Ctx, userId: string, a: { shop: string; token: string; scopes: string[]; installKind: "oauth" | "custom_app_token"; probe: Probe; actor: string }): Promise<ShopifyStore> {
  const [prev] = await ctx.db.select().from(shopifyStores).where(and(eq(shopifyStores.userId, userId), eq(shopifyStores.shop, a.shop)));
  const ref = await ctx.vault.put(userId, {
    service: "shopify", name: a.probe.name ?? a.shop,
    // `shop` + `token` are the keys the old connected_api path read; access_token/scope are the Shopify names.
    values: { shop: a.shop, access_token: a.token, token: a.token, scope: a.scopes.join(",") },
  });
  const now = new Date(ctx.clock.now());
  const others = await ctx.db.select({ id: shopifyStores.id }).from(shopifyStores).where(and(live(userId), ne(shopifyStores.shop, a.shop)));
  const fields = {
    name: a.probe.name, state: "connected" as const, installKind: a.installKind, vaultItemId: ref, scopes: a.scopes,
    plan: a.probe.plan, currency: a.probe.currency, lastCheckAt: now, lastCheckOk: true, lastCheckError: null, updatedAt: now,
  };
  let row: StoreRow;
  if (prev) {
    if (prev.vaultItemId) await ctx.vault.delete(userId, prev.vaultItemId).catch(() => {});
    [row] = await ctx.db.update(shopifyStores).set({ ...fields, isDefault: prev.state === "disconnected" ? others.length === 0 : prev.isDefault }).where(eq(shopifyStores.id, prev.id)).returning() as [StoreRow];
  } else {
    [row] = await ctx.db.insert(shopifyStores).values({ userId, shop: a.shop, ...fields, isDefault: others.length === 0, createdAt: now }).returning() as [StoreRow];
  }
  await writeAudit(ctx.db, { userId, actor: a.actor, action: "shopify.connect", target: a.shop, meta: { storeId: row.id, installKind: a.installKind, scopes: a.scopes.length, reconnect: !!prev } });
  await announce(ctx, userId, row);
  return toStore(row);
}

/** `POST /v1/shopify/connect/token`: a custom-app Admin API token. */
export async function connectWithToken(ctx: Ctx, userId: string, input: { shop: string; token: string }, actor = "user"): Promise<ShopifyStore> {
  const shop = normalizeShopDomain(input.shop);
  if (!shop) throw invalid("Enter the store address, like yourstore.myshopify.com");
  const token = input.token.trim();
  if (token.length < 8 || /\s/.test(token)) throw invalid("That does not look like an Admin API access token (shpat_…).");
  const probe = await probeShop(ctx, shop, token);
  if (!probe.scopes.length) throw invalid("This token has no API access scopes. In the custom app, grant the Admin API scopes first, then install the app and copy the token.");
  return saveStore(ctx, userId, { shop, token, scopes: probe.scopes, installKind: "custom_app_token", probe, actor });
}

// ---------------------------------------------------------------------------------------------------------------- check
export async function markNeedsAttention(ctx: Ctx, storeId: string, error = "Shopify rejected the stored token (revoked or the app was uninstalled). Reconnect the store."): Promise<void> {
  const [row] = await ctx.db.update(shopifyStores)
    .set({ state: "needs_attention", lastCheckAt: new Date(ctx.clock.now()), lastCheckOk: false, lastCheckError: error, updatedAt: new Date(ctx.clock.now()) })
    .where(and(eq(shopifyStores.id, storeId), ne(shopifyStores.state, "disconnected"))).returning();
  if (row) await announce(ctx, row.userId, row);
}

/** `POST /v1/shopify/stores/:id/check`: fresh scopes, plan and health. A 401 flips the store to needs_attention. */
export async function checkStore(ctx: Ctx, userId: string, storeId: string): Promise<ShopifyStore> {
  const row = await getStoreRow(ctx, userId, storeId);
  const b = makeBinding(ctx, row);
  const now = new Date(ctx.clock.now());
  try {
    const r = await executeGraphql(ctx, b, CHECK_QUERY, {}, { retryReads: true });
    const d = (r.data ?? {}) as { shop?: { name?: string; currencyCode?: string; plan?: { displayName?: string } }; currentAppInstallation?: { accessScopes?: Array<{ handle: string }> } };
    if (!d.shop) throw new ShopifyError("SHOP_UNAVAILABLE", r.error_summary[0]?.message ?? "Shopify did not return the store.");
    const scopes = [...new Set((d.currentAppInstallation?.accessScopes ?? []).map((s) => s.handle))].sort();
    const [u] = await ctx.db.update(shopifyStores).set({
      name: d.shop.name ?? row.name, currency: d.shop.currencyCode ?? row.currency, plan: d.shop.plan?.displayName ?? row.plan,
      scopes: scopes.length ? scopes : row.scopes, state: "connected", lastCheckAt: now, lastCheckOk: true, lastCheckError: null, updatedAt: now,
    }).where(eq(shopifyStores.id, row.id)).returning();
    await announce(ctx, userId, u!);
    return toStore(u!);
  } catch (e) {
    const code = errorCode(e);
    if (code === "UNAUTHORIZED") { await markNeedsAttention(ctx, row.id); }
    else {
      await ctx.db.update(shopifyStores).set({ lastCheckAt: now, lastCheckOk: false, lastCheckError: e instanceof Error ? e.message.slice(0, 300) : "check failed", updatedAt: now }).where(eq(shopifyStores.id, row.id));
    }
    const [u] = await ctx.db.select().from(shopifyStores).where(eq(shopifyStores.id, row.id));
    await announce(ctx, userId, u!);
    return toStore(u!);
  }
}

// ---------------------------------------------------------------------------------------------------------------- patch / disconnect
export async function patchStore(ctx: Ctx, userId: string, storeId: string, patch: { approvalMode?: ShopifyApprovalMode; confirmHighRisk?: boolean; isDefault?: true }, actor = "user"): Promise<ShopifyStore> {
  const row = await getStoreRow(ctx, userId, storeId);
  const set: Partial<typeof shopifyStores.$inferInsert> = { updatedAt: new Date(ctx.clock.now()) };
  if (patch.approvalMode) set.approvalMode = patch.approvalMode;
  if (patch.confirmHighRisk !== undefined) set.confirmHighRisk = patch.confirmHighRisk;
  const updated = await ctx.db.transaction(async (tx) => {
    if (patch.isDefault) {
      await tx.update(shopifyStores).set({ isDefault: false }).where(and(eq(shopifyStores.userId, userId), ne(shopifyStores.id, row.id)));
      set.isDefault = true;
    }
    const [u] = await tx.update(shopifyStores).set(set).where(eq(shopifyStores.id, row.id)).returning();
    return u!;
  });
  if (patch.approvalMode || patch.confirmHighRisk !== undefined || patch.isDefault) {
    await writeAudit(ctx.db, { userId, actor, action: "shopify.store_update", target: row.shop, meta: { storeId: row.id, ...patch } });
  }
  await announce(ctx, userId, updated);
  return toStore(updated);
}

/** Disconnect: vault item deleted, agent tokens revoked, open coding tasks failed or cancelled, pending approvals cancelled. History stays. */
export async function disconnectStore(ctx: Ctx, userId: string, storeId: string, actor = "user"): Promise<void> {
  const row = await getStoreRow(ctx, userId, storeId);
  const now = new Date(ctx.clock.now());
  if (row.vaultItemId) await ctx.vault.delete(userId, row.vaultItemId).catch(() => {});
  await ctx.db.update(shopifyAgentConnections).set({ revokedAt: now }).where(and(eq(shopifyAgentConnections.storeId, row.id), sql`${shopifyAgentConnections.revokedAt} is null`));
  await ctx.db.update(shopifyCodingTasks).set({ status: "failed", error: "agent_revoked", finishedAt: now, updatedAt: now })
    .where(and(eq(shopifyCodingTasks.storeId, row.id), eq(shopifyCodingTasks.status, "claimed")));
  await ctx.db.update(shopifyCodingTasks).set({ status: "cancelled", error: "store_disconnected", finishedAt: now, updatedAt: now })
    .where(and(eq(shopifyCodingTasks.storeId, row.id), eq(shopifyCodingTasks.status, "queued")));
  // A mutation waiting on an approval notices the cancelled row and ends with APPROVAL_UNAVAILABLE.
  await ctx.db.update(shopifyApprovals).set({ status: "cancelled", decidedAt: now, decidedBy: "system:disconnect" })
    .where(and(eq(shopifyApprovals.storeId, row.id), eq(shopifyApprovals.status, "pending")));
  const [u] = await ctx.db.update(shopifyStores).set({ state: "disconnected", vaultItemId: null, isDefault: false, updatedAt: now }).where(eq(shopifyStores.id, row.id)).returning();
  if (row.isDefault) {
    const [next] = await listStoreRows(ctx, userId);
    if (next) await ctx.db.update(shopifyStores).set({ isDefault: true }).where(eq(shopifyStores.id, next.id));
  }
  await writeAudit(ctx.db, { userId, actor, action: "shopify.disconnect", target: row.shop, meta: { storeId: row.id } });
  await announce(ctx, userId, u!);
}

export async function disconnectAll(ctx: Ctx, userId: string, actor = "user"): Promise<number> {
  const rows = await listStoreRows(ctx, userId);
  for (const r of rows) await disconnectStore(ctx, userId, r.id, actor);
  return rows.length;
}

/** For the Hermes prompt section: one line per store. */
export async function storeStatusLines(ctx: Ctx, userId: string): Promise<ShopifyStoreStatusLine[]> {
  return (await listStoreRows(ctx, userId)).map((r) => ({ shop: r.shop, isDefault: r.isDefault, state: r.state, approvalMode: r.approvalMode }));
}
