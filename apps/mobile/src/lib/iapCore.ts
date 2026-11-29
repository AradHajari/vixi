// In-app subscriptions (App Store / Google Play), pure part: product ids, the store interface, an in-memory fake store and
// the purchase-flow state machine. No React Native imports, so vitest runs it as is. The real store adapter is
// iapStore.native.ts (expo-iap: StoreKit 2 on iOS, Play Billing on Android); the app glue is iap.ts.
//
// Rules (docs/runbooks/in-app-purchases.md, written with the server side):
// - our server is the only judge: a transaction is finished/acknowledged locally ONLY after the server verified it
//   (POST /v1/billing/apple/verify {signedTransaction} or /v1/billing/google/verify {productId, purchaseToken});
// - anything not verified stays unfinished, so the store replays it and `processUnfinished()` retries it on launch and
//   when the app comes back to the foreground;
// - user cancel is silent; pending / Ask to Buy (deferred) purchases wait without an error.
import type { BillingInterval, PaidPlanId, PlanId, SubscriptionProvider } from "@hermes/protocol";
import { tr, trf } from "@/i18n";

export const IAP_PRODUCT_IDS = ["tavix_plus_monthly", "tavix_plus_yearly", "tavix_pro_monthly", "tavix_pro_yearly"] as const;
export type IapProductId = (typeof IAP_PRODUCT_IDS)[number];

export const productIdFor = (plan: PaidPlanId, interval: BillingInterval): IapProductId =>
  `tavix_${plan}_${interval === "year" ? "yearly" : "monthly"}` as IapProductId;
export function planForProduct(id: string): { plan: PaidPlanId; interval: BillingInterval } | null {
  const m = /^tavix_(plus|pro)_(monthly|yearly)$/.exec(id);
  return m ? { plan: m[1] as PaidPlanId, interval: m[2] === "yearly" ? "year" : "month" } : null;
}

export type StorePlatform = "ios" | "android";
/** Where a plan is billed (protocol `SubscriptionProvider`): website = Stripe, iPhone = App Store, Android = Google Play. */
export type Provider = SubscriptionProvider;
export const storeSource = (p: StorePlatform): Provider => (p === "ios" ? "apple" : "google");

export interface StoreProduct {
  id: string;
  /** The store's localized price string ("$4.99", "4,99 €"). The only price the app shows for a store product. */
  displayPrice: string;
  title: string;
  /** Android: the base plan offer token requestPurchase needs. */
  offerToken?: string | null;
}
export interface StorePurchase {
  platform: StorePlatform;
  productId: string;
  /** iOS: the StoreKit 2 JWS (Transaction.jwsRepresentation). Android: the Play purchaseToken. */
  token: string;
  transactionId: string;
  state: "purchased" | "pending";
  /** The library's own purchase object, handed back to finish(). */
  raw?: unknown;
}
export type StoreErrorCode = "cancelled" | "deferred" | "already_owned" | "unavailable" | "other";
export interface StoreError { code: StoreErrorCode; message: string; productId?: string | null }
export interface PurchaseOptions {
  /** iOS: the user's id (UUID), so Apple's notifications name our user. */
  appAccountToken?: string;
  /** Android: sha256 hex of the user's id (obfuscatedAccountId). */
  obfuscatedAccountId?: string;
}

/** The small surface the app uses; implemented by expo-iap (iapStore.native.ts) and by `createFakeStore`. */
export interface IapStore {
  readonly platform: StorePlatform;
  readonly fake: boolean;
  init(): Promise<void>;
  getProducts(ids: readonly string[]): Promise<StoreProduct[]>;
  /** Starts the store sheet. The outcome arrives through onPurchase / onError (event based, like StoreKit / Play). */
  purchase(product: StoreProduct, opts: PurchaseOptions): Promise<void>;
  /** Syncs with the store and returns the purchases it knows (active subscriptions). */
  restore(): Promise<StorePurchase[]>;
  /** Unfinished transactions (iOS) / unacknowledged purchases (Android). */
  unfinished(): Promise<StorePurchase[]>;
  finish(p: StorePurchase): Promise<void>;
  onPurchase(cb: (p: StorePurchase) => void): () => void;
  onError(cb: (e: StoreError) => void): () => void;
}

// ---------- fake store (web build, vitest, mock e2e) ----------

export interface FakeStoreOptions {
  platform?: StorePlatform;
  /** Localized prices the fake reports; defaults to "$x.99"-style placeholders (tests only, never shown in a store build). */
  prices?: Partial<Record<string, string>>;
  /** What the next purchase does: complete (default), cancel, defer (Ask to Buy / pending), fail. */
  next?: "complete" | "cancel" | "defer" | "fail";
}
export interface FakeStore extends IapStore {
  /** Purchases not finished yet. */
  readonly open: StorePurchase[];
  /** Purchases finished. */
  readonly finished: StorePurchase[];
  setNext(n: FakeStoreOptions["next"]): void;
  /** Completes a deferred purchase (parent approved / pending payment cleared). */
  approveDeferred(): void;
}
export function createFakeStore(o: FakeStoreOptions = {}): FakeStore {
  const platform = o.platform ?? "ios";
  const prices: Record<string, string> = { tavix_plus_monthly: "$9.99", tavix_plus_yearly: "$99.99", tavix_pro_monthly: "$29.99", tavix_pro_yearly: "$299.99", ...o.prices } as Record<string, string>;
  let next = o.next ?? "complete";
  let n = 0;
  let deferred: StorePurchase | null = null;
  const open: StorePurchase[] = [];
  const finished: StorePurchase[] = [];
  const buys = new Set<(p: StorePurchase) => void>();
  const errs = new Set<(e: StoreError) => void>();
  const make = (productId: string, opts: PurchaseOptions, state: StorePurchase["state"]): StorePurchase => {
    n += 1;
    const transactionId = `fake-${n}`;
    // The fake token says which account it was bought for, so a mock server can check it like Apple / Google would.
    const token = platform === "ios"
      ? `fake-jws.${productId}.${transactionId}.${opts.appAccountToken ?? ""}`
      : `fake-play.${productId}.${transactionId}.${opts.obfuscatedAccountId ?? ""}`;
    return { platform, productId, token, transactionId, state };
  };
  const emit = (p: StorePurchase) => { for (const cb of [...buys]) cb(p); };
  const fail = (e: StoreError) => { for (const cb of [...errs]) cb(e); };
  return {
    platform, fake: true, open, finished,
    setNext: (x) => { next = x ?? "complete"; },
    async init() {},
    async getProducts(ids) { return ids.filter((id) => prices[id]).map((id) => ({ id, displayPrice: prices[id]!, title: id, offerToken: platform === "android" ? `offer-${id}` : null })); },
    async purchase(product, opts) {
      const mode = next;
      queueMicrotask(() => {
        if (mode === "cancel") return fail({ code: "cancelled", message: "Cancelled", productId: product.id });
        if (mode === "fail") return fail({ code: "other", message: "The store couldn't finish this purchase.", productId: product.id });
        if (mode === "defer") {
          deferred = make(product.id, opts, "pending");
          if (platform === "android") { open.push(deferred); emit(deferred); } // Play reports PENDING purchases
          else fail({ code: "deferred", message: "Waiting for approval", productId: product.id }); // StoreKit: .pending result
          return;
        }
        const p = make(product.id, opts, "purchased");
        open.push(p);
        emit(p);
      });
    },
    approveDeferred() {
      if (!deferred) return;
      const p = { ...deferred, state: "purchased" as const };
      const i = open.findIndex((x) => x.transactionId === p.transactionId);
      if (i >= 0) open.splice(i, 1, p); else open.push(p);
      deferred = null;
      emit(p);
    },
    async restore() { return [...finished, ...open.filter((p) => p.state === "purchased")]; },
    async unfinished() { return [...open]; },
    async finish(p) {
      const i = open.findIndex((x) => x.transactionId === p.transactionId);
      if (i >= 0) finished.push(...open.splice(i, 1));
    },
    onPurchase(cb) { buys.add(cb); return () => { buys.delete(cb); }; },
    onError(cb) { errs.add(cb); return () => { errs.delete(cb); }; },
  };
}

// ---------- purchase flow ----------

/** What the server answered for one purchase. */
export type VerifyResult<B> =
  | { kind: "ok"; billing: B }
  /** 409 already_subscribed: the user already has a plan from another source. */
  | { kind: "conflict"; plan?: PlanId | null; source?: Provider | null; message?: string }
  /** Network down / 5xx / timeout: keep the transaction unfinished and retry later. */
  | { kind: "retry"; message?: string }
  /** The server rejected this transaction (invalid, other account). It stays unfinished; the store replays it. */
  | { kind: "rejected"; message: string };

export type FlowState<B> =
  | { kind: "idle" }
  | { kind: "purchasing"; productId: string }
  | { kind: "verifying"; productId: string }
  | { kind: "pending"; productId: string | null }
  | { kind: "done"; productId: string; billing: B }
  | { kind: "restored"; count: number }
  | { kind: "conflict"; text: string }
  | { kind: "error"; text: string };

export interface FlowDeps<B> {
  store: IapStore;
  verify(p: StorePurchase): Promise<VerifyResult<B>>;
  /** Called with the fresh billing summary after a verified purchase (and after restore / retries). */
  onBilling(b: B | null): void | Promise<void>;
  /**
   * Asked before the store sheet opens (server `POST /v1/billing/purchase-intent`): the account ids to pass to the store,
   * or a conflict when another source already provides a plan (one plan per user, everywhere).
   */
  prepare(productId: string): Promise<{ ok: true; opts: PurchaseOptions } | { ok: false; plan?: PlanId | null; source?: Provider | null }>;
}

export const SOURCE_LABEL: Record<Provider, string> = { apple: "the App Store", google: "Google Play", stripe: "your Vixi AI account on the web" };
export function conflictText(plan: string | null | undefined, source: Provider | null | undefined): string {
  const name = plan ? `Vixi AI ${plan.charAt(0).toUpperCase()}${plan.slice(1)}` : tr("a Vixi AI plan");
  return trf("You already have {plan} through {source}. Manage it there.", { plan: name, source: tr(source ? SOURCE_LABEL[source] : "another store") });
}
export const RETRY_TEXT = "Your purchase went through, but Vixi AI couldn't confirm it yet. It will finish automatically when you're back online.";
export const PENDING_TEXT = "Your purchase is waiting for approval. Your plan starts as soon as it's approved.";

/**
 * The purchase state machine. One instance per app. `buy()` starts the store sheet; purchases arrive through the store's
 * listener (also replays and purchases approved later), are verified once each (in-flight dedupe), finished only on "ok".
 */
export function createPurchaseFlow<B>(deps: FlowDeps<B>) {
  let state: FlowState<B> = { kind: "idle" };
  const subs = new Set<(s: FlowState<B>) => void>();
  const inflight = new Map<string, Promise<VerifyResult<B> | null>>();
  let started = false;
  let stopFns: Array<() => void> = [];
  let foreground: string | null = null; // productId the user is buying right now (drives visible state)

  const set = (s: FlowState<B>) => { state = s; for (const cb of [...subs]) cb(s); };

  /** Verifies one purchase with the server; finishes it locally only when the server said OK. */
  async function handle(p: StorePurchase, visible: boolean): Promise<VerifyResult<B> | null> {
    if (p.state === "pending") {
      if (visible) set({ kind: "pending", productId: p.productId });
      return null;
    }
    const key = `${p.platform}:${p.transactionId}`;
    const running = inflight.get(key);
    if (running) return running;
    const job = (async () => {
      if (visible) set({ kind: "verifying", productId: p.productId });
      let r: VerifyResult<B>;
      try { r = await deps.verify(p); } catch (e) { r = { kind: "retry", message: e instanceof Error ? e.message : String(e) }; }
      if (r.kind === "ok") {
        try { await deps.store.finish(p); } catch { /* finished on the next replay; the server already has it (idempotent) */ }
        await deps.onBilling(r.billing);
        if (visible) set({ kind: "done", productId: p.productId, billing: r.billing });
      } else if (visible) {
        set(r.kind === "conflict" ? { kind: "conflict", text: conflictText(r.plan, r.source) }
          : r.kind === "retry" ? { kind: "error", text: RETRY_TEXT }
            : { kind: "error", text: r.message });
      }
      return r;
    })();
    inflight.set(key, job);
    try { return await job; } finally { inflight.delete(key); }
  }

  const onPurchase = (p: StorePurchase) => {
    const visible = foreground !== null && (foreground === p.productId || state.kind === "purchasing" || state.kind === "pending");
    if (visible && p.state !== "pending") foreground = null;
    void handle(p, visible);
  };
  const onError = (e: StoreError) => {
    const mine = foreground !== null && (!e.productId || e.productId === foreground);
    if (!mine) return;
    if (e.code === "deferred") { set({ kind: "pending", productId: foreground }); return; }
    foreground = null;
    if (e.code === "cancelled") { set({ kind: "idle" }); return; } // silent
    if (e.code === "already_owned") { set({ kind: "error", text: "This store account already has a Vixi AI subscription. Tap Restore purchases to use it here." }); return; }
    set({ kind: "error", text: e.code === "unavailable" ? "Purchases aren't available on this device right now." : e.message || "The store couldn't finish this purchase." });
  };

  return {
    get state() { return state; },
    subscribe(cb: (s: FlowState<B>) => void) { subs.add(cb); return () => { subs.delete(cb); }; },
    reset() { foreground = null; set({ kind: "idle" }); },

    /** Connects to the store, starts listening and processes anything left unfinished. Safe to call more than once. */
    async start() {
      if (!started) {
        started = true;
        await deps.store.init();
        stopFns = [deps.store.onPurchase(onPurchase), deps.store.onError(onError)];
      }
      await this.processUnfinished();
    },
    stop() { for (const f of stopFns) f(); stopFns = []; started = false; },

    /** Retries every unfinished transaction quietly (app start, back to foreground). Returns how many were confirmed. */
    async processUnfinished(): Promise<number> {
      let list: StorePurchase[] = [];
      try { list = await deps.store.unfinished(); } catch { return 0; }
      let ok = 0;
      for (const p of list) if ((await handle(p, false))?.kind === "ok") ok++;
      return ok;
    },

    async buy(product: StoreProduct) {
      if (state.kind === "purchasing" || state.kind === "verifying") return;
      foreground = product.id;
      set({ kind: "purchasing", productId: product.id });
      try {
        const prep = await deps.prepare(product.id);
        if (!prep.ok) { foreground = null; set({ kind: "conflict", text: conflictText(prep.plan, prep.source) }); return; }
        await deps.store.purchase(product, prep.opts);
      } catch (e) {
        const err = e as Partial<StoreError> | undefined;
        onError({ code: (err?.code as StoreErrorCode) ?? "other", message: err?.message ?? String(e), productId: product.id });
      }
    },

    /** Restore purchases (Apple requires the button): sync with the store and send every purchase to the server. */
    async restore() {
      foreground = null;
      set({ kind: "verifying", productId: "restore" });
      let list: StorePurchase[];
      try { list = await deps.store.restore(); } catch (e) { set({ kind: "error", text: e instanceof Error ? e.message : "Couldn't reach the store." }); return; }
      let ok = 0; let conflict: VerifyResult<B> | null = null; let retry = false; let rejected: string | null = null;
      for (const p of list.filter((x) => x.state === "purchased")) {
        const r = await handle(p, false);
        if (r?.kind === "ok") ok++;
        else if (r?.kind === "conflict") conflict = r;
        else if (r?.kind === "retry") retry = true;
        else if (r?.kind === "rejected") rejected = r.message;
      }
      if (ok) set({ kind: "restored", count: ok });
      else if (conflict && conflict.kind === "conflict") set({ kind: "conflict", text: conflictText(conflict.plan, conflict.source) });
      else if (retry) set({ kind: "error", text: "Couldn't reach Vixi AI. Try again when you're online." });
      else if (rejected) set({ kind: "error", text: rejected });
      else set({ kind: "restored", count: 0 });
      if (!ok) await deps.onBilling(null);
    },
  };
}
export type PurchaseFlow<B> = ReturnType<typeof createPurchaseFlow<B>>;

// ---------- copy ----------

/** The auto-renewal terms shown under the Subscribe buttons (App Store guideline 3.1.2, Google Play subscriptions policy). */
export function renewalTerms(platform: StorePlatform): string {
  return tr(platform === "ios"
    ? "Payment will be charged to your Apple Account at confirmation of purchase. Subscription automatically renews unless canceled at least 24 hours before the end of the current period. Your account will be charged for renewal within 24 hours prior to the end of the current period. Manage or cancel in Settings > your name > Subscriptions."
    : "Payment will be charged to your Google Play account at confirmation of purchase. The subscription renews automatically at the end of each period unless you cancel. Cancel any time in Google Play > Payments & subscriptions > Subscriptions; you keep your plan until the end of the period.");
}
/** One plan's line: title, length, store price per period. */
export function renewalHead(p: { planName: string; price: string; interval: BillingInterval }): string {
  return trf(p.interval === "year" ? "Vixi AI {plan}, {price} per year, renews automatically every year." : "Vixi AI {plan}, {price} per month, renews automatically every month.", { plan: p.planName, price: p.price });
}
export const renewalDisclosure = (platform: StorePlatform, p: { planName: string; price: string; interval: BillingInterval }): string =>
  `${renewalHead(p)} ${renewalTerms(platform)}`;

export const APPLE_MANAGE_URL = "https://apps.apple.com/account/subscriptions";
export const GOOGLE_MANAGE_URL = "https://play.google.com/store/account/subscriptions";

/**
 * How Settings > Plan tells the user where to manage an existing paid plan.
 * - apple / google: the store's own subscriptions page.
 * - stripe on iOS: a neutral note with no link, price or offer (guideline 3.1.3(b): a pre-existing web subscription).
 * - stripe elsewhere: the Stripe customer portal.
 */
export type ManageInfo = { kind: "link"; label: string; url: string } | { kind: "portal"; label: string } | { kind: "note"; text: string };
export function manageInfo(os: string, source: Provider | null | undefined): ManageInfo | null {
  if (!source) return null;
  if (source === "apple") return os === "ios" ? { kind: "link", label: "Manage in the App Store", url: APPLE_MANAGE_URL } : { kind: "note", text: "Billed through the App Store. Manage it on your iPhone or iPad." };
  if (source === "google") return os === "ios" ? { kind: "note", text: "Billed through Google Play. Manage it in Google Play." } : { kind: "link", label: "Manage in Google Play", url: GOOGLE_MANAGE_URL };
  return os === "ios" ? { kind: "note", text: "Billed through your Vixi AI account. Manage it on the web at tavix.dev." } : { kind: "portal", label: "Manage billing" };
}

/**
 * Before opening the store sheet: a plan from another source can't be bought over (one plan per user, everywhere).
 * Returns the provider that blocks a purchase on this platform, or null. The server re-checks (purchase-intent / 409).
 */
export function blockingSource(b: { complimentary?: boolean; sources?: ReadonlyArray<{ provider: Provider; status: string }> } | null, platform: StorePlatform): Provider | null {
  if (!b) return null;
  if (b.complimentary) return "stripe";
  const live = (b.sources ?? []).filter((s) => s.status !== "expired" && s.status !== "refunded");
  return live.find((s) => s.provider !== storeSource(platform))?.provider ?? null;
}
