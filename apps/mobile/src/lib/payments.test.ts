import {
  approvePayment, deviceKeyFromSeed, HermesApiError, memoryStore, PaymentApprovalError, pickDefaultRoute, verify, visibleRoutes,
  type ApprovalDeps, type HermesClient, type Payment, type PaymentRoute,
} from "@hermes/client";
import {
  duffelDetails, duffelSliceText, paymentApprovalString, paymentHash, paymentStatusText, routeOptionText, USER_CANCELABLE_STATUSES, verificationText,
} from "@hermes/protocol";
import { describe, expect, it } from "vitest";
import { createPaymentKeys, PAYMENT_KEY_META, PAYMENT_KEY_SEED, PaymentKeyError, toKeyError, type BiometricVault } from "./paymentKeyCore";
import {
  canRefund, capNote, capWarning, countdownText, historyOrder, isPayment, itemLine, missingPayments, monthCommittedMinor, moveRoute,
  overLimitText, paidWithLine, paymentAfterPart, paymentErrorText, raiseNoteText, placePayments, REAUTH_TEXT, refundsViaMerchant, routeExplanation, routeOrderOf, statusTone, webPaymentUrl,
} from "./payments";
import type { Turn } from "./turns";

const NOW = Date.parse("2026-10-16T12:00:00Z");
const ROUTES: PaymentRoute[] = [
  { kind: "network_token", available: true, reason: null, label: "Card network token", detail: "Visa ••4242", params: { networkBusinessProfile: "profile_test_mockseller0000" } },
  { kind: "merchant_api", available: false, reason: "Connect Duffel", label: "Your Duffel balance", detail: "Flights via Duffel", params: {
    provider: "duffel", reference: "off_0000mockaircanada1", passengers: [{ givenName: "Pay", familyName: "Tester", bornOn: "1990-04-02" }, { givenName: "Ada", familyName: "Example", bornOn: "1992-02-03" }],
    offer: { totalMinor: 8900, currency: "CAD", slices: [{ origin: "YVR", destination: "SEA", segments: [{ origin: "YVR", destination: "SEA", departingAt: "2026-11-12T10:20:00", arrivingAt: "2026-11-12T11:30:00", carrier: "AC", flightNumber: "8095" }] }] },
  } },
  { kind: "merchant_account", available: true, reason: null, label: "Your Uber account", detail: "card on file", params: { account: "Uber", savedMethod: null } },
];
const pay = (o: Partial<Payment> = {}): Payment => ({
  id: "pay_1", sessionId: "s1", toolCallId: null, merchant: { name: "Blue Bottle", domain: "bluebottlecoffee.com" }, purpose: "Coffee",
  amountMinor: 975, currency: "CAD", items: [], paymentMethodId: null, routes: ROUTES, route: null, reference: null, verifiedBy: null, refundable: false, expiresAt: new Date(NOW + 600_000).toISOString(), status: "proposed",
  newMerchant: true, cap: { currency: "CAD", amountMinor: 975, fxRate: null }, amountCapturedMinor: 0, amountRefundedMinor: 0, method: null,
  receiptUrl: null, failureReason: null, nextAction: null, approvedAt: null, approvedVia: null,
  createdAt: new Date(NOW - 1000).toISOString(), updatedAt: new Date(NOW - 1000).toISOString(), ...o,
});
const turn = (id: string, steps: string[], role: Turn["role"] = "assistant"): Turn => ({ id, role, text: "", status: "done", steps: steps.map((name, i) => ({ id: String(i), name, status: "done", args: null, preview: null, startedAt: null, endedAt: null, textOffset: 0 })) });

describe("payment card position inside a turn", () => {
  const parts = [{ kind: "text" }, { kind: "tools", calls: [{ name: "web_search" }, { name: "request_payment" }] }, { kind: "text" }, { kind: "tools", calls: [{ name: "request_payment" }] }, { kind: "text" }];
  it("puts each card right after its own request_payment step, keeping it there", () => {
    const r = paymentAfterPart(parts, ["a", "b"]);
    expect([...r.after.entries()]).toEqual([[1, ["a"]], [3, ["b"]]]);
    expect(r.trailing).toEqual([]);
  });
  it("keeps unmatched payments trailing", () => {
    expect(paymentAfterPart(parts, ["a", "b", "c"]).trailing).toEqual(["c"]);
    expect(paymentAfterPart([{ kind: "text" }], ["a"])).toEqual({ after: new Map(), trailing: ["a"] });
    expect(paymentAfterPart(parts, undefined).trailing).toEqual([]);
  });
});

describe("payment placement in the transcript", () => {
  it("puts the n-th payment at the n-th request_payment call; the rest after the last message", () => {
    const turns = [turn("u1", [], "user"), turn("a1", ["web_search", "request_payment"]), turn("u2", [], "user"), turn("a2", ["request_payment"])];
    const a = pay({ id: "a" }), b = pay({ id: "b" }), c = pay({ id: "c" });
    const r = placePayments(turns, [a, b, c]);
    expect(r.byTurn).toEqual({ a1: [a], a2: [b] });
    expect(r.trailing).toEqual([c]);
    expect(placePayments([turn("a1", ["web_search"])], [a])).toEqual({ byTurn: {}, trailing: [a] });
  });
  it("notices a request_payment call whose payment hasn't arrived", () => {
    expect(missingPayments([turn("a1", ["request_payment"])], [])).toBe(true);
    expect(missingPayments([turn("a1", ["request_payment"])], [pay()])).toBe(false);
    expect(missingPayments([turn("a1", ["web_search"])], [])).toBe(false);
  });
});

describe("caps", () => {
  const settings = { spendCapPerTxn: 100, spendCapMonthly: 500, currency: "CAD" };
  it("notes the converted amount and rate for foreign currencies only", () => {
    expect(capNote(pay())).toBeNull();
    expect(capNote(pay({ currency: "USD", amountMinor: 1899, cap: { currency: "CAD", amountMinor: 2602, fxRate: 1.37 } }))).toBe("≈ $26.02 of your CAD limit (1 USD = 1.37 CAD)");
  });
  it("warns above the per-payment and the monthly limit (net of refunds, this month, committed only)", () => {
    expect(capWarning(pay(), settings, [])).toBeNull();
    expect(capWarning(pay({ cap: { currency: "CAD", amountMinor: 189_900, fxRate: null } }), settings, [])).toMatch(/^Above your per-purchase limit of \$100\.00\. Raise it in Settings → Spending limits to approve\.$/);
    const prior = [
      pay({ id: "x", status: "succeeded", amountMinor: 9_000, cap: { currency: "CAD", amountMinor: 9_000, fxRate: null }, amountRefundedMinor: 0 }),
      pay({ id: "y", status: "succeeded", amountMinor: 9_000, cap: { currency: "CAD", amountMinor: 9_000, fxRate: null }, amountRefundedMinor: 9_000 }),
      pay({ id: "z", status: "declined", amountMinor: 9_000, cap: { currency: "CAD", amountMinor: 9_000, fxRate: null } }),
      pay({ id: "old", status: "succeeded", amountMinor: 9_000, cap: { currency: "CAD", amountMinor: 9_000, fxRate: null }, createdAt: "2026-09-30T10:00:00Z" }),
    ];
    expect(monthCommittedMinor(prior, NOW)).toBe(9_000);
    expect(capWarning(pay({ cap: { currency: "CAD", amountMinor: 9_000, fxRate: null } }), { ...settings, spendCapMonthly: 150 }, prior, NOW)).toMatch(/monthly limit of \$150\.00 \(\$90\.00 used\)/);
    expect(capWarning(pay({ cap: { currency: "USD", amountMinor: 99_999, fxRate: null } }), settings, [])).toBeNull();
  });
});

describe("view helpers", () => {
  it("countdown, items, tones, refundability, order, frame guard", () => {
    expect(countdownText(905)).toBe("15:05");
    expect(countdownText(-3)).toBe("0:00");
    expect(itemLine({ name: "Latte", quantity: 2, unitAmountMinor: 550 }, "CAD")).toEqual({ label: "Latte × 2", amount: "$11.00" });
    expect(itemLine({ name: "Ride", quantity: 1, unitAmountMinor: null }, "CAD")).toEqual({ label: "Ride", amount: null });
    expect(statusTone("succeeded").tone).toBe("ok");
    expect(statusTone("failed").tone).toBe("bad");
    expect(statusTone("requires_action").icon).toBe("shield-half");
    expect(canRefund(pay({ status: "succeeded", amountCapturedMinor: 975, refundable: true }))).toBe(true);
    expect(canRefund(pay({ status: "succeeded", amountCapturedMinor: 975, refundable: false, route: "merchant_account" }))).toBe(false);
    expect(canRefund(pay({ status: "partially_refunded", amountCapturedMinor: 975, amountRefundedMinor: 975, refundable: true }))).toBe(false);
    expect(canRefund(pay({ status: "authorized" }))).toBe(false);
    const a = pay({ id: "a", createdAt: "2026-10-01T00:00:00Z" }), b = pay({ id: "b", createdAt: "2026-10-02T00:00:00Z" });
    expect(historyOrder([a, b]).map((p) => p.id)).toEqual(["b", "a"]);
    expect(isPayment(pay())).toBe(true);
    expect(isPayment({ id: "md_1", merchant: "Uber", amount: 4.5, status: "signed" })).toBe(false);
    expect(isPayment(null)).toBe(false);
  });
  it("turns API and approval errors into one sentence", () => {
    expect(paymentErrorText(new HermesApiError(403, "reauth_required", "x"))).toBe(REAUTH_TEXT);
    expect(paymentErrorText(new HermesApiError(403, "over_cap", "Above your per-purchase limit of $100.00."))).toBe("Above your per-purchase limit of $100.00.");
    const over = new HermesApiError(403, "over_cap", "This is above your per-purchase limit of 5.00 CAD. You can raise it in Settings → Spending limits.");
    over.details = { kind: "per_purchase", currency: "CAD", perPurchaseMinor: 500, monthlyMinor: 50_000, monthUsedMinor: 0, raiseTo: { perPurchaseMinor: 1000, monthlyMinor: 50_000 } };
    expect(paymentErrorText(over, pay({ cap: { currency: "CAD", amountMinor: 1000, fxRate: null } }))).toMatch(/\$10\.00.*\$5\.00/); // localized from details (device language), never the raw server English
    expect(paymentErrorText(new HermesApiError(429, "rate_limited", ""))).toMatch(/Too many attempts/);
    expect(paymentErrorText(new PaymentApprovalError("expired", "This payment can no longer be approved."))).toBe("This payment can no longer be approved.");
  });
});

describe("payment routes (v3)", () => {
  it("shows only available routes, preselects the first (or the approved one), with the shared option labels", () => {
    expect(visibleRoutes(pay()).map((r) => r.kind)).toEqual(["network_token", "merchant_account"]);
    expect(pickDefaultRoute(pay())).toBe("network_token");
    expect(pickDefaultRoute(pay({ routes: ROUTES.slice(1) }))).toBe("merchant_account");
    expect(pickDefaultRoute(pay({ route: "merchant_account", status: "authorized" }))).toBe("merchant_account");
    expect(pickDefaultRoute(pay({ routes: [ROUTES[1]!] }))).toBeNull();
    expect(routeOptionText(ROUTES[0]!, { brand: "visa", last4: "4242", wallet: null })).toBe("Card network token · Visa ••4242");
    expect(routeOptionText(ROUTES[1]!)).toBe("Your Duffel balance · Flights via Duffel");
    expect(routeOptionText(ROUTES[2]!)).toBe("Your Uber account · card on file");
  });
  it("Duffel route details for the card (flights + passengers, read-only) and which states the user can still cancel", () => {
    const d = duffelDetails(pay())!;
    expect(d.offer!.slices.map(duffelSliceText)).toEqual(["YVR → SEA · AC 8095 · 2026-11-12 10:20"]);
    expect(d.passengers.map((x) => `${x.givenName} ${x.familyName}`).join(", ")).toBe("Pay Tester, Ada Example");
    expect(duffelDetails(pay({ routes: [ROUTES[0]!] }))).toBeNull();
    expect([...USER_CANCELABLE_STATUSES].sort()).toEqual(["authorized", "processing"]);
  });
  it("explains the selected route in one line", () => {
    const p = pay({ merchant: { name: "Uber", domain: "uber.com" }, amountMinor: 4250 });
    expect(routeExplanation("network_token", p)).toBe("Uber gets a one-time card token limited to $42.50; your card number is never shared.");
    expect(routeExplanation("merchant_api", p)).toMatch(/Duffel balance/);
    expect(routeExplanation("merchant_account", p)).toBe("Vixi places the order in your Uber account, charged to the card you saved there.");
  });
  it("status lines: waiting for the merchant, paid at, verification, 'Paid with' only for card tokens, canceled", () => {
    const visa = { brand: "visa", last4: "4242", wallet: null } as const;
    expect(paymentStatusText(pay({ status: "authorized", route: "merchant_account" }))).toBe("Approved — waiting for the merchant");
    const paid = pay({ status: "succeeded", route: "merchant_account", amountCapturedMinor: 975, verifiedBy: "hermes", reference: "MOCK-1" });
    expect(paymentStatusText(paid)).toBe("Paid $9.75 at Blue Bottle");
    expect(verificationText(paid)).toBe("Reported by Vixi");
    expect(paidWithLine(paid)).toBe("Your Uber account · card on file");
    expect(paidWithLine(pay({ status: "succeeded", route: "network_token", method: visa }))).toBe("Paid with Visa ••4242");
    expect(paidWithLine(pay({ status: "failed", route: "network_token", method: { ...visa, last4: "0002" } }))).toBe("Visa ••0002");
    expect(paidWithLine(pay({ status: "declined", method: visa }))).toBeNull();
    expect(paymentStatusText(pay({ status: "canceled", route: "merchant_api" }))).toBe("Canceled — not charged");
    expect(refundsViaMerchant(paid)).toBe(true);
    expect(refundsViaMerchant(pay({ status: "succeeded", refundable: true }))).toBe(false);
    expect(refundsViaMerchant(pay({ status: "authorized" }))).toBe(false);
  });
  it("web hand-off URL for network-token bank checks, preference reordering, settings fallback, route errors", () => {
    expect(webPaymentUrl("https://hermes.example/", "pay_1")).toBe("https://hermes.example/app/payments#payment-pay_1");
    const d = ["network_token", "merchant_api", "merchant_account"] as const;
    expect(moveRoute(d, "merchant_account", -1)).toEqual(["network_token", "merchant_account", "merchant_api"]);
    expect(moveRoute(d, "network_token", 1)).toEqual(["merchant_api", "network_token", "merchant_account"]);
    expect(moveRoute(d, "network_token", -1)).toEqual([...d]);
    expect(moveRoute(d, "merchant_account", 1)).toEqual([...d]);
    expect(routeOrderOf(["merchant_account", "network_token", "merchant_api"])).toEqual(["merchant_account", "network_token", "merchant_api"]);
    expect(routeOrderOf(undefined)).toEqual([...d]);
    expect(routeOrderOf(["network_token", "network_token", "merchant_api"])).toEqual([...d]);
    expect(paymentErrorText(new HermesApiError(409, "refund_by_merchant", ""))).toMatch(/refund from the merchant/);
    expect(paymentErrorText(new HermesApiError(400, "route_unavailable", "Connect Duffel first."))).toBe("Connect Duffel first.");
  });
  it("the payment key signs the v3 approval string bound to the chosen route; the card only goes with network_token", async () => {
    const key = deviceKeyFromSeed(new Uint8Array(32).fill(4));
    const bodies: unknown[] = [];
    const client = { approvePayment: async (_id: string, b: unknown) => { bodies.push(b); return pay({ status: "authorized" }); } } as unknown as HermesClient;
    const signed: string[] = [];
    const deps: ApprovalDeps = {
      client, userId: "usr_1", now: () => NOW, handleNextAction: async () => undefined,
      prove: async ({ approvalString }) => { signed.push(approvalString); return { kind: "device", sig: key.sign(approvalString) }; },
    };
    const p = pay();
    await approvePayment(deps, p, { route: "merchant_account", paymentMethodId: "pm_1" });
    const ts = Math.floor(NOW / 1000);
    expect(signed[0]).toBe(paymentApprovalString(paymentHash(p, "usr_1", "merchant_account", null), ts));
    expect(signed[0]).toMatch(/^pay:v3:[0-9a-f]{64}:\d+$/);
    expect(bodies[0]).toMatchObject({ route: "merchant_account", paymentMethodId: null, ts, proof: { kind: "device" } });
    await approvePayment(deps, p, { route: "network_token", paymentMethodId: "pm_1" });
    expect(signed[1]).toBe(paymentApprovalString(paymentHash(p, "usr_1", "network_token", "pm_1"), ts));
    expect(signed[1]).not.toBe(signed[0]);
    expect(bodies[1]).toMatchObject({ route: "network_token", paymentMethodId: "pm_1" });
    await expect(approvePayment(deps, p, { route: "network_token", paymentMethodId: null })).rejects.toMatchObject({ code: "no_method" });
    await expect(approvePayment(deps, p, { route: "merchant_api", paymentMethodId: null })).rejects.toMatchObject({ code: "no_route" });
  });
});

/** In-memory biometric vault that records prompts and can simulate cancel / missing biometrics / invalidation. */
function fakeVault(opts: { available?: boolean } = {}) {
  const items = new Map<string, string>();
  const prompts: string[] = [];
  let next: Error | null = null;
  const v: BiometricVault & { items: Map<string, string>; prompts: string[]; failNext: (e: Error) => void } = {
    items, prompts, failNext: (e) => { next = e; },
    available: async () => opts.available ?? true,
    get: async (k, prompt) => { prompts.push(`get:${prompt}`); if (next) { const e = next; next = null; throw e; } return items.get(k) ?? null; },
    set: async (k, val, prompt) => { prompts.push(`set:${prompt}`); if (next) { const e = next; next = null; throw e; } items.set(k, val); },
    delete: async (k) => { items.delete(k); },
  };
  return v;
}

describe("biometric-bound payment key", () => {
  const setup = (o: { available?: boolean; register?: (pub: string) => Promise<unknown>; deviceId?: string } = {}) => {
    const vault = fakeVault(o);
    const meta = memoryStore();
    const registered: string[] = [];
    let n = 1;
    const keys = createPaymentKeys({
      vault, meta, random: (len) => new Uint8Array(len).fill(n++), deviceId: () => o.deviceId ?? "dev_1",
      register: o.register ?? (async (pub) => { registered.push(pub); return { ok: true }; }),
    });
    return { vault, meta, keys, registered };
  };

  it("creates + registers a key on first use and signs with it; later signatures unlock it with biometrics", async () => {
    const { vault, keys, registered, meta } = setup();
    expect(await keys.isReady()).toBe(false);
    const sig1 = await keys.sign("pay:v2:abc:1", "Pay $9.75 to Blue Bottle");
    expect(registered).toHaveLength(1);
    expect(verify(registered[0]!, "pay:v2:abc:1", sig1)).toBe(true);
    expect(await keys.isReady()).toBe(true);
    expect(JSON.parse((await meta.get(PAYMENT_KEY_META))!)).toEqual({ publicKey: registered[0], deviceId: "dev_1" });
    const sig2 = await keys.sign("pay:v2:def:2", "Pay again");
    expect(verify(registered[0]!, "pay:v2:def:2", sig2)).toBe(true);
    expect(registered).toHaveLength(1);
    expect(vault.prompts).toEqual(["set:Pay $9.75 to Blue Bottle", "get:Pay again"]);
    // The device (refresh) key is a different key.
    expect(registered[0]).not.toBe(deviceKeyFromSeed(new Uint8Array(32).fill(0)).publicKey);
  });

  it("never falls back to an unprotected key when biometrics are unavailable", async () => {
    const { keys, vault, registered } = setup({ available: false });
    await expect(keys.sign("m", "p")).rejects.toMatchObject({ code: "unavailable" });
    await expect(keys.ensure("p")).rejects.toBeInstanceOf(PaymentKeyError);
    expect(vault.items.size).toBe(0);
    expect(registered).toHaveLength(0);
  });

  it("403 reauth_required: removes the stored seed and explains sign out / in", async () => {
    const { keys, vault } = setup({ register: async () => { throw new HermesApiError(403, "reauth_required", "Sign in again"); } });
    const e = await keys.ensure("p").catch((x) => x);
    expect(e).toMatchObject({ code: "reauth", message: REAUTH_TEXT });
    expect(vault.items.has(PAYMENT_KEY_SEED)).toBe(false);
    expect(await keys.isReady()).toBe(false);
  });

  it("biometric cancel is reported as cancelled and leaves the key in place", async () => {
    const { keys, vault } = setup();
    await keys.ensure("setup");
    vault.failNext(new Error("User canceled the authentication"));
    await expect(keys.sign("m", "p")).rejects.toMatchObject({ code: "cancelled" });
    expect(await keys.isReady()).toBe(true);
  });

  it("an invalidated Keystore key (new fingerprint enrolled) is replaced by a freshly registered one", async () => {
    const { keys, vault, registered } = setup();
    await keys.ensure("setup");
    vault.failNext(new Error("Key permanently invalidated"));
    const sig = await keys.sign("m", "p");
    expect(registered).toHaveLength(2);
    expect(verify(registered[1]!, "m", sig)).toBe(true);
  });

  it("a key registered for another sign-in (device id) is not reused", async () => {
    const a = setup({ deviceId: "dev_old" });
    await a.keys.ensure("setup");
    const keys2 = createPaymentKeys({ vault: a.vault, meta: a.meta, random: (n) => new Uint8Array(n).fill(7), deviceId: () => "dev_new", register: async (pub) => { a.registered.push(pub); } });
    expect(await keys2.isReady()).toBe(false);
    await keys2.ensure("again");
    expect(a.registered).toHaveLength(2);
    await keys2.clear();
    expect(await keys2.isReady()).toBe(false);
    expect(a.vault.items.size).toBe(0);
  });

  it("maps platform errors", () => {
    expect(toKeyError(new Error("No biometrics are currently enrolled")).code).toBe("unavailable");
    expect(toKeyError(new Error("Lockout")).code).toBe("failed");
    expect(toKeyError(new Error("weird")).message).toBe("Couldn't confirm it's you.");
  });
});

describe("spending limits (server overLimit)", () => {
  const base = { currency: "CAD", perPurchaseMinor: 500, monthlyMinor: 1_200, monthUsedMinor: 1_000 };
  it("words each kind from the numbers", () => {
    expect(overLimitText({ ...base, kind: "per_purchase", raiseTo: null }, "$10.00", "en")).toBe("$10.00 is above your per-purchase limit of $5.00.");
    expect(overLimitText({ ...base, kind: "monthly", raiseTo: null }, "$5.00", "en")).toBe("This would take you over your monthly limit of $12.00 ($10.00 used).");
    expect(overLimitText({ ...base, kind: "both", raiseTo: null }, "$5.00", "en")).toBe("This is above your per-purchase limit of $5.00 and would take you over your monthly limit of $12.00.");
    expect(overLimitText({ ...base, kind: "currency", raiseTo: null }, "$5.00", "en")).toMatch(/different currency/);
    expect(overLimitText({ ...base, kind: "per_purchase", raiseTo: null }, "$10.00", "fr")).toMatch(/plafond par achat/);
  });
  it("says what the raise changes", () => {
    const o = { ...base, kind: "monthly" as const, raiseTo: { perPurchaseMinor: 500, monthlyMinor: 1_500 } };
    expect(raiseNoteText(o, { perPurchaseMinor: 500, monthlyMinor: 1_500, currency: "CAD" }, "en")).toBe("Your monthly limit becomes $15.00");
    expect(raiseNoteText(o, { perPurchaseMinor: 1_000, monthlyMinor: 1_200, currency: "CAD" }, "en")).toBe("Your per-purchase limit becomes $10.00");
    expect(raiseNoteText(o, { perPurchaseMinor: 1_000, monthlyMinor: 2_000, currency: "CAD" }, "en")).toBe("Your limits become $10.00 per purchase and $20.00 per month.");
  });
});
