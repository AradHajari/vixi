import { describe, expect, it } from "vitest";
import type { Payment } from "@hermes/client";
import type { UiMessage } from "@vixi/ui/lib/chat";
import { appCsp } from "./csp";
import { pickDefaultRoute, visibleRoutes } from "@hermes/client";
import { orderRoutes, routeOptionText, type PaymentRoute } from "@hermes/protocol";
import {
  brandName, countdown, liveStatus, moveRoute, noRouteText, parseRefund, passkeyErrorText, placePayments, refundMode,
  routeExplanation,
} from "@vixi/ui/lib/payments";

const NT: PaymentRoute = { kind: "network_token", available: true, reason: null, label: "Card network token", detail: "Visa ••4242", params: { networkBusinessProfile: "profile_test_mockseller0000" } };
const API: PaymentRoute = { kind: "merchant_api", available: true, reason: null, label: "Your Duffel balance", detail: "Flights via Duffel", params: { provider: "duffel", reference: "off_0000000000abc", passengers: [{ givenName: "Ada", familyName: "Lovelace", bornOn: "1990-12-10" }] } };
const ACCT: PaymentRoute = { kind: "merchant_account", available: true, reason: null, label: "Your Uber account", detail: "card on file", params: { account: "Uber", savedMethod: null } };

const pay = (id: string, over: Partial<Payment> = {}): Payment => ({
  id, sessionId: "s1", toolCallId: null, merchant: { name: "Test Coffee Co", domain: "test.example" }, purpose: "Coffee", amountMinor: 1475,
  currency: "CAD", items: [], paymentMethodId: null, routes: [NT, ACCT], route: null, reference: null, verifiedBy: null, refundable: false,
  expiresAt: new Date(Date.now() + 60_000).toISOString(), status: "proposed", newMerchant: true,
  cap: { currency: "CAD", amountMinor: 1475, fxRate: null }, amountCapturedMinor: 0, amountRefundedMinor: 0, method: null, receiptUrl: null,
  failureReason: null, nextAction: null, approvedAt: null, approvedVia: null, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), ...over,
});
const msg = (id: string, role: "user" | "assistant", tools: string[] = []): UiMessage => ({
  id, role, content: "", status: "done", tools: tools.map((name, i) => ({ id: `${id}${i}`, name, status: "done", args: null, preview: null, startedAt: null, endedAt: null, textOffset: 0 })),
});

describe("payment placement in the chat", () => {
  it("puts the k-th payment at the k-th request_payment step, the rest after the last message", () => {
    const ms = [msg("u1", "user"), msg("a1", "assistant", ["web_search", "request_payment"]), msg("u2", "user"), msg("a2", "assistant", ["request_payment"])];
    const r = placePayments(ms, [pay("p1"), pay("p2"), pay("p3")]);
    expect(r.at.get("a1")!.map((p) => p.id)).toEqual(["p1"]);
    expect(r.at.get("a2")!.map((p) => p.id)).toEqual(["p2"]);
    expect(r.trailing.map((p) => p.id)).toEqual(["p3"]);
    expect(placePayments([msg("u1", "user")], [pay("p1")]).trailing).toHaveLength(1);
    expect(placePayments(ms, []).at.size).toBe(0);
  });
});

describe("payment helpers", () => {
  it("live status expires proposals at their deadline; countdown", () => {
    const now = Date.now();
    expect(liveStatus(pay("a"), now)).toBe("proposed");
    expect(liveStatus(pay("a", { expiresAt: new Date(now - 1).toISOString() }), now)).toBe("expired");
    expect(liveStatus(pay("a", { status: "succeeded", expiresAt: new Date(now - 1).toISOString() }), now)).toBe("succeeded");
    expect(countdown({ expiresAt: new Date(now + 125_400).toISOString() }, now)).toBe("2:05");
    expect(countdown({ expiresAt: new Date(now - 5).toISOString() }, now)).toBe("0:00");
  });
  it("parses refund amounts exactly, within range", () => {
    expect(parseRefund("4.75", "CAD", 1475)).toBe(475);
    expect(parseRefund("$1,000.5", "CAD", 200_000)).toBe(100_050);
    expect(parseRefund("14.76", "CAD", 1475)).toBeNull();
    expect(parseRefund("0", "CAD", 1475)).toBeNull();
    expect(parseRefund("1.234", "CAD", 1475)).toBeNull();
    expect(parseRefund("", "CAD", 1475)).toBeNull();
    expect(parseRefund("500", "JPY", 1000)).toBe(500);
  });
  it("passkey errors are plain language", () => {
    expect(passkeyErrorText({ name: "NotAllowedError", message: "The operation either timed out or was not allowed. See: https://www.w3.org/TR/webauthn-2/" }, "approve")).toMatch(/cancelled or timed out/);
    expect(passkeyErrorText({ name: "InvalidStateError" }, "create")).toMatch(/already has a passkey/);
    expect(passkeyErrorText(new Error("x"), "create")).toBe("We couldn’t create a passkey. Please try again.");
    expect(brandName("amex")).toBe("American Express");
    expect(brandName("visa")).toBe("Visa");
  });
});

describe("payment routes", () => {
  it("shows available routes only, preselects the first available in preference order", () => {
    const p = pay("a", { routes: orderRoutes([ACCT, { ...API, available: false, reason: "Connect Duffel in Connections to pay from your Duffel balance." }, NT], ["merchant_api", "merchant_account", "network_token"]) });
    expect(p.routes.map((r) => r.kind)).toEqual(["merchant_api", "merchant_account", "network_token"]);
    expect(visibleRoutes(p).map((r) => r.kind)).toEqual(["merchant_account", "network_token"]);
    expect(pickDefaultRoute(p)).toBe("merchant_account");
    expect(pickDefaultRoute({ ...p, route: "network_token" })).toBe("network_token");
    expect(noRouteText(p)).toBeNull();
  });
  it("option labels and one-line explanations per route", () => {
    expect(routeOptionText(NT, { brand: "visa", last4: "4242", wallet: null })).toBe("Card network token · Visa ••4242");
    expect(routeOptionText(API)).toBe("Your Duffel balance · Flights via Duffel");
    expect(routeOptionText(ACCT)).toBe("Your Uber account · card on file");
    const p = pay("a");
    expect(routeExplanation(NT, p)).toBe("Stripe shares a one-time token for at most $14.75 with Test Coffee Co; your card number isn’t shared.");
    expect(routeExplanation(API, p)).toBe("Paid from your Duffel balance; Vixi books exactly this offer.");
    expect(routeExplanation(ACCT, p)).toBe("Vixi orders in your Uber account; it’s paid with your card on file there.");
  });
  it("no available route: a clear message with the reasons", () => {
    const p = pay("a", { routes: [{ ...API, available: false, reason: "Connect Duffel in Connections to pay from your Duffel balance." }] });
    expect(visibleRoutes(p)).toEqual([]);
    expect(pickDefaultRoute(p)).toBeNull();
    expect(noRouteText(p)).toBe("There’s no way to pay this merchant right now. Connect Duffel in Connections to pay from your Duffel balance. Ask Vixi to find another option.");
  });
  it("moves a route up or down in the preference order", () => {
    const o = ["network_token", "merchant_api", "merchant_account"] as const;
    expect(moveRoute(o, "network_token", 1)).toEqual(["merchant_api", "network_token", "merchant_account"]);
    expect(moveRoute(o, "merchant_account", -1)).toEqual(["network_token", "merchant_account", "merchant_api"]);
    expect(moveRoute(o, "network_token", -1)).toEqual([...o]);
    expect(moveRoute(o, "merchant_account", 1)).toEqual([...o]);
  });
  it("refunds: Hermes refunds only refundable (pre-v3) payments; routed ones go through the merchant", () => {
    expect(refundMode(pay("a", { status: "succeeded", route: "merchant_account" }))).toBe("merchant");
    expect(refundMode(pay("a", { status: "succeeded", route: "network_token" }))).toBe("merchant");
    expect(refundMode(pay("a", { status: "succeeded", route: null, refundable: true }))).toBe("refund");
    expect(refundMode(pay("a", { status: "partially_refunded", route: null, refundable: true }))).toBe("refund");
    expect(refundMode(pay("a", { status: "authorized", route: "merchant_api" }))).toBeNull();
    expect(refundMode(pay("a", { status: "refunded", route: null, refundable: true }))).toBeNull();
  });
});

describe("app CSP", () => {
  it("allows the runtime API/edge and exactly Stripe's documented hosts", () => {
    const c = appCsp({ nonce: "abc", apiUrl: "https://api.example.com/x", edgeUrl: "https://edge.example.com", scriptHashes: ["'sha256-x'"] });
    const d = Object.fromEntries(c.split("; ").map((x) => { const [k, ...v] = x.split(" "); return [k, v]; }));
    expect(d["script-src"]).toEqual(["'self'", "'nonce-abc'", "'strict-dynamic'", "'wasm-unsafe-eval'", "'sha256-x'", "https://js.stripe.com", "https://*.js.stripe.com"]);
    expect(d["frame-src"]).toEqual(expect.arrayContaining(["https://js.stripe.com", "https://*.js.stripe.com", "https://hooks.stripe.com"]));
    expect(d["connect-src"]).toEqual(["'self'", "https://api.example.com", "https://edge.example.com", "wss://edge.example.com", "https://api.stripe.com", "http://127.0.0.1:*", "http://localhost:*"]);
    expect(d["frame-src"]).toEqual(["https://js.stripe.com", "https://*.js.stripe.com", "https://hooks.stripe.com", "https://www.youtube-nocookie.com"]);
    expect(c).not.toMatch(/link\.com/);
    expect(d["frame-ancestors"]).toEqual(["'none'"]);
    expect(d["object-src"]).toEqual(["'none'"]);
    // Chat files: authenticated blob: URLs for images and inline audio/video players.
    expect(d["img-src"]).toEqual(expect.arrayContaining(["blob:", "data:"]));
    // ...and shared-file previews straight from our own edge (/s/<token>), nothing else.
    expect(d["media-src"]).toEqual(["'self'", "blob:", "https://edge.example.com"]);
    expect(d["img-src"]).toContain("https://edge.example.com");
    expect(c).not.toMatch(/'unsafe-eval'/); // 'wasm-unsafe-eval' (PDF.js image decoders) compiles WebAssembly only
    expect(appCsp({ nonce: "n", apiUrl: null, edgeUrl: null, scriptHashes: [], dev: true })).toMatch(/'unsafe-eval'.*connect-src 'self' https: wss:/);
  });
  it("never allows remote images by scheme, even in the workspace (zero-click exfiltration)", () => {
    for (const workspace of [false, true]) {
      const d = Object.fromEntries(appCsp({ nonce: "n", apiUrl: null, edgeUrl: null, scriptHashes: [], workspace }).split("; ").map((x) => { const [k, ...v] = x.split(" "); return [k, v]; }));
      expect(d["img-src"]).not.toContain("https:");
      expect(d["img-src"]).not.toContain("http:");
      expect(d["img-src"]).not.toContain("*");
      expect(d["img-src"]).toEqual(["'self'", "data:", "blob:", "https://*.stripe.com", "https://tavix.dev", "https://*.tavix.dev"]);
    }
  });
  it("adds sandboxed https frames only for the workspace", () => {
    const parse = (c: string) => Object.fromEntries(c.split("; ").map((x) => { const [k, ...v] = x.split(" "); return [k, v]; }));
    const w = parse(appCsp({ nonce: "n", apiUrl: null, edgeUrl: null, scriptHashes: [], workspace: true }));
    expect(w["frame-src"]).toContain("https:");
    expect(w["script-src"]).not.toContain("https:");
    expect(w["frame-ancestors"]).toEqual(["'none'"]);
  });
});
