import { describe, expect, it, vi } from "vitest";
import {
  blockingSource, conflictText, createFakeStore, createPurchaseFlow, manageInfo, planForProduct, productIdFor, renewalDisclosure,
  RETRY_TEXT, type FlowState, type StorePurchase, type VerifyResult,
} from "./iapCore";

type B = { plan: string };
const tick = () => new Promise((r) => setTimeout(r, 0));

function setup(o: { platform?: "ios" | "android"; verify?: (p: StorePurchase) => Promise<VerifyResult<B>>; prepare?: () => Promise<any> } = {}) {
  const store = createFakeStore({ platform: o.platform ?? "ios" });
  const verify = vi.fn(o.verify ?? (async (p: StorePurchase) => ({ kind: "ok" as const, billing: { plan: planForProduct(p.productId)!.plan } })));
  const onBilling = vi.fn();
  const prepare = vi.fn(o.prepare ?? (async () => ({ ok: true as const, opts: { appAccountToken: "11111111-1111-4111-8111-111111111111", obfuscatedAccountId: "abc" } })));
  const flow = createPurchaseFlow<B>({ store, verify, onBilling, prepare });
  const states: FlowState<B>["kind"][] = [];
  flow.subscribe((s) => states.push(s.kind));
  return { store, verify, onBilling, prepare, flow, states };
}
const product = async (store: ReturnType<typeof createFakeStore>, id = "tavix_plus_monthly") => (await store.getProducts([id]))[0]!;

describe("product ids", () => {
  it("maps plans to the four store products and back", () => {
    expect(productIdFor("plus", "month")).toBe("tavix_plus_monthly");
    expect(productIdFor("pro", "year")).toBe("tavix_pro_yearly");
    expect(planForProduct("tavix_pro_monthly")).toEqual({ plan: "pro", interval: "month" });
    expect(planForProduct("something_else")).toBeNull();
  });
});

describe("purchase flow", () => {
  it("buys, verifies with the server, then finishes the transaction and refreshes billing", async () => {
    const { store, flow, verify, onBilling, states } = setup();
    await flow.start();
    await flow.buy(await product(store));
    await tick(); await tick();
    expect(verify).toHaveBeenCalledTimes(1);
    expect(verify.mock.calls[0]![0].token).toContain("11111111-1111-4111-8111-111111111111"); // appAccountToken reached the store
    expect(store.finished).toHaveLength(1);
    expect(store.open).toHaveLength(0);
    expect(onBilling).toHaveBeenCalledWith({ plan: "plus" });
    expect(states).toEqual(["purchasing", "verifying", "done"]);
  });

  it("passes obfuscatedAccountId on Android", async () => {
    const { store, flow, verify } = setup({ platform: "android" });
    await flow.start();
    await flow.buy(await product(store));
    await tick(); await tick();
    expect(verify.mock.calls[0]![0].token).toMatch(/^fake-play\.tavix_plus_monthly\..*\.abc$/);
  });

  it("user cancel is silent and nothing is verified", async () => {
    const { store, flow, verify, states } = setup();
    await flow.start();
    store.setNext("cancel");
    await flow.buy(await product(store));
    await tick();
    expect(verify).not.toHaveBeenCalled();
    expect(flow.state.kind).toBe("idle");
    expect(states).toEqual(["purchasing", "idle"]);
  });

  it("a deferred (Ask to Buy) purchase waits, then completes when approved", async () => {
    const { store, flow, verify } = setup();
    await flow.start();
    store.setNext("defer");
    await flow.buy(await product(store));
    await tick();
    expect(flow.state.kind).toBe("pending");
    expect(verify).not.toHaveBeenCalled();
    store.approveDeferred();
    await tick(); await tick();
    expect(verify).toHaveBeenCalledTimes(1);
    expect(flow.state.kind).toBe("done");
    expect(store.finished).toHaveLength(1);
  });

  it("an Android PENDING purchase is not verified or acknowledged until it clears", async () => {
    const { store, flow, verify } = setup({ platform: "android" });
    await flow.start();
    store.setNext("defer");
    await flow.buy(await product(store));
    await tick();
    expect(flow.state.kind).toBe("pending");
    expect(verify).not.toHaveBeenCalled();
    expect(await flow.processUnfinished()).toBe(0); // still pending: skipped
    store.approveDeferred();
    await tick(); await tick();
    expect(store.finished).toHaveLength(1);
  });

  it("network failure keeps the transaction unfinished and retries it later (launch / foreground)", async () => {
    let online = false;
    const { store, flow, verify, onBilling } = setup({
      verify: async (p) => { if (!online) throw new TypeError("Network request failed"); return { kind: "ok", billing: { plan: planForProduct(p.productId)!.plan } }; },
    });
    await flow.start();
    await flow.buy(await product(store));
    await tick(); await tick();
    expect(flow.state).toEqual({ kind: "error", text: RETRY_TEXT });
    expect(store.open).toHaveLength(1);
    expect(store.finished).toHaveLength(0);
    online = true;
    expect(await flow.processUnfinished()).toBe(1);
    expect(store.finished).toHaveLength(1);
    expect(onBilling).toHaveBeenCalledWith({ plan: "plus" });
    expect(verify).toHaveBeenCalledTimes(2);
  });

  it("start() processes transactions left unfinished by an earlier run", async () => {
    const store = createFakeStore();
    store.open.push({ platform: "ios", productId: "tavix_pro_yearly", token: "jws", transactionId: "t-old", state: "purchased" });
    const verify = vi.fn(async () => ({ kind: "ok" as const, billing: { plan: "pro" } }));
    const flow = createPurchaseFlow<B>({ store, verify, onBilling: () => undefined, prepare: async () => ({ ok: true, opts: {} }) });
    await flow.start();
    expect(verify).toHaveBeenCalledTimes(1);
    expect(store.finished.map((p) => p.transactionId)).toEqual(["t-old"]);
    expect(flow.state.kind).toBe("idle"); // quiet
  });

  it("409 already_subscribed shows where the plan is and leaves the transaction unfinished", async () => {
    const { store, flow } = setup({ verify: async () => ({ kind: "conflict", plan: "plus", source: "stripe" }) });
    await flow.start();
    await flow.buy(await product(store));
    await tick(); await tick();
    expect(flow.state).toEqual({ kind: "conflict", text: "You already have Vixi AI Plus through your Vixi AI account on the web. Manage it there." });
    expect(store.finished).toHaveLength(0);
  });

  it("purchase-intent conflict stops before the store sheet opens", async () => {
    const { store, flow, verify } = setup({ prepare: async () => ({ ok: false, plan: "pro", source: "google" }) });
    const spy = vi.spyOn(store, "purchase");
    await flow.start();
    await flow.buy(await product(store));
    expect(spy).not.toHaveBeenCalled();
    expect(verify).not.toHaveBeenCalled();
    expect(flow.state).toEqual({ kind: "conflict", text: "You already have Vixi AI Pro through Google Play. Manage it there." });
  });

  it("when the server can't be asked (prepare throws), the store sheet never opens", async () => {
    const { store, flow, verify } = setup({ prepare: async () => { throw Object.assign(new Error("Couldn't reach Vixi AI to start your purchase."), { code: "other" }); } });
    const spy = vi.spyOn(store, "purchase");
    await flow.start();
    await flow.buy(await product(store));
    expect(spy).not.toHaveBeenCalled();
    expect(verify).not.toHaveBeenCalled();
    expect(flow.state).toEqual({ kind: "error", text: "Couldn't reach Vixi AI to start your purchase." });
  });

  it("a server rejection shows its message and does not finish", async () => {
    const { store, flow } = setup({ verify: async () => ({ kind: "rejected", message: "That purchase belongs to another account." }) });
    await flow.start();
    await flow.buy(await product(store));
    await tick(); await tick();
    expect(flow.state).toEqual({ kind: "error", text: "That purchase belongs to another account." });
    expect(store.open).toHaveLength(1);
  });

  it("verifies a replayed transaction only once while a check is running", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const { store, flow, verify } = setup({ verify: async () => { await gate; return { kind: "ok", billing: { plan: "plus" } }; } });
    await flow.start();
    await flow.buy(await product(store));
    await tick();
    const again = flow.processUnfinished();
    release();
    await again; await tick();
    expect(verify).toHaveBeenCalledTimes(1);
    expect(store.finished).toHaveLength(1);
  });

  it("restore sends store purchases to the server and reports the count", async () => {
    const { store, flow, verify } = setup();
    await flow.start();
    await flow.buy(await product(store));
    await tick(); await tick();
    verify.mockClear();
    await flow.restore();
    expect(verify).toHaveBeenCalledTimes(1);
    expect(flow.state).toEqual({ kind: "restored", count: 1 });
  });

  it("restore with nothing to restore says so", async () => {
    const { flow } = setup();
    await flow.start();
    await flow.restore();
    expect(flow.state).toEqual({ kind: "restored", count: 0 });
  });
});

describe("copy and rules", () => {
  it("renewal disclosure has price, period and the store's required terms", () => {
    const ios = renewalDisclosure("ios", { planName: "Plus", price: "$9.99", interval: "month" });
    expect(ios).toContain("$9.99 per month");
    expect(ios).toContain("Payment will be charged to your Apple Account at confirmation of purchase.");
    expect(ios).toMatch(/automatically renews unless canceled at least 24 hours before the end of the current period/);
    expect(ios).toMatch(/Settings/);
    const play = renewalDisclosure("android", { planName: "Pro", price: "29,99 €", interval: "year" });
    expect(play).toContain("29,99 € per year");
    expect(play).toMatch(/Google Play account/);
  });
  it("manage info: store deep links, Stripe portal off iOS, a plain note for a web plan on iOS", () => {
    expect(manageInfo("ios", "apple")).toEqual({ kind: "link", label: "Manage in the App Store", url: "https://apps.apple.com/account/subscriptions" });
    expect(manageInfo("android", "google")).toMatchObject({ kind: "link", url: "https://play.google.com/store/account/subscriptions" });
    expect(manageInfo("android", "stripe")).toEqual({ kind: "portal", label: "Manage billing" });
    const note = manageInfo("ios", "stripe");
    expect(note?.kind).toBe("note");
    expect(JSON.stringify(note)).not.toMatch(/\$|price|buy|subscribe|https?:/i);
    expect(manageInfo("ios", null)).toBeNull();
  });
  it("another source blocks a store purchase; the same store does not (it upgrades in place)", () => {
    expect(blockingSource({ sources: [{ provider: "stripe", status: "active" }] }, "ios")).toBe("stripe");
    expect(blockingSource({ sources: [{ provider: "apple", status: "active" }] }, "ios")).toBeNull();
    expect(blockingSource({ sources: [{ provider: "apple", status: "canceled" }] }, "android")).toBe("apple");
    expect(blockingSource({ sources: [{ provider: "google", status: "expired" }] }, "ios")).toBeNull();
    expect(blockingSource({ sources: [] }, "android")).toBeNull();
    expect(conflictText("plus", "apple")).toBe("You already have Vixi AI Plus through the App Store. Manage it there.");
  });
});
