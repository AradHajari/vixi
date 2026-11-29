// Shopify Store Ops state: one small external store (same pattern as workStore.ts). Kept live by the WS `shopify_*` frames
// that store.ts forwards here; pending approvals are also re-fetched when the app returns to the foreground.
import { useRef, useSyncExternalStore } from "react";
import { hermes } from "./hermes";
import {
  applyShopifyFrame, errorText, initialShopify, isShopifyFrame, mergeForStore, sortChanges, upsertById,
  type ShopifyState,
} from "./shopify";
import type { ShopifyStore } from "@hermes/protocol";

/** The typed client from packages/client (docs/SHOPIFY.md routes). */
export const shopify = hermes.shopify;

let state: ShopifyState = initialShopify;
const listeners = new Set<() => void>();
export const getShopify = () => state;
export function setShopify(p: Partial<ShopifyState> | ((s: ShopifyState) => Partial<ShopifyState>)) {
  state = { ...state, ...(typeof p === "function" ? p(state) : p) };
  listeners.forEach((l) => l());
}
const subscribe = (l: () => void) => { listeners.add(l); return () => listeners.delete(l); };
export function useShopify<T>(sel: (s: ShopifyState) => T): T {
  const ref = useRef<{ s: ShopifyState; v: T } | null>(null);
  const get = () => {
    if (!ref.current || ref.current.s !== state) ref.current = { s: state, v: sel(state) };
    return ref.current.v;
  };
  return useSyncExternalStore(subscribe, get, get);
}

/** Called from store.ts for every `events` frame; returns true when it was a Shopify frame. */
export function handleShopifyFrame(kind: string, body: unknown): boolean {
  if (!isShopifyFrame(kind)) return false;
  setShopify((s) => applyShopifyFrame(s, kind, body));
  return true;
}

export async function refreshStores() {
  try { setShopify({ stores: await shopify.stores(), error: null }); }
  catch (e) { setShopify((s) => ({ stores: s.stores ?? [], error: errorText(e, "Couldn't load your stores.") })); }
}
export async function refreshShopifyConfig() {
  try { setShopify({ config: await shopify.config() }); } catch { /* optional: the connect screen offers the token path */ }
}
export async function refreshShopifyApprovals() {
  try { const list = await shopify.approvals("pending"); setShopify((s) => ({ approvals: list.reduce((acc, a) => upsertById(acc, a), s.approvals.filter((a) => a.status !== "pending")) })); }
  catch { /* keep what we have */ }
}
export async function refreshAgents(storeId: string) {
  const fresh = await shopify.agents(storeId);
  setShopify((s) => ({ agents: mergeForStore(s.agents, storeId, fresh) }));
}
export async function refreshTasks(storeId: string) {
  const fresh = await shopify.codingTasks(storeId);
  setShopify((s) => ({ tasks: mergeForStore(s.tasks, storeId, fresh) }));
}
export async function refreshChanges(storeId?: string) {
  const r = await shopify.changes({ storeId, limit: 30 });
  setShopify((s) => ({ changes: sortChanges(r.changes.reduce((acc, c) => upsertById(acc, c), s.changes)) }));
  return r.next;
}
export function putStore(st: ShopifyStore) { setShopify((s) => ({ stores: upsertById(s.stores ?? [], st) })); }
export function dropStore(id: string) {
  setShopify((s) => ({
    stores: (s.stores ?? []).filter((x) => x.id !== id), approvals: s.approvals.filter((a) => a.storeId !== id),
    agents: s.agents.filter((a) => a.storeId !== id), tasks: s.tasks.filter((t) => t.storeId !== id), changes: s.changes.filter((c) => c.storeId !== id),
  }));
}
export function resetShopify() { state = initialShopify; listeners.forEach((l) => l()); }

/** Everything the signed-in app needs right away: stores (health) and the approvals waiting for the user. */
export async function startShopify() {
  await Promise.all([refreshStores(), refreshShopifyApprovals()]);
}
