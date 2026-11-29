// Payments v2 contract (docs/PAYMENTS.md). Money is integer minor units + ISO-4217 currency everywhere.
import { sha256 } from "@noble/hashes/sha256";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils";
import { z } from "zod";
import { holdsCardNumber } from "./dlp.ts";

export const PAYMENT_STATUSES = [
  "proposed", "processing", "requires_action", "authorized", "succeeded", "partially_refunded", "refunded",
  "declined", "expired", "failed", "canceled",
] as const;
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];

/** Statuses whose amount counts against spend caps (net of refunds). */
export const COMMITTED_STATUSES: readonly PaymentStatus[] = ["processing", "requires_action", "authorized", "succeeded", "partially_refunded"];
/** No further transitions except refunds on succeeded/partially_refunded. */
export const TERMINAL_STATUSES: readonly PaymentStatus[] = ["declined", "expired", "failed", "canceled", "succeeded", "partially_refunded", "refunded"];
/** Approved but not completed by the merchant: the user may still cancel (POST /v1/payments/:id/cancel). */
export const USER_CANCELABLE_STATUSES: readonly PaymentStatus[] = ["authorized", "processing"];
/** The user still has to act (approve, or finish 3-D Secure). */
export const AWAITING_USER_STATUSES: readonly PaymentStatus[] = ["proposed", "requires_action"];

export const PAYMENT_TTL_MS = 15 * 60_000;
export const PAYMENT_SIG_SKEW_S = 120;

// ISO-4217 minor-unit exponents that differ from 2 (Stripe's list of zero/three-decimal currencies).
const ZERO_DECIMAL = new Set(["BIF", "CLP", "DJF", "GNF", "JPY", "KMF", "KRW", "MGA", "PYG", "RWF", "UGX", "VND", "VUV", "XAF", "XOF", "XPF"]);
const THREE_DECIMAL = new Set(["BHD", "JOD", "KWD", "OMR", "TND"]);

export const Currency = z.string().regex(/^[A-Za-z]{3}$/, "ISO-4217 code").transform((s) => s.toUpperCase());

export function currencyExponent(currency: string): number {
  const c = currency.toUpperCase();
  return ZERO_DECIMAL.has(c) ? 0 : THREE_DECIMAL.has(c) ? 3 : 2;
}

/** "12.34" / 12.34 → 1234 (exact decimal parsing, no float math). Throws on too many decimals or bad input. */
export function toMinor(major: string | number, currency: string): number {
  const exp = currencyExponent(currency);
  const s = typeof major === "number" ? (Number.isFinite(major) ? major.toFixed(Math.max(exp, decimals(major))) : "x") : major.trim();
  const m = /^(\d{1,12})(?:\.(\d+))?$/.exec(s);
  if (!m) throw new Error(`Invalid amount: ${String(major)}`);
  const frac = (m[2] ?? "").replace(/0+$/, "");
  if (frac.length > exp) throw new Error(`${currency.toUpperCase()} allows at most ${exp} decimals`);
  return Number(m[1]) * 10 ** exp + (frac ? Number(frac.padEnd(exp, "0")) : 0);
}
function decimals(n: number): number {
  const s = String(n);
  if (s.includes("e-")) return 20;
  return s.includes(".") ? s.split(".")[1]!.length : 0;
}

/** A stored spending limit (major units) → minor units. Never throws: a limit with more decimals than the currency
 *  allows (e.g. 12.50 saved, then the currency changed to JPY) rounds down, and anything unreadable counts as 0, so a
 *  limit can only ever be read as stricter, never looser. */
export function limitMinor(major: number, currency: string): number {
  try { return toMinor(String(major), currency); } catch { /* fall through */ }
  const v = Math.floor(major * 10 ** currencyExponent(currency) + 1e-6);
  return Number.isFinite(v) && v > 0 ? v : 0;
}

/** 1234, "CAD" → "12.34" */
export function fromMinor(amountMinor: number, currency: string): string {
  const exp = currencyExponent(currency);
  if (exp === 0) return String(amountMinor);
  const neg = amountMinor < 0; const a = Math.abs(amountMinor);
  const s = String(a).padStart(exp + 1, "0");
  return `${neg ? "-" : ""}${s.slice(0, -exp)}.${s.slice(-exp)}`;
}

export function formatMoney(amountMinor: number, currency: string, locale = "en-CA"): string {
  const exp = currencyExponent(currency);
  try {
    return new Intl.NumberFormat(locale, { style: "currency", currency: currency.toUpperCase(), minimumFractionDigits: exp, maximumFractionDigits: exp })
      .format(amountMinor / 10 ** exp);
  } catch {
    return `${fromMinor(amountMinor, currency)} ${currency.toUpperCase()}`;
  }
}

export const PaymentItem = z.object({
  name: z.string().trim().min(1).max(200),
  quantity: z.number().int().positive().max(1000).default(1),
  unitAmountMinor: z.number().int().nonnegative().max(1e11).nullable().default(null),
});
export type PaymentItem = z.infer<typeof PaymentItem>;

export const PaymentMerchant = z.object({
  name: z.string().trim().min(1).max(120),
  domain: z.string().trim().toLowerCase().max(253)
    .regex(/^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/, "a bare domain like uber.com")
    .nullable().default(null),
});
export type PaymentMerchant = z.infer<typeof PaymentMerchant>;

// ------------------------------------------------------------------ routes (v3, docs/PAYMENTS.md "Payment routes")

/** How a purchase is paid. Hermes' own Stripe account never charges for purchases (it only bills Hermes plans). */
export const ROUTE_KINDS = ["network_token", "merchant_api", "merchant_account"] as const;
export type RouteKind = (typeof ROUTE_KINDS)[number];
/** Default preference (Settings.paymentRoutes reorders it). */
export const DEFAULT_ROUTE_ORDER: readonly RouteKind[] = ROUTE_KINDS;
export const RouteKindSchema = z.enum(ROUTE_KINDS);
/** A full ordering of every route kind, each exactly once. */
export const RouteOrder = z.array(RouteKindSchema).length(ROUTE_KINDS.length)
  .refine((a) => new Set(a).size === a.length, "each route exactly once");

const NetworkTokenRoute = z.object({
  /** The seller's Stripe network business profile (ACP seller), e.g. "profile_61…" / "profile_test_61…". */
  networkBusinessProfile: z.string().trim().regex(/^profile_(?:test_)?[A-Za-z0-9]{10,100}$/, "a Stripe network business profile id"),
}).strict();
/** A passenger to book on the Duffel route, as approved: the order must be for exactly these people. */
export const DuffelPassenger = z.object({
  givenName: z.string().trim().min(1).max(100),
  familyName: z.string().trim().min(1).max(100),
  bornOn: z.string().trim().regex(/^(19|20)\d\d-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/, "a date YYYY-MM-DD"),
}).strict();
export type DuffelPassenger = z.infer<typeof DuffelPassenger>;
const MerchantApiRoute = z.object({
  provider: z.literal("duffel"),
  /** The offer the user approves (Duffel offer id). */
  reference: z.string().trim().regex(/^off_[A-Za-z0-9]{10,64}$/, "a Duffel offer id (off_…)"),
  /** Who flies (one per passenger of the offer). Bound into the approval hash and shown on the payment card. */
  passengers: z.array(DuffelPassenger).min(1).max(9),
}).strict();

/** One flight of a slice, as Duffel reported it for the offer (times are the airport's local time). */
export interface DuffelSegment { origin: string; destination: string; departingAt: string; arrivingAt: string; carrier: string; flightNumber: string }
export interface DuffelSlice { origin: string; destination: string; segments: DuffelSegment[] }
/** What control verified with Duffel at proposal (GET /air/offers/:id with the user's own token). Set by control only;
 *  part of the route params, so it is inside the approval hash and the order is checked against it on completion. */
export interface DuffelOfferSummary { totalMinor: number; currency: string; slices: DuffelSlice[] }
const MerchantAccountRoute = z.object({
  /** Where Hermes places the order, e.g. "Uber" or "uber.com". */
  account: z.string().trim().min(1).max(120),
  /** The saved method at the merchant, as the merchant shows it, e.g. "Visa ••1234". */
  savedMethod: z.string().trim().min(1).max(60).nullable().default(null),
}).strict();

export const ProposeRoutes = z.object({
  networkToken: NetworkTokenRoute.optional(),
  merchantApi: MerchantApiRoute.optional(),
  merchantAccount: MerchantAccountRoute.optional(),
}).strict().refine((r) => !!(r.networkToken || r.merchantApi || r.merchantAccount), "at least one route is required");
export type ProposeRoutes = z.infer<typeof ProposeRoutes>;

export type NetworkTokenParams = z.infer<typeof NetworkTokenRoute>;
/** `offer` is null when Duffel couldn't be asked at proposal (the route is then unavailable). */
export type MerchantApiParams = z.infer<typeof MerchantApiRoute> & { offer?: DuffelOfferSummary | null };
export type MerchantAccountParams = z.infer<typeof MerchantAccountRoute>;
export type RouteParams = NetworkTokenParams | MerchantApiParams | MerchantAccountParams;

/** One way to pay this payment, in the user's preference order. `params` are bound into the approval hash. */
export interface PaymentRoute {
  kind: RouteKind;
  available: boolean;
  /** Why it can't be used right now (unavailable routes are hidden in the UI). */
  reason: string | null;
  /** "Card network token", "Your Duffel balance", "Your Uber account". */
  label: string;
  /** Secondary line, e.g. "card on file · Visa ••1234". */
  detail: string | null;
  params: RouteParams;
}

export const ROUTE_PROPOSE_KEY: Record<RouteKind, keyof ProposeRoutes> = {
  network_token: "networkToken", merchant_api: "merchantApi", merchant_account: "merchantAccount",
};

/** What the instance reports when a merchant route completed (instance → control). The order reference is optional
 *  for the merchant-account route only (a merchant that shows no order number); control requires it on the others. */
export const CompletePayment = z.object({
  reference: z.string().trim().min(1).max(200).regex(/^[^\u0000-\u001f\u007f]+$/, "printable text")
    .refine((v) => !holdsCardNumber(v), "the merchant's order number, not a card number").optional(),
  amountMinor: z.number().int().positive().max(1e11),
  receiptUrl: z.string().trim().max(1000).regex(/^https:\/\/[^\s"'<>]+$/, "an https URL").nullable().optional(),
}).strict();
export type CompletePayment = z.infer<typeof CompletePayment>;

/** What the instance (model tool) may propose. */
export const ProposePayment = z.object({
  merchant: PaymentMerchant,
  purpose: z.string().trim().min(1).max(300),
  amountMinor: z.number().int().positive().max(1e11),
  currency: Currency,
  items: z.array(PaymentItem).max(50).default([]),
  sessionId: z.string().max(200).nullable().default(null),
  toolCallId: z.string().max(200).nullable().default(null),
  routes: ProposeRoutes,
  /** From an Auto chat: control approves it itself when Settings → Auto mode allows payments and it fits the caps
   *  (docs/AUTO-MODE.md). Never trusted alone. */
  auto: z.boolean().default(false),
});
export type ProposePayment = z.infer<typeof ProposePayment>;

export type Wallet = "apple_pay" | "google_pay" | "link" | null;

export interface PaymentMethod {
  id: string; brand: string; last4: string; expMonth: number | null; expYear: number | null;
  wallet: Wallet; label: string; isDefault: boolean; createdAt: string;
  /** Whether this card can still start a free trial (no trial claimed with it by another account). Missing on older servers. */
  trialAvailable?: boolean;
}

export interface PaymentMethodSummary { brand: string; last4: string; wallet: Wallet }

export interface Payment {
  id: string;
  sessionId: string | null;
  toolCallId: string | null;
  merchant: PaymentMerchant;
  purpose: string;
  amountMinor: number;
  currency: string;
  items: PaymentItem[];
  /** Saved card for the network_token route (chosen at approval); null for the other routes. */
  paymentMethodId: string | null;
  /** Every route offered for this payment, in the user's preference order (first available = preselected). */
  routes: PaymentRoute[];
  /** The route the user approved; null before approval (and on pre-v3 payments charged by Hermes). */
  route: RouteKind | null;
  /** The merchant's order / booking reference once completed. */
  reference: string | null;
  /** Who confirmed the completed purchase: Stripe (token used by the seller), Duffel (order verified), or Hermes' own report. */
  verifiedBy: "stripe" | "duffel" | "hermes" | null;
  /** Hermes can refund it itself (only pre-v3 payments Hermes charged); otherwise the merchant refunds. */
  refundable: boolean;
  expiresAt: string;
  status: PaymentStatus;
  newMerchant: boolean;
  cap: { currency: string; amountMinor: number; fxRate: number | null };
  amountCapturedMinor: number;
  amountRefundedMinor: number;
  method: PaymentMethodSummary | null;
  receiptUrl: string | null;
  failureReason: string | null;
  /** User clients only, never the instance. network_token: `hashedValue` for stripe.handleNextAction({hashedValue});
   *  pre-v3 payments: `clientSecret`. */
  nextAction: { type: "use_stripe_sdk"; clientSecret?: string; hashedValue?: string } | null;
  approvedAt: string | null;
  approvedVia: "passkey" | "device" | "auto" | null;
  createdAt: string;
  updatedAt: string;
  /** User clients only, proposed payments only (computed by the server): why approving would fail on the user's spending
   *  limits, and the smallest limits that would let it through (`raiseTo` null when none can, e.g. above the maximum or
   *  after the limit currency changed). null/absent = within limits. Older servers omit it. */
  overLimit?: OverLimit | null;
}

export interface OverLimit {
  kind: "per_purchase" | "monthly" | "both" | "currency";
  /** The limit currency (= cap.currency of the payment). */
  currency: string;
  /** Current per-purchase limit (minor units of `currency`). */
  perPurchaseMinor: number;
  /** Current monthly limit. */
  monthlyMinor: number;
  /** Committed this month, excluding this payment. */
  monthUsedMinor: number;
  raiseTo: { perPurchaseMinor: number; monthlyMinor: number } | null;
}

/** Spending limits the user raises as part of a signed approval ("Raise limit and approve"). Minor units of `currency`. */
export interface LimitRaise { perPurchaseMinor: number; monthlyMinor: number; currency: string }

/** Highest spending limit (major units) a user can set. */
export const SPEND_LIMIT_MAX = 1_000_000;

/** The limit state of a payment whose cap-currency amount is `capAmountMinor`. `limits` are the user's current limits in
 *  minor units of `limits.currency`; `usedMinor` is this month's committed spend excluding this payment; `maxMinor` the
 *  highest limit allowed. Returns null when it fits. Shared by control and the mock API so the numbers never drift.
 *  Raised limits are rounded up to whole cents (the Settings granularity, matters for three-decimal currencies). */
export function limitState(
  capAmountMinor: number, capCurrency: string, limits: { perMinor: number; monthlyMinor: number; currency: string }, usedMinor: number,
  maxMinor: number,
): OverLimit | null {
  const currency = capCurrency.toUpperCase();
  const per = limits.perMinor;
  const monthly = limits.monthlyMinor;
  const base = { currency, perPurchaseMinor: per, monthlyMinor: monthly, monthUsedMinor: usedMinor };
  if (limits.currency.toUpperCase() !== currency) return { kind: "currency", ...base, raiseTo: null };
  const overPer = capAmountMinor > per;
  const overMonth = usedMinor + capAmountMinor > monthly;
  if (!overPer && !overMonth) return null;
  const step = 10 ** Math.max(0, currencyExponent(currency) - 2);
  const up = (m: number) => Math.ceil(m / step) * step;
  const perTo = up(Math.max(per, capAmountMinor));
  const monthTo = up(Math.max(monthly, usedMinor + capAmountMinor, perTo));
  const raiseTo = perTo > maxMinor || monthTo > maxMinor ? null : { perPurchaseMinor: perTo, monthlyMinor: monthTo };
  return { kind: overPer && overMonth ? "both" : overPer ? "per_purchase" : "monthly", ...base, raiseTo };
}
/** What the instance sees: no client secrets, no processor method ids. `credential` (the Shared Payment Token to hand
 *  to the seller's checkout API) only for an approved network_token payment; the instance never shows it to the model. */
export type InstancePayment = Omit<Payment, "nextAction" | "paymentMethodId" | "overLimit"> & {
  credential?: { type: "shared_payment_token"; id: string };
};

export interface PaymentsConfig {
  processor: "stripe" | "fake" | null; publishableKey: string | null; country: string;
  /** Test keys / fake processor: no real cards or money. Missing on older servers (see paymentsTestMode). */
  testMode?: boolean;
}

export type PaymentProof =
  | { kind: "passkey"; response: unknown }
  | { kind: "device"; sig: string };

export interface ApprovePaymentBody {
  route: RouteKind; paymentMethodId: string | null; ts: number; proof: PaymentProof;
  /** Raise the spending limits to these values as part of this approval (bound into the signed approval string). */
  raise?: LimitRaise | null;
}

/** Deterministic JSON: object keys sorted, no whitespace. */
export function canonicalJson(v: unknown): string {
  if (v === null || typeof v !== "object") return JSON.stringify(v ?? null);
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(",")}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o).filter((k) => o[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`).join(",")}}`;
}

export interface HashablePayment {
  id: string; merchant: PaymentMerchant; purpose: string; amountMinor: number; currency: string;
  items: PaymentItem[]; expiresAt: string; routes: Array<Pick<PaymentRoute, "kind" | "params">>;
}

/** SHA-256 (hex) over everything the user approves: merchant, items, amount, currency, expiry, the route and its
 *  details, and (network_token only) the saved card. Throws when `route` isn't offered for this payment. */
export function paymentHash(p: HashablePayment, userId: string, route: RouteKind, paymentMethodId: string | null): string {
  const r = p.routes.find((x) => x.kind === route);
  if (!r) throw new Error(`Route ${route} is not offered for this payment`);
  const body = {
    v: 3, id: p.id, userId,
    merchant: { name: p.merchant.name, domain: p.merchant.domain ?? null },
    purpose: p.purpose, amountMinor: p.amountMinor, currency: p.currency.toUpperCase(),
    items: p.items.map((i) => ({ name: i.name, quantity: i.quantity, unitAmountMinor: i.unitAmountMinor ?? null })),
    route: { ...r.params, kind: route },
    paymentMethodId: route === "network_token" ? paymentMethodId : null,
    expiresAt: new Date(p.expiresAt).toISOString(),
  };
  return bytesToHex(sha256(utf8ToBytes(canonicalJson(body))));
}

/** The exact string a device payment key signs, and whose SHA-256 is the WebAuthn challenge. With a limit raise the new
 *  limits are appended (`:limits:<per>:<monthly>:<CUR>`), so the server can raise exactly what the user saw; without one
 *  it is the unchanged v3 string. */
export function paymentApprovalString(hash: string, ts: number, raise?: LimitRaise | null): string {
  const base = `pay:v3:${hash}:${ts}`;
  return raise ? `${base}:limits:${raise.perPurchaseMinor}:${raise.monthlyMinor}:${raise.currency.toUpperCase()}` : base;
}

/** base64url(sha256(approval string)): the WebAuthn challenge for a passkey approval. */
export function paymentChallenge(hash: string, ts: number, raise?: LimitRaise | null): string {
  return base64url(sha256(utf8ToBytes(paymentApprovalString(hash, ts, raise))));
}

export function base64url(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  const b64 = typeof btoa === "function" ? btoa(s) : Buffer.from(bytes).toString("base64");
  return b64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function isAwaitingUser(p: Pick<Payment, "status" | "expiresAt">, now = Date.now()): boolean {
  return AWAITING_USER_STATUSES.includes(p.status) && Date.parse(p.expiresAt) > now;
}

export function methodLabel(m: PaymentMethodSummary | null | undefined): string {
  if (!m) return "No payment method";
  const brand = m.brand ? m.brand[0]!.toUpperCase() + m.brand.slice(1) : "Card";
  const wallet = m.wallet === "apple_pay" ? " (Apple Pay)" : m.wallet === "google_pay" ? " (Google Pay)" : m.wallet === "link" ? " (Link)" : "";
  return `${brand} ••${m.last4}${wallet}`;
}

/** Route option label ("Card network token · Visa ••4242", "Your Duffel balance", "Your Uber account · card on file"). */
export function routeOptionText(r: Pick<PaymentRoute, "kind" | "label" | "detail">, method?: PaymentMethodSummary | null): string {
  if (r.kind === "network_token") return method ? `${r.label} · ${methodLabel(method)}` : r.label;
  return r.detail ? `${r.label} · ${r.detail}` : r.label;
}

/** "YVR → SEA · AC 8095 · 2026-11-12 10:20" (connections: "YVR → SEA via YYC · AC 1, AC 2 · …"). */
export function duffelSliceText(s: DuffelSlice): string {
  const via = s.segments.slice(0, -1).map((x) => x.destination);
  const flights = s.segments.map((x) => `${x.carrier} ${x.flightNumber}`.trim()).join(", ");
  const dep = s.segments[0]?.departingAt ?? "";
  const when = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(dep) ? `${dep.slice(0, 10)} ${dep.slice(11, 16)}` : dep;
  return [`${s.origin} → ${s.destination}${via.length ? ` via ${via.join(", ")}` : ""}`, flights, when].filter(Boolean).join(" · ");
}

/** The Duffel route's params when offered (passengers + verified flights), else null. */
export function duffelDetails(p: Pick<Payment, "routes">): MerchantApiParams | null {
  const r = p.routes.find((x) => x.kind === "merchant_api");
  return r ? (r.params as MerchantApiParams) : null;
}

/** The route to preselect: the approved one, else the first available (routes are in preference order). */
export function preferredRoute(p: Pick<Payment, "routes" | "route">): PaymentRoute | null {
  if (p.route) return p.routes.find((r) => r.kind === p.route) ?? null;
  return p.routes.find((r) => r.available) ?? null;
}

/** Sorts routes by a preference order (kinds missing from `order` go last; stable). */
export function orderRoutes<T extends { kind: RouteKind }>(routes: T[], order: readonly RouteKind[] = DEFAULT_ROUTE_ORDER): T[] {
  const rank = (k: RouteKind) => { const i = order.indexOf(k); return i < 0 ? 99 : i; };
  return routes.map((r, i) => ({ r, i })).sort((a, b) => rank(a.r.kind) - rank(b.r.kind) || a.i - b.i).map((x) => x.r);
}

/** Names + explanations for Settings → Payments (route preference). */
export const ROUTE_NAMES: Record<RouteKind, { title: string; description: string }> = {
  network_token: { title: "Vixi saved card", description: "Your saved card, shared with the merchant as a one-time token limited to the approved amount." },
  merchant_api: { title: "Merchant API balance", description: "Paid from your own balance through a connected merchant API, like your Duffel balance for flights." },
  merchant_account: { title: "The merchant’s own saved card on its site", description: "Only when the merchant has no Vixi route: after you approve, Vixi checks out in your browser with the card the merchant has saved, and stops if the item or price differs." },
};

/** "Reported by Vixi" / "Verified with Duffel" / "Confirmed by Stripe" for a completed routed payment. */
export function verificationText(p: Pick<Payment, "verifiedBy">): string | null {
  return p.verifiedBy === "hermes" ? "Reported by Vixi" : p.verifiedBy === "duffel" ? "Verified with Duffel" : p.verifiedBy === "stripe" ? "Confirmed by Stripe" : null;
}

/** Human status line shared by web + mobile. */
export function paymentStatusText(p: Pick<Payment, "status" | "amountCapturedMinor" | "amountRefundedMinor" | "currency" | "failureReason"> & Partial<Pick<Payment, "route" | "merchant">>): string {
  const routed = !!p.route;
  switch (p.status) {
    case "proposed": return "Waiting for your approval";
    case "processing": return "Processing…";
    case "requires_action": return "Confirm with your bank";
    case "authorized": return routed ? "Approved — waiting for the merchant" : "Approved — completing purchase";
    case "succeeded": return routed && p.merchant
      ? `Paid ${formatMoney(p.amountCapturedMinor, p.currency)} at ${p.merchant.name}`
      : `Paid ${formatMoney(p.amountCapturedMinor, p.currency)}`;
    case "partially_refunded": return `Refunded ${formatMoney(p.amountRefundedMinor, p.currency)}`;
    case "refunded": return "Refunded";
    case "declined": return "Declined";
    case "expired": return "Expired";
    case "canceled": return "Canceled — not charged";
    case "failed": return p.failureReason ? `Failed: ${p.failureReason}` : "Payment failed";
  }
}

/** Merge a payment update into a list keyed by id (WS events can arrive out of order: keep the newest updatedAt). */
export function upsertPayment(list: Payment[], p: Payment): Payment[] {
  const i = list.findIndex((x) => x.id === p.id);
  if (i < 0) return [p, ...list];
  if (Date.parse(list[i]!.updatedAt) > Date.parse(p.updatedAt)) return list;
  const next = list.slice(); next[i] = p; return next;
}
