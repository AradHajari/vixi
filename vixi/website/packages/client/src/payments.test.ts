import { describe, expect, it, vi } from "vitest";
import { paymentApprovalString, paymentHash, type Payment, type PaymentMethod, type PaymentRoute } from "@hermes/protocol";
import {
  approvePayment, canApprove, historyFilter, limitRaise, splitHistory, paymentsForSession, pendingElsewhere, pickDefaultMethod, pickDefaultRoute, PaymentApprovalError, secondsLeft, visibleRoutes,
} from "./payments";

const NOW = Date.parse("2026-10-16T12:00:00Z");
const ROUTES: PaymentRoute[] = [
  { kind: "network_token", available: true, reason: null, label: "Card network token", detail: null, params: { networkBusinessProfile: "profile_test_61TU90nIeGjU7NNVXA6TU90m7ISQWsBxpcx9lASWWXTk" } },
  { kind: "merchant_api", available: false, reason: "Connect Duffel first", label: "Your Duffel balance", detail: null, params: { provider: "duffel", reference: "off_0000AbCdEfGhIj", passengers: [{ givenName: "Ada", familyName: "Lovelace", bornOn: "1990-12-10" }] } },
  { kind: "merchant_account", available: true, reason: null, label: "Your Uber account", detail: "card on file", params: { account: "Uber", savedMethod: null } },
];
const pay = (o: Partial<Payment> = {}): Payment => ({
  id: "p1", sessionId: "s1", toolCallId: null, merchant: { name: "Uber", domain: "uber.com" }, purpose: "Ride", amountMinor: 2350, currency: "CAD",
  items: [], paymentMethodId: null, routes: ROUTES, route: null, reference: null, verifiedBy: null, refundable: false,
  expiresAt: "2026-10-16T12:10:00Z", status: "proposed", newMerchant: false,
  cap: { currency: "CAD", amountMinor: 2350, fxRate: null }, amountCapturedMinor: 0, amountRefundedMinor: 0, method: null, receiptUrl: null,
  failureReason: null, nextAction: null, approvedAt: null, approvedVia: null, createdAt: "2026-10-16T11:59:00Z", updatedAt: "2026-10-16T11:59:00Z", ...o,
});
const pm = (id: string, isDefault = false) => ({ id, isDefault } as PaymentMethod);

describe("approvePayment", () => {
  it("signs the hash bound to route + card and runs 3DS", async () => {
    const client = {
      approvePayment: vi.fn(async () => pay({ status: "requires_action", nextAction: { type: "use_stripe_sdk", hashedValue: "x" } })),
      syncPayment: vi.fn(async () => pay({ status: "authorized" })),
    };
    const prove = vi.fn(async (a: { approvalString: string; hash: string; ts: number }) => ({ kind: "device" as const, sig: `sig:${a.approvalString}` }));
    const handleNextAction = vi.fn(async () => ({ fake3ds: "complete" as const }));
    const r = await approvePayment({ client: client as never, userId: "u1", prove, handleNextAction, now: () => NOW }, pay(), { route: "network_token", paymentMethodId: "pm1" });
    expect(r.status).toBe("authorized");
    const hash = paymentHash(pay(), "u1", "network_token", "pm1");
    expect(prove.mock.calls[0]![0]).toMatchObject({ route: "network_token", paymentMethodId: "pm1", approvalString: paymentApprovalString(hash, NOW / 1000) });
    expect(client.approvePayment).toHaveBeenCalledWith("p1", { route: "network_token", paymentMethodId: "pm1", ts: NOW / 1000, proof: { kind: "device", sig: `sig:pay:v3:${hash}:${NOW / 1000}` } });
    expect(client.syncPayment).toHaveBeenCalledWith("p1", { fake3ds: "complete" });
  });
  it("binds a limit raise into the signed string and sends it", async () => {
    const client = { approvePayment: vi.fn(async () => pay({ status: "authorized", route: "merchant_account" })), syncPayment: vi.fn() };
    const prove = vi.fn(async (_args: { approvalString: string; raise: unknown }) => ({ kind: "device" as const, sig: "sig-sig-sig-sig" }));
    const raise = { perPurchaseMinor: 2350, monthlyMinor: 50000, currency: "CAD" };
    await approvePayment({ client: client as never, userId: "u1", prove, handleNextAction: async () => undefined, now: () => NOW }, pay(), { route: "merchant_account", paymentMethodId: null, raise });
    const hash = paymentHash(pay(), "u1", "merchant_account", null);
    expect(prove.mock.calls[0]![0]).toMatchObject({ raise, approvalString: `pay:v3:${hash}:${NOW / 1000}:limits:2350:50000:CAD` });
    expect(client.approvePayment).toHaveBeenCalledWith("p1", expect.objectContaining({ raise }));
  });
  it("onApproved runs once the server accepted (a raise is committed) even when 3-D Secure then fails", async () => {
    const client = {
      approvePayment: vi.fn(async () => pay({ status: "requires_action", nextAction: { type: "use_stripe_sdk", hashedValue: "x" } })),
      syncPayment: vi.fn(),
    };
    const prove = vi.fn(async () => ({ kind: "device" as const, sig: "sig-sig-sig-sig" }));
    const onApproved = vi.fn();
    const raise = { perPurchaseMinor: 2350, monthlyMinor: 50000, currency: "CAD" };
    const deps = { client: client as never, userId: "u1", prove, handleNextAction: async () => { throw new Error("bank step cancelled"); }, now: () => NOW };
    await expect(approvePayment(deps, pay(), { route: "network_token", paymentMethodId: "pm1", raise }, onApproved)).rejects.toThrow("bank step cancelled");
    expect(onApproved).toHaveBeenCalledTimes(1);
    expect(onApproved.mock.calls[0]![0]).toMatchObject({ status: "requires_action" });
    // Not called when the server refused the approval.
    const refused = vi.fn();
    const deps2 = { ...deps, client: { approvePayment: vi.fn(async () => { throw new Error("over_cap"); }) } as never };
    await expect(approvePayment(deps2, pay(), { route: "network_token", paymentMethodId: "pm1", raise }, refused)).rejects.toThrow("over_cap");
    expect(refused).not.toHaveBeenCalled();
  });
  it("merchant routes send no card", async () => {
    const client = { approvePayment: vi.fn(async () => pay({ status: "authorized", route: "merchant_account" })), syncPayment: vi.fn() };
    const prove = vi.fn(async () => ({ kind: "device" as const, sig: "sig-sig-sig-sig" }));
    await approvePayment({ client: client as never, userId: "u1", prove, handleNextAction: async () => undefined, now: () => NOW }, pay(), { route: "merchant_account", paymentMethodId: "pm1" });
    expect(client.approvePayment).toHaveBeenCalledWith("p1", expect.objectContaining({ route: "merchant_account", paymentMethodId: null }));
    expect(client.syncPayment).not.toHaveBeenCalled();
  });
  it("refuses expired, unavailable/missing route, missing card, and maps a cancelled prompt", async () => {
    const deps = { client: {} as never, userId: "u1", prove: async () => { throw new Error("NotAllowedError"); }, handleNextAction: async () => undefined, now: () => NOW };
    await expect(approvePayment(deps, pay({ expiresAt: "2026-10-16T11:00:00Z" }), { route: "network_token", paymentMethodId: "pm1" })).rejects.toMatchObject({ code: "expired" });
    await expect(approvePayment(deps, pay(), { route: "network_token", paymentMethodId: null })).rejects.toMatchObject({ code: "no_method" });
    await expect(approvePayment(deps, pay(), { route: "merchant_api", paymentMethodId: null })).rejects.toMatchObject({ code: "no_route" });
    await expect(approvePayment(deps, pay(), { route: null, paymentMethodId: null })).rejects.toMatchObject({ code: "no_route" });
    await expect(approvePayment(deps, pay(), { route: "network_token", paymentMethodId: "pm1" })).rejects.toBeInstanceOf(PaymentApprovalError);
  });
});

describe("helpers", () => {
  it("pickDefaultMethod", () => {
    expect(pickDefaultMethod([pm("a"), pm("b", true)])).toBe("b");
    expect(pickDefaultMethod([pm("a"), pm("b", true)], { paymentMethodId: "a" })).toBe("a");
    expect(pickDefaultMethod([])).toBeNull();
  });
  it("pickDefaultRoute + visibleRoutes", () => {
    expect(pickDefaultRoute(pay())).toBe("network_token");
    expect(pickDefaultRoute(pay({ routes: [ROUTES[1]!, ROUTES[2]!] }))).toBe("merchant_account");
    expect(pickDefaultRoute(pay({ route: "merchant_account" }))).toBe("merchant_account");
    expect(pickDefaultRoute(pay({ routes: [ROUTES[1]!] }))).toBeNull();
    expect(visibleRoutes(pay()).map((r) => r.kind)).toEqual(["network_token", "merchant_account"]);
  });
  it("session + elsewhere", () => {
    const all = [pay({ id: "a" }), pay({ id: "b", sessionId: "s2" }), pay({ id: "c", sessionId: "s2", status: "succeeded" })];
    expect(paymentsForSession(all, "s1").map((p) => p.id)).toEqual(["a"]);
    expect(pendingElsewhere(all, "s1", NOW).map((p) => p.id)).toEqual(["b"]);
    expect(secondsLeft(pay(), NOW)).toBe(600);
  });
});

describe("limits + history", () => {
  const over = { kind: "per_purchase" as const, currency: "CAD", perPurchaseMinor: 500, monthlyMinor: 50000, monthUsedMinor: 0, raiseTo: { perPurchaseMinor: 2350, monthlyMinor: 50000 } };
  it("limitRaise + canApprove", () => {
    expect(limitRaise(pay())).toBeNull();
    expect(limitRaise(pay({ overLimit: over }))).toEqual({ perPurchaseMinor: 2350, monthlyMinor: 50000, currency: "CAD" });
    expect(canApprove(pay())).toBe(true);
    expect(canApprove(pay({ overLimit: null }))).toBe(true);
    expect(canApprove(pay({ overLimit: over }))).toBe(true);
    expect(canApprove(pay({ overLimit: { ...over, kind: "currency", raiseTo: null } }))).toBe(false);
  });
  it("splitHistory puts waiting payments first, soonest expiry first", () => {
    const all = [
      pay({ id: "late", expiresAt: "2026-10-16T12:14:00Z" }), pay({ id: "paid", status: "succeeded", createdAt: "2026-10-16T11:00:00Z" }),
      pay({ id: "soon", expiresAt: "2026-10-16T12:01:00Z" }), pay({ id: "gone", expiresAt: "2026-10-16T11:30:00Z", createdAt: "2026-10-16T11:20:00Z" }),
    ];
    const { waiting, past } = splitHistory(all, NOW);
    expect(waiting.map((p) => p.id)).toEqual(["soon", "late"]);
    expect(past.map((p) => p.id)).toEqual(["gone", "paid"]);
  });
  it("historyFilter", () => {
    const at = (status: Payment["status"]) => ({ status, expiresAt: new Date(NOW + 60_000).toISOString() });
    expect(historyFilter(at("succeeded"), "paid", NOW)).toBe(true);
    expect(historyFilter(at("authorized"), "paid", NOW)).toBe(true);
    expect(historyFilter(at("declined"), "paid", NOW)).toBe(false);
    expect(historyFilter(at("expired"), "unpaid", NOW)).toBe(true);
    expect(historyFilter(at("refunded"), "unpaid", NOW)).toBe(false);
    expect(historyFilter(at("refunded"), "all", NOW)).toBe(true);
  });
  it("historyFilter: a request past its deadline counts as didn't go through before the server says expired", () => {
    const late = { status: "proposed" as const, expiresAt: new Date(NOW - 1000).toISOString() };
    expect(historyFilter(late, "unpaid", NOW)).toBe(true);
    expect(historyFilter(late, "paid", NOW)).toBe(false);
    expect(historyFilter({ ...late, status: "requires_action" as const }, "unpaid", NOW)).toBe(true);
    // Still open: in neither bucket (it is listed under Waiting for you).
    const open = { status: "proposed" as const, expiresAt: new Date(NOW + 1000).toISOString() };
    expect(historyFilter(open, "unpaid", NOW)).toBe(false);
  });
});
