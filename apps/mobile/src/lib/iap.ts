// In-app subscriptions, app glue: one purchase flow for the whole app (iapCore.ts), wired to our server's verify routes,
// the signed-in user's account ids, and the billing summary in the store. On the web build the store is a fake and
// nothing calls it (the web build keeps Stripe).
//
// Server API (packages/protocol billing.ts, services/control services/iap, docs/runbooks/in-app-purchases.md):
//   POST /v1/billing/purchase-intent { provider, plan }          -> { appAccountToken, obfuscatedAccountId, existing }
//   POST /v1/billing/apple/verify  { signedTransaction }        -> Billing
//   POST /v1/billing/google/verify { productId, purchaseToken } -> Billing
//   409 already_subscribed, error.details.source: BillingSource  when another store already provides the plan
//   Billing.sources: BillingSource[] (one per store that grants a plan now)
import { HermesApiError } from "@hermes/client";
import type { Billing, BillingSource, PurchaseIntentResult } from "@hermes/protocol";
import { useEffect, useState, useSyncExternalStore } from "react";
import { AppState, Platform } from "react-native";
import { hermes } from "./hermes";
import {
  createPurchaseFlow, IAP_PRODUCT_IDS, planForProduct, storeSource, type FlowState, type IapStore, type Provider,
  type StoreProduct, type StorePurchase, type VerifyResult,
} from "./iapCore";
import { createStore } from "./iapStore";
import { sanitizeServerCopy } from "./policy";
import { getState, refreshBilling, setState } from "./store";

export * from "./iapCore";

/** App Store / Google Play billing is used on iOS and Android; the web build sells through Stripe. */
export const usesStoreBilling = (os: string): boolean => os === "ios" || os === "android";

/** The sources that grant a plan now, the one that sets the plan first (the top-level Billing fields describe it). */
export function billingSources(b: Billing | null | undefined): BillingSource[] {
  const list = (b?.sources ?? []).filter((x) => x.status !== "expired" && x.status !== "refunded");
  return [...list].sort((x, y) => Number(y.plan === b?.plan) - Number(x.plan === b?.plan));
}

function conflictOf(e: HermesApiError): { plan: Billing["plan"] | null; source: Provider | null } {
  const err = (e.body?.error ?? {}) as { details?: { source?: Partial<BillingSource> } };
  const src = err.details?.source;
  const p = src?.provider;
  return { plan: src?.plan ?? null, source: p === "apple" || p === "google" || p === "stripe" ? p : null };
}

async function prepare(productId: string) {
  const plan = planForProduct(productId)?.plan;
  const provider = storeSource(Platform.OS === "ios" ? "ios" : "android");
  try {
    const r = await hermes.purchaseIntent(provider, plan as "plus" | "pro") as PurchaseIntentResult;
    return { ok: true as const, opts: Platform.OS === "ios" ? { appAccountToken: r.appAccountToken } : { obfuscatedAccountId: r.obfuscatedAccountId } };
  } catch (e) {
    if (e instanceof HermesApiError && e.status === 409) return { ok: false as const, ...conflictOf(e) };
    // The server didn't agree to this purchase (down, offline, error): never open the store sheet without it.
    throw Object.assign(new Error("Couldn't reach Vixi AI to start your purchase. Check your connection and try again. You haven't been charged."), { code: "other" });
  }
}

const asBilling = (r: unknown): Billing | null => {
  const b = r && typeof r === "object" && "billing" in r ? (r as { billing: unknown }).billing : r;
  return b && typeof b === "object" && typeof (b as Billing).plan === "string" ? (b as Billing) : null;
};

async function verify(p: StorePurchase): Promise<VerifyResult<Billing | null>> {
  try {
    const r: unknown = p.platform === "ios"
      ? await hermes.verifyApplePurchase(p.token)
      : await hermes.verifyGooglePurchase(p.productId, p.token);
    return { kind: "ok", billing: asBilling(r) };
  } catch (e) {
    if (e instanceof HermesApiError) {
      if (e.status === 409) return { kind: "conflict", ...conflictOf(e), message: e.message };
      if (e.status >= 500 || e.status === 401 || e.status === 408 || e.status === 429) return { kind: "retry", message: e.message };
      return { kind: "rejected", message: sanitizeServerCopy(e.message, Platform.OS, e.code) };
    }
    return { kind: "retry", message: e instanceof Error ? e.message : String(e) }; // offline / timeout
  }
}

let storeInst: IapStore | null = null;
const store = () => (storeInst ??= createStore());

export const purchaseFlow = createPurchaseFlow<Billing | null>({
  get store() { return store(); },
  verify,
  prepare,
  async onBilling(b) {
    if (b) setState({ billing: b });
    await refreshBilling();
    hermes.refreshInstanceSettings().catch(() => undefined);
  },
});

let watching = false;
/**
 * Starts the store listener once (root layout, after sign-in) and retries unfinished transactions now and every time
 * the app returns to the foreground. No-op on the web build.
 */
export function startIap(): () => void {
  if (!usesStoreBilling(Platform.OS) || watching) return () => undefined;
  watching = true;
  void purchaseFlow.start().catch(() => undefined);
  const sub = AppState.addEventListener("change", (s) => { if (s === "active" && getState().signedIn) void purchaseFlow.processUnfinished(); });
  return () => { sub.remove(); purchaseFlow.stop(); watching = false; };
}

/** The flow's state for React. */
export function usePurchaseState(): FlowState<Billing | null> {
  return useSyncExternalStore(purchaseFlow.subscribe, () => purchaseFlow.state, () => purchaseFlow.state);
}

/** Store products with localized prices; null while loading, [] when the store returned nothing. */
export function useStoreProducts(enabled: boolean): { products: StoreProduct[] | null; error: string | null; reload: () => void } {
  const [products, setProducts] = useState<StoreProduct[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [n, setN] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    setError(null);
    store().getProducts(IAP_PRODUCT_IDS)
      .then((p) => { if (live) setProducts(p); })
      .catch((e) => { if (live) { setProducts([]); setError(e instanceof Error ? e.message : "Couldn't reach the store."); } });
    return () => { live = false; };
  }, [enabled, n]);
  return { products, error, reload: () => setN((x) => x + 1) };
}
