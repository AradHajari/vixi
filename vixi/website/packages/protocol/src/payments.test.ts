import { describe, expect, it } from "vitest";
import {
  canonicalJson, CompletePayment, currencyExponent, limitMinor, limitState, duffelSliceText, formatMoney, fromMinor, paymentApprovalString, paymentChallenge, paymentHash,
  ProposePayment, RouteOrder, orderRoutes, paymentStatusText, preferredRoute, routeOptionText, toMinor, upsertPayment,
  verificationText, type Payment,
} from "./payments";
import { holdsCardNumber } from "./dlp";

const base = {
  id: "9b2f0c1e-0000-4000-8000-000000000001", merchant: { name: "Uber", domain: "uber.com" }, purpose: "Ride home",
  amountMinor: 2350, currency: "CAD", items: [{ name: "UberX", quantity: 1, unitAmountMinor: 2350 }], expiresAt: "2026-10-16T12:00:00.000Z",
  routes: [
    { kind: "network_token" as const, params: { networkBusinessProfile: "profile_test_61TU90nIeGjU7NNVXA6TU90m7ISQWsBxpcx9lASWWXTk" } },
    { kind: "merchant_account" as const, params: { account: "Uber", savedMethod: "Visa ••1111" } },
  ],
};
const PAX = [{ givenName: "Ada", familyName: "Lovelace", bornOn: "1990-12-10" }];
const R = { networkToken: { networkBusinessProfile: "profile_test_61TU90nIeGjU7NNVXA6TU90m7ISQWsBxpcx9lASWWXTk" } };

describe("money", () => {
  it("parses decimal strings exactly", () => {
    expect(toMinor("12.34", "CAD")).toBe(1234);
    expect(toMinor("0.1", "usd")).toBe(10);
    expect(toMinor(19.99, "CAD")).toBe(1999);
    expect(toMinor("500", "JPY")).toBe(500);
    expect(toMinor("1.234", "KWD")).toBe(1234);
  });
  it("rejects too many decimals and junk", () => {
    expect(() => toMinor("1.234", "CAD")).toThrow(/at most 2/);
    expect(() => toMinor("1.5", "JPY")).toThrow(/at most 0/);
    expect(() => toMinor("-1", "CAD")).toThrow();
    expect(() => toMinor("1e3", "CAD")).toThrow();
    expect(() => toMinor(0.1 + 0.2, "CAD")).toThrow();
  });
  it("formats", () => {
    expect(fromMinor(1234, "CAD")).toBe("12.34");
    expect(fromMinor(5, "CAD")).toBe("0.05");
    expect(fromMinor(500, "JPY")).toBe("500");
    expect(currencyExponent("jpy")).toBe(0);
    expect(formatMoney(2350, "CAD")).toContain("23.50");
  });
});

describe("binding", () => {
  it("canonical JSON sorts keys", () => {
    expect(canonicalJson({ b: 1, a: [{ d: 2, c: null }] })).toBe('{"a":[{"c":null,"d":2}],"b":1}');
  });
  it("hash changes with every bound field, including the route and its details", () => {
    const h = paymentHash(base, "u1", "network_token", "pm1");
    expect(h).toMatch(/^[0-9a-f]{64}$/);
    expect(paymentHash({ ...base }, "u1", "network_token", "pm1")).toBe(h);
    const variants = [
      paymentHash({ ...base, amountMinor: 2351 }, "u1", "network_token", "pm1"),
      paymentHash({ ...base, currency: "USD" }, "u1", "network_token", "pm1"),
      paymentHash({ ...base, merchant: { name: "Uber", domain: "ubr.com" } }, "u1", "network_token", "pm1"),
      paymentHash({ ...base, items: [{ name: "UberXL", quantity: 1, unitAmountMinor: 2350 }] }, "u1", "network_token", "pm1"),
      paymentHash({ ...base, purpose: "Ride to work" }, "u1", "network_token", "pm1"),
      paymentHash({ ...base, expiresAt: "2026-10-16T12:00:01.000Z" }, "u1", "network_token", "pm1"),
      paymentHash(base, "u2", "network_token", "pm1"),
      paymentHash(base, "u1", "network_token", "pm2"),
      paymentHash(base, "u1", "merchant_account", null),
      paymentHash({ ...base, routes: [base.routes[0]!, { kind: "merchant_account", params: { account: "Lyft", savedMethod: null } }] }, "u1", "merchant_account", null),
      paymentHash({ ...base, routes: [{ kind: "network_token", params: { networkBusinessProfile: "profile_test_OTHER000000" } }] }, "u1", "network_token", "pm1"),
    ];
    // Duffel: passengers and the verified flights are bound too.
    const flight = (params: Record<string, unknown>) => paymentHash({ ...base, routes: [{ kind: "merchant_api", params: params as never }] }, "u1", "merchant_api", null);
    const seg = { origin: "YVR", destination: "SEA", departingAt: "2026-11-12T10:20:00", arrivingAt: "2026-11-12T11:30:00", carrier: "AC", flightNumber: "8095" };
    const duffel = { provider: "duffel", reference: "off_0000AbCdEfGh", passengers: PAX, offer: { totalMinor: 2350, currency: "CAD", slices: [{ origin: "YVR", destination: "SEA", segments: [seg] }] } };
    const fh = flight(duffel);
    for (const v of [
      flight({ ...duffel, passengers: [{ ...PAX[0], givenName: "Eve" }] }),
      flight({ ...duffel, passengers: [{ ...PAX[0], bornOn: "1991-01-01" }] }),
      flight({ ...duffel, offer: { ...duffel.offer, slices: [{ origin: "YVR", destination: "SEA", segments: [{ ...seg, flightNumber: "8096" }] }] } }),
      flight({ ...duffel, offer: { ...duffel.offer, slices: [{ origin: "YVR", destination: "SEA", segments: [{ ...seg, departingAt: "2026-11-13T10:20:00" }] }] } }),
    ]) expect(v).not.toBe(fh);
    expect(duffelSliceText(duffel.offer.slices[0]!)).toBe("YVR → SEA · AC 8095 · 2026-11-12 10:20");
    expect(duffelSliceText({ origin: "YVR", destination: "JFK", segments: [{ ...seg, destination: "YYZ" }, { ...seg, origin: "YYZ", destination: "JFK", flightNumber: "700" }] })).toBe("YVR → JFK via YYZ · AC 8095, AC 700 · 2026-11-12 10:20");
    for (const v of variants) expect(v).not.toBe(h);
    expect(new Set(variants).size).toBe(variants.length);
    // The card only binds for network_token.
    expect(paymentHash(base, "u1", "merchant_account", "pm1")).toBe(paymentHash(base, "u1", "merchant_account", null));
    expect(() => paymentHash(base, "u1", "merchant_api", null)).toThrow(/not offered/);
  });
  it("approval string and challenge", () => {
    expect(paymentApprovalString("ab", 5)).toBe("pay:v3:ab:5");
    expect(paymentChallenge("ab", 5)).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });
});

describe("ProposePayment", () => {
  it("normalizes and validates", () => {
    const p = ProposePayment.parse({ merchant: { name: "Uber", domain: "Uber.com" }, purpose: "Ride", amountMinor: 100, currency: "cad", routes: R });
    expect(p.currency).toBe("CAD");
    expect(p.merchant.domain).toBe("uber.com");
    expect(p.items).toEqual([]);
    expect(ProposePayment.safeParse({ merchant: { name: "x", domain: "https://evil.com/x" }, purpose: "p", amountMinor: 1, currency: "CAD", routes: R }).success).toBe(false);
    expect(ProposePayment.safeParse({ merchant: { name: "x" }, purpose: "p", amountMinor: 1.5, currency: "CAD", routes: R }).success).toBe(false);
    expect(ProposePayment.safeParse({ merchant: { name: "x" }, purpose: "p", amountMinor: 0, currency: "CAD", routes: R }).success).toBe(false);
  });
  it("needs at least one well-formed route", () => {
    const b = { merchant: { name: "x" }, purpose: "p", amountMinor: 1, currency: "CAD" };
    expect(ProposePayment.safeParse(b).success).toBe(false);
    expect(ProposePayment.safeParse({ ...b, routes: {} }).success).toBe(false);
    expect(ProposePayment.safeParse({ ...b, routes: { networkToken: { networkBusinessProfile: "acct_123" } } }).success).toBe(false);
    expect(ProposePayment.safeParse({ ...b, routes: { merchantApi: { provider: "duffel", reference: "ord_0000AbCdEfGh" } } }).success).toBe(false);
    expect(ProposePayment.safeParse({ ...b, routes: { merchantApi: { provider: "stripe", reference: "off_0000AbCdEfGh" } } }).success).toBe(false);
    expect(ProposePayment.safeParse({ ...b, routes: { hermesCharge: {} } }).success).toBe(false);
    // The Duffel route names who flies.
    expect(ProposePayment.safeParse({ ...b, routes: { merchantApi: { provider: "duffel", reference: "off_0000AbCdEfGh" } } }).success).toBe(false);
    expect(ProposePayment.safeParse({ ...b, routes: { merchantApi: { provider: "duffel", reference: "off_0000AbCdEfGh", passengers: [] } } }).success).toBe(false);
    expect(ProposePayment.safeParse({ ...b, routes: { merchantApi: { provider: "duffel", reference: "off_0000AbCdEfGh", passengers: [{ givenName: "A", familyName: "B", bornOn: "1990-13-01" }] } } }).success).toBe(false);
    // Control fills in the verified offer itself; the instance can't.
    expect(ProposePayment.safeParse({ ...b, routes: { merchantApi: { provider: "duffel", reference: "off_0000AbCdEfGh", passengers: PAX, offer: { totalMinor: 1, currency: "CAD", slices: [] } } } }).success).toBe(false);
    const ok = ProposePayment.parse({ ...b, routes: { merchantApi: { provider: "duffel", reference: "off_0000AbCdEfGh", passengers: PAX }, merchantAccount: { account: "Uber" } } });
    expect(ok.routes.merchantAccount).toEqual({ account: "Uber", savedMethod: null });
    expect(ok.routes.merchantApi!.passengers).toEqual(PAX);
  });
});

describe("Auto mode and order references", () => {
  const b = { merchant: { name: "x" }, purpose: "p", amountMinor: 1, currency: "CAD", routes: R };
  it("`auto` is a strict boolean, false by default", () => {
    expect(ProposePayment.parse(b).auto).toBe(false);
    expect(ProposePayment.parse({ ...b, auto: true }).auto).toBe(true);
    for (const auto of ["true", "yes", 1, null]) expect(ProposePayment.safeParse({ ...b, auto }).success, String(auto)).toBe(false);
  });
  it("never takes a 3-7-7 order number for a card", () => {
    let seed = 7;
    const rnd = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    for (let i = 0; i < 3000; i++) {
      const ref = `${"1347"[rnd(4)]}${String(rnd(100)).padStart(2, "0")}-${String(rnd(10 ** 7)).padStart(7, "0")}-${String(rnd(10 ** 7)).padStart(7, "0")}`;
      expect(holdsCardNumber(ref), ref).toBe(false);
    }
  });
  it("keeps real order numbers and refuses card numbers as a reference", () => {
    for (const ref of ["QA-1793286745385", "113-1234567-1234567", "1793286745385", "RZPNX8", "4242 order 7",
      "403-1978347-8312021", "302-7829259-9612186", "701-4336118-2313655", "113-5391935-1003832"]) {
      expect(holdsCardNumber(ref), ref).toBe(false);
      expect(CompletePayment.safeParse({ reference: ref, amountMinor: 1 }).success, ref).toBe(true);
    }
    for (const card of ["4242424242424242", "4242 4242 4242 4242", "378282246310005", "5555-5555-5555-4444",
      "ord 4242 4242 4242 4242", "ord_4242424242424242", "4242424242424242 12"]) {
      expect(holdsCardNumber(card), card).toBe(true);
      expect(CompletePayment.safeParse({ reference: card, amountMinor: 1 }).success, card).toBe(false);
    }
    // the reference is optional (a merchant account order without an order number), but never blank
    expect(CompletePayment.safeParse({ amountMinor: 1 }).success).toBe(true);
    expect(CompletePayment.safeParse({ reference: "  ", amountMinor: 1 }).success).toBe(false);
  });
});

describe("routes", () => {
  const routes = [
    { kind: "merchant_account" as const, available: true, reason: null, label: "Your Uber account", detail: "card on file", params: { account: "Uber", savedMethod: null } },
    { kind: "network_token" as const, available: false, reason: "x", label: "Card network token", detail: null, params: { networkBusinessProfile: "profile_test_aaaaaaaaaaaa" } },
    { kind: "merchant_api" as const, available: true, reason: null, label: "Your Duffel balance", detail: null, params: { provider: "duffel" as const, reference: "off_0000AbCdEfGh", passengers: PAX } },
  ];
  it("orders by preference and preselects the first available", () => {
    expect(orderRoutes(routes).map((r) => r.kind)).toEqual(["network_token", "merchant_api", "merchant_account"]);
    expect(orderRoutes(routes, ["merchant_account", "network_token", "merchant_api"]).map((r) => r.kind)).toEqual(["merchant_account", "network_token", "merchant_api"]);
    expect(preferredRoute({ routes: orderRoutes(routes), route: null })?.kind).toBe("merchant_api");
    expect(preferredRoute({ routes, route: "network_token" })?.kind).toBe("network_token");
  });
  it("labels", () => {
    expect(routeOptionText(routes[1]!, { brand: "visa", last4: "4242", wallet: null })).toBe("Card network token · Visa ••4242");
    expect(routeOptionText(routes[0]!)).toBe("Your Uber account · card on file");
    expect(routeOptionText(routes[2]!)).toBe("Your Duffel balance");
    expect(verificationText({ verifiedBy: "hermes" })).toBe("Reported by Vixi");
    expect(paymentStatusText({ status: "succeeded", amountCapturedMinor: 1250, amountRefundedMinor: 0, currency: "CAD", failureReason: null, route: "merchant_account", merchant: { name: "Uber", domain: null } })).toMatch(/^Paid .*12\.50 at Uber$/);
    expect(paymentStatusText({ status: "authorized", amountCapturedMinor: 0, amountRefundedMinor: 0, currency: "CAD", failureReason: null, route: "network_token" })).toBe("Approved — waiting for the merchant");
  });
  it("Settings carries a full route order", () => {
    expect(RouteOrder.safeParse(["merchant_api", "network_token", "merchant_account"]).success).toBe(true);
    expect(RouteOrder.safeParse(["merchant_api", "merchant_api", "merchant_account"]).success).toBe(false);
    expect(RouteOrder.safeParse(["merchant_api"]).success).toBe(false);
  });
});

describe("upsertPayment", () => {
  it("keeps the newest version", () => {
    const p = { id: "a", updatedAt: "2026-10-16T00:00:02Z", status: "authorized" } as Payment;
    const older = { ...p, updatedAt: "2026-10-16T00:00:01Z", status: "proposed" } as Payment;
    expect(upsertPayment([p], older)[0]!.status).toBe("authorized");
    expect(upsertPayment([older], p)[0]!.status).toBe("authorized");
    expect(upsertPayment([], p)).toHaveLength(1);
  });
});

describe("spending limits", () => {
  const L = (perMinor: number, monthlyMinor: number, currency = "CAD") => ({ perMinor, monthlyMinor, currency });
  const MAX = 100_000_000;
  it("approval string is unchanged without a raise and binds the raise when present", () => {
    expect(paymentApprovalString("ab", 5, null)).toBe("pay:v3:ab:5");
    expect(paymentApprovalString("ab", 5, undefined)).toBe("pay:v3:ab:5");
    expect(paymentApprovalString("ab", 5, { perPurchaseMinor: 1000, monthlyMinor: 50000, currency: "cad" })).toBe("pay:v3:ab:5:limits:1000:50000:CAD");
    expect(paymentChallenge("ab", 5, { perPurchaseMinor: 1000, monthlyMinor: 50000, currency: "CAD" })).not.toBe(paymentChallenge("ab", 5));
  });
  it("fits → null", () => {
    expect(limitState(500, "CAD", L(500, 50000), 0, MAX)).toBeNull();
  });
  it("per purchase only", () => {
    expect(limitState(1000, "CAD", L(500, 50000), 0, MAX)).toEqual({
      kind: "per_purchase", currency: "CAD", perPurchaseMinor: 500, monthlyMinor: 50000, monthUsedMinor: 0,
      raiseTo: { perPurchaseMinor: 1000, monthlyMinor: 50000 },
    });
  });
  it("monthly only", () => {
    const s = limitState(500, "CAD", L(1000, 1200), 1000, MAX)!;
    expect(s.kind).toBe("monthly");
    expect(s.raiseTo).toEqual({ perPurchaseMinor: 1000, monthlyMinor: 1500 });
  });
  it("both, and the monthly raise is never below the per-purchase raise", () => {
    const s = limitState(2000, "CAD", L(500, 1000), 0, MAX)!;
    expect(s.kind).toBe("both");
    expect(s.raiseTo).toEqual({ perPurchaseMinor: 2000, monthlyMinor: 2000 });
    const t = limitState(2000, "CAD", L(500, 50000), 49000, MAX)!;
    expect(t.raiseTo!.monthlyMinor).toBeGreaterThanOrEqual(t.raiseTo!.perPurchaseMinor);
  });
  it("currency changed → no raise", () => {
    const s = limitState(1000, "CAD", L(500, 50000, "USD"), 0, MAX)!;
    expect(s.kind).toBe("currency");
    expect(s.raiseTo).toBeNull();
  });
  it("above the maximum → no raise", () => {
    expect(limitState(MAX + 1, "CAD", L(500, 50000), 0, MAX)!.raiseTo).toBeNull();
    expect(limitState(500, "CAD", L(1000, MAX), MAX, MAX)!.raiseTo).toBeNull();
  });
  it("rounds raises to whole cents for three-decimal currencies", () => {
    expect(limitState(1234, "KWD", L(1000, 100000, "KWD"), 0, MAX)!.raiseTo!.perPurchaseMinor).toBe(1240);
  });
});

describe("limitMinor", () => {
  it("reads stored limits exactly, and never throws on a limit the currency can't hold", () => {
    expect(limitMinor(12.5, "CAD")).toBe(1250);
    expect(limitMinor(1_000_000, "CAD")).toBe(100_000_000);
    expect(limitMinor(500, "JPY")).toBe(500);
    // 12.50 saved, then the currency changed to JPY/KRW: rounds down (stricter), instead of throwing a 500 everywhere.
    expect(limitMinor(12.5, "JPY")).toBe(12);
    expect(limitMinor(0.99, "KRW")).toBe(0);
    expect(limitMinor(Number.NaN, "CAD")).toBe(0);
    expect(limitState(13, "JPY", { perMinor: limitMinor(12.5, "JPY"), monthlyMinor: limitMinor(500.5, "JPY"), currency: "JPY" }, 0, limitMinor(1_000_000, "JPY")))
      .toMatchObject({ kind: "per_purchase", perPurchaseMinor: 12, raiseTo: { perPurchaseMinor: 13, monthlyMinor: 500 } });
  });
});
