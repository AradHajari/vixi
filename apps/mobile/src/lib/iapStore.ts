// Web build of the mobile app (and type source for iapStore.native.ts): no App Store / Play Billing there, so the
// in-memory fake stands in. The web build sells plans through Stripe (billing.tsx), not through this store.
import { createFakeStore, type IapStore } from "./iapCore";

export const closeStore = () => undefined;
export function createStore(): IapStore {
  return createFakeStore({ platform: "ios" });
}
