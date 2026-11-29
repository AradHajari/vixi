// The real store on iOS / Android: expo-iap (StoreKit 2 on iOS, Google Play Billing on Android), wrapped in the small
// IapStore surface from iapCore.ts. Mock e2e builds (HERMES_E2E=1) use the in-memory fake instead.
import {
  endConnection, ErrorCode, fetchProducts, finishTransaction, getAvailablePurchases, getPendingTransactionsIOS, initConnection,
  purchaseErrorListener, purchaseUpdatedListener, requestPurchase, restorePurchases,
  type Purchase, type ProductSubscription,
} from "expo-iap";
import { Platform } from "react-native";
import { IS_E2E } from "./config";
import { createFakeStore, type IapStore, type StoreErrorCode, type StoreProduct, type StorePurchase } from "./iapCore";

const platform = Platform.OS === "ios" ? "ios" : "android";

function toPurchase(p: Purchase): StorePurchase | null {
  // iOS: purchaseToken is the StoreKit 2 JWS (Transaction.jwsRepresentation); Android: the Play purchase token.
  const token = p.purchaseToken ?? null;
  if (!token) return null;
  const transactionId = ("transactionId" in p && p.transactionId) ? String(p.transactionId) : p.id;
  return { platform, productId: p.productId, token, transactionId, state: p.purchaseState === "pending" ? "pending" : "purchased", raw: p };
}
const own = (p: StorePurchase | null): p is StorePurchase => !!p && p.productId.startsWith("tavix_");

function toCode(e: { code?: ErrorCode | null }): StoreErrorCode {
  switch (e.code) {
    case ErrorCode.UserCancelled: return "cancelled";
    case ErrorCode.DeferredPayment: case ErrorCode.Pending: return "deferred";
    case ErrorCode.AlreadyOwned: return "already_owned";
    case ErrorCode.IapNotAvailable: case ErrorCode.BillingUnavailable: case ErrorCode.FeatureNotSupported: return "unavailable";
    default: return "other";
  }
}

function realStore(): IapStore {
  let ready: Promise<void> | null = null;
  return {
    platform, fake: false,
    init() {
      return (ready ??= initConnection().then(() => undefined).catch((e) => { ready = null; throw e; }));
    },
    async getProducts(ids) {
      await this.init();
      const list = ((await fetchProducts({ skus: [...ids], type: "subs" })) ?? []) as ProductSubscription[];
      return list.map((p): StoreProduct => {
        // Android: one base plan per product id; take the base plan offer (no offer id), else the first offer.
        const offers = p.platform === "android" ? p.subscriptionOffers ?? [] : [];
        const base = offers.find((o) => !o.offerTagsAndroid?.length && o.offerTokenAndroid) ?? offers.find((o) => o.offerTokenAndroid);
        return { id: p.id, displayPrice: p.displayPrice, title: p.title, offerToken: base?.offerTokenAndroid ?? null };
      });
    },
    async purchase(product, opts) {
      await this.init();
      await requestPurchase({
        type: "subs",
        request: {
          apple: { sku: product.id, appAccountToken: opts.appAccountToken ?? null },
          google: {
            skus: [product.id],
            obfuscatedAccountId: opts.obfuscatedAccountId ?? null,
            subscriptionOffers: product.offerToken ? [{ sku: product.id, offerToken: product.offerToken }] : null,
          },
        },
      });
    },
    async restore() {
      await this.init();
      await restorePurchases();
      const list = await getAvailablePurchases({ onlyIncludeActiveItemsIOS: true });
      return list.map(toPurchase).filter(own);
    },
    async unfinished() {
      await this.init();
      if (platform === "ios") return (await getPendingTransactionsIOS()).map(toPurchase).filter(own);
      const list = await getAvailablePurchases();
      return list.filter((p) => !("isAcknowledgedAndroid" in p && p.isAcknowledgedAndroid)).map(toPurchase).filter(own);
    },
    async finish(p) {
      // Subscriptions are never consumed: iOS finishes the transaction, Android acknowledges the purchase.
      await finishTransaction({ purchase: p.raw as Purchase, isConsumable: false });
    },
    onPurchase(cb) {
      const sub = purchaseUpdatedListener((p) => { const x = toPurchase(p); if (own(x)) cb(x); });
      return () => sub.remove();
    },
    onError(cb) {
      const sub = purchaseErrorListener((e) => cb({ code: toCode(e), message: e.message, productId: e.productId ?? null }));
      return () => sub.remove();
    },
  };
}

export const closeStore = () => { void endConnection().catch(() => undefined); };
export function createStore(): IapStore {
  return IS_E2E ? createFakeStore({ platform }) : realStore();
}
