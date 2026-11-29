// Mobile payment view logic (pure, unit-tested). The approval flow itself is shared with web in
// packages/client/src/payments.ts (approvePayment, finishAction, pickDefaultMethod, ...); this file only adds what the
// phone UI needs on top: where cards sit in the transcript, spending-limit wording, countdowns, tones, error wording.
import { HermesApiError, PaymentApprovalError, type Payment, type PaymentItem, type PaymentStatus, type RouteKind, type Settings } from "@hermes/client";
import {
  COMMITTED_STATUSES, currencyExponent, DEFAULT_ROUTE_ORDER, formatMoney, methodLabel, PAYMENT_STATUSES, ROUTE_KINDS, routeOptionText,
  type LimitRaise, type OverLimit,
} from "@hermes/protocol";
import { pt, type PaymentLocale } from "./payment-strings";
import type { Turn } from "./turns";

export const PAYMENT_TOOL = "request_payment";

/**
 * Places a session's payments in its transcript: the n-th payment goes on the turn holding the n-th
 * `request_payment` step (stream order); payments without such a step go after the last message.
 */
export function placePayments(turns: Turn[], payments: Payment[]): { byTurn: Record<string, Payment[]>; trailing: Payment[] } {
  const slots: string[] = [];
  for (const t of turns) for (const s of t.steps) if (t.role === "assistant" && s.name === PAYMENT_TOOL) slots.push(t.id);
  const byTurn: Record<string, Payment[]> = {};
  const trailing: Payment[] = [];
  payments.forEach((p, i) => {
    const turnId = slots[i];
    if (turnId) (byTurn[turnId] ??= []).push(p);
    else trailing.push(p);
  });
  return { byTurn, trailing };
}

/**
 * Where a turn's payment cards sit among its rendered parts: each card goes right after the tool group holding its
 * `request_payment` step (k-th payment of the turn ↔ k-th such step), so it never lands below the final text after a
 * decline. Payments without a matching step keep the old trailing position.
 */
export function paymentAfterPart<P>(parts: ReadonlyArray<{ kind: string; calls?: ReadonlyArray<{ name: string }> }>, payments: ReadonlyArray<P> | undefined): { after: Map<number, P[]>; trailing: P[] } {
  const after = new Map<number, P[]>();
  const list = payments ?? [];
  let i = 0;
  parts.forEach((part, idx) => {
    if (part.kind !== "tools") return;
    for (const c of part.calls ?? []) {
      if (c.name !== PAYMENT_TOOL || i >= list.length) continue;
      after.set(idx, [...(after.get(idx) ?? []), list[i++]!]);
    }
  });
  return { after, trailing: list.slice(i) };
}

/** Running `request_payment` steps whose payment hasn't arrived yet (WS missed): the caller refetches. */
export function missingPayments(turns: Turn[], payments: Payment[]): boolean {
  let calls = 0;
  for (const t of turns) for (const s of t.steps) if (s.name === PAYMENT_TOOL) calls++;
  return calls > payments.length;
}

/** "≈ C$6.85 of your CAD limit (1 USD = 1.37 CAD)" when the payment is in another currency than the caps. */
export function capNote(p: Pick<Payment, "currency" | "cap">): string | null {
  if (!p.cap || p.cap.currency.toUpperCase() === p.currency.toUpperCase()) return null;
  const rate = p.cap.fxRate ? ` (1 ${p.currency.toUpperCase()} = ${round(p.cap.fxRate, 4)} ${p.cap.currency.toUpperCase()})` : "";
  return `≈ ${formatMoney(p.cap.amountMinor, p.cap.currency)} of your ${p.cap.currency.toUpperCase()} limit${rate}`;
}
const round = (n: number, d: number) => String(Math.round(n * 10 ** d) / 10 ** d);

/** Caps in Settings are major units of Settings.currency. */
export function capMinor(major: number, currency: string): number {
  return Math.round(major * 10 ** currencyExponent(currency));
}

/** Net amount (cap currency) already committed this calendar month, excluding `exceptId`. */
export function monthCommittedMinor(all: Payment[], now = Date.now(), exceptId?: string): number {
  const d = new Date(now);
  const start = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
  let sum = 0;
  for (const p of all) {
    if (p.id === exceptId || !COMMITTED_STATUSES.includes(p.status) || Date.parse(p.createdAt) < start) continue;
    const refunded = p.amountMinor > 0 ? Math.round((p.amountRefundedMinor / p.amountMinor) * p.cap.amountMinor) : 0;
    sum += Math.max(0, p.cap.amountMinor - refunded);
  }
  return sum;
}

/** Fallback hint for an older server that doesn't send `overLimit` (the server enforces limits and answers 403 over_cap). */
export function capWarning(p: Payment, settings: Pick<Settings, "spendCapPerTxn" | "spendCapMonthly" | "currency"> | null, all: Payment[], now = Date.now()): string | null {
  if (!settings || p.cap.currency.toUpperCase() !== settings.currency.toUpperCase()) return null;
  const txn = capMinor(settings.spendCapPerTxn, settings.currency);
  if (p.cap.amountMinor > txn) return `Above your per-purchase limit of ${formatMoney(txn, settings.currency)}. Raise it in Settings → Spending limits to approve.`;
  const month = capMinor(settings.spendCapMonthly, settings.currency);
  const used = monthCommittedMinor(all, now, p.id);
  if (used + p.cap.amountMinor > month) return `This would take you over your monthly limit of ${formatMoney(month, settings.currency)} (${formatMoney(used, settings.currency)} used).`;
  return null;
}

/** Why a payment is over the spending limits, worded (in the device language) from the server's numbers. */
export function overLimitText(o: OverLimit, total: string, locale?: PaymentLocale): string {
  const m = (x: number) => formatMoney(x, o.currency);
  switch (o.kind) {
    case "per_purchase": return pt("overLimit.perPurchase", { total, limit: m(o.perPurchaseMinor) }, locale);
    case "monthly": return pt("overLimit.monthly", { limit: m(o.monthlyMinor), used: m(o.monthUsedMinor) }, locale);
    case "both": return pt("overLimit.both", { per: m(o.perPurchaseMinor), month: m(o.monthlyMinor) }, locale);
    case "currency": return pt("overLimit.currency", {}, locale);
  }
}

/** What "raise limit and pay" changes: "Your per-purchase limit becomes $10.00" (or monthly, or both). */
export function raiseNoteText(o: OverLimit, raise: LimitRaise, locale?: PaymentLocale): string {
  const per = raise.perPurchaseMinor > o.perPurchaseMinor;
  const month = raise.monthlyMinor > o.monthlyMinor;
  const vars = { per: formatMoney(raise.perPurchaseMinor, raise.currency), month: formatMoney(raise.monthlyMinor, raise.currency) };
  return pt(per && month ? "raiseNote.both" : month ? "raiseNote.monthly" : "raiseNote.perPurchase", vars, locale);
}

const isOverLimit = (d: unknown): d is OverLimit =>
  !!d && typeof d === "object" && ["per_purchase", "monthly", "both", "currency"].includes((d as OverLimit).kind) && typeof (d as OverLimit).currency === "string";

export function countdownText(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

export type Tone = "dim" | "ok" | "warn" | "busy" | "bad" | "accent";
export function statusTone(s: PaymentStatus): { tone: Tone; icon: "time-outline" | "sync" | "shield-half" | "checkmark-circle" | "close-circle" | "alert-circle" | "return-down-back" | "hourglass-outline" | "ban" } {
  switch (s) {
    case "proposed": return { tone: "warn", icon: "time-outline" };
    case "processing": return { tone: "busy", icon: "sync" };
    case "requires_action": return { tone: "warn", icon: "shield-half" };
    case "authorized": return { tone: "busy", icon: "checkmark-circle" };
    case "succeeded": return { tone: "ok", icon: "checkmark-circle" };
    case "partially_refunded": case "refunded": return { tone: "accent", icon: "return-down-back" };
    case "declined": return { tone: "dim", icon: "close-circle" };
    case "expired": return { tone: "dim", icon: "hourglass-outline" };
    case "canceled": return { tone: "dim", icon: "ban" };
    case "failed": return { tone: "bad", icon: "alert-circle" };
  }
}

/** Hermes can refund it itself only when the server says so (pre-v3 payments Hermes charged). */
export function canRefund(p: Pick<Payment, "status" | "amountCapturedMinor" | "amountRefundedMinor" | "refundable">): boolean {
  return !!p.refundable && (p.status === "succeeded" || p.status === "partially_refunded") && p.amountRefundedMinor < p.amountCapturedMinor;
}

export const REFUND_BY_MERCHANT_TEXT = "Refunds go through the merchant — ask Vixi to request one";

/** A completed purchase the merchant (not Hermes) refunds: the history shows how to get one instead of a button. */
export function refundsViaMerchant(p: Pick<Payment, "status" | "refundable">): boolean {
  return !p.refundable && (p.status === "succeeded" || p.status === "partially_refunded");
}

/** One short line under the "How to pay" choice explaining what happens with the selected route. */
export function routeExplanation(kind: RouteKind, p: Pick<Payment, "merchant" | "amountMinor" | "currency" | "routes">): string {
  const amount = formatMoney(p.amountMinor, p.currency);
  if (kind === "network_token") return `${p.merchant.name} gets a one-time card token limited to ${amount}; your card number is never shared.`;
  if (kind === "merchant_api") return `Paid from your own Duffel balance; Vixi books exactly this offer and Duffel confirms the order.`;
  const r = (p.routes ?? []).find((x) => x.kind === "merchant_account");
  const account = r && "account" in r.params ? r.params.account : p.merchant.name;
  return `Vixi places the order in your ${account} account, charged to the card you saved there.`;
}

/** Status-area line saying how a routed payment was (or is being) paid; "Paid with Visa ••4242" only for card tokens. */
export function paidWithLine(p: Pick<Payment, "status" | "route" | "method" | "routes">): string | null {
  if (p.status === "declined" || p.status === "expired") return null;
  if (!p.route || p.route === "network_token") {
    if (!p.method) return null;
    return p.status === "succeeded" || p.status === "partially_refunded" || p.status === "refunded" ? `Paid with ${methodLabel(p.method)}` : methodLabel(p.method);
  }
  const r = (p.routes ?? []).find((x) => x.kind === p.route);
  return r ? routeOptionText(r) : null;
}

/** Where the web app finishes a card-network-token bank check (the Stripe RN SDK can't handle `hashedValue`). */
export function webPaymentUrl(webUrl: string, paymentId: string): string {
  return `${webUrl.replace(/\/$/, "")}/app/payments#payment-${encodeURIComponent(paymentId)}`;
}

/** A complete order of every route (the default for missing / malformed settings, e.g. an older server). */
export function routeOrderOf(v: unknown): RouteKind[] {
  const a = Array.isArray(v) ? v.filter((k): k is RouteKind => (ROUTE_KINDS as readonly string[]).includes(String(k))) : [];
  return a.length === ROUTE_KINDS.length && new Set(a).size === a.length ? a : [...DEFAULT_ROUTE_ORDER];
}

/** Moves `kind` one place up (-1) or down (+1) in the route preference order. */
export function moveRoute(order: readonly RouteKind[], kind: RouteKind, dir: -1 | 1): RouteKind[] {
  const next = [...order];
  const i = next.indexOf(kind);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= next.length) return next;
  [next[i], next[j]] = [next[j]!, next[i]!];
  return next;
}

export function itemLine(i: PaymentItem, currency: string): { label: string; amount: string | null } {
  const label = i.quantity > 1 ? `${i.name} × ${i.quantity}` : i.name;
  return { label, amount: i.unitAmountMinor == null ? null : formatMoney(i.unitAmountMinor * i.quantity, currency) };
}

export const REAUTH_TEXT = "For your security, payment approval can only be turned on within 10 minutes of signing in. Sign out and sign in again on this phone, then try again.";

/** One user-facing sentence for anything that went wrong while approving / paying / saving a card. */
export function paymentErrorText(e: unknown, p?: Pick<Payment, "cap">): string {
  if (e instanceof HermesApiError) {
    if (e.code === "reauth_required") return REAUTH_TEXT;
    if (e.code === "over_cap" && isOverLimit(e.details)) return overLimitText(e.details, p ? formatMoney(p.cap.amountMinor, p.cap.currency) : "");
    if (e.code === "over_cap") return e.message || "This is above your spending limit.";
    if (e.code === "over_mandate") return e.message || "The final price is higher than what you approved, so nothing was charged.";
    if (e.code === "update_required") return "Update the Vixi AI app to approve payments.";
    if (e.code === "refund_by_merchant") return e.message || "Ask Vixi to request a refund from the merchant.";
    if (e.code === "route_unavailable" || e.code === "invalid_route") return e.message || "This way to pay isn't available right now. Choose another.";
    if (e.code === "payment_failed") return e.message || "The payment processor couldn't complete this. Nothing was charged; try again.";
    if (e.code === "conflict") return e.message || "This payment was already handled.";
    if (e.code === "not_found") return "This payment no longer exists.";
    if (e.status === 409) return e.message || "This payment changed. Pull to refresh.";
    if (e.status === 429) return "Too many attempts. Wait a moment and try again.";
    return e.message || "Something went wrong.";
  }
  if (e instanceof PaymentApprovalError) return e.message;
  if (e instanceof Error && e.message) return e.message;
  return "Something went wrong.";
}

/** A `payment` (or legacy `mandate`) WS body that is a v2 Payment; old-shape bodies make the caller refetch. */
export function isPayment(v: unknown): v is Payment {
  const o = v as Partial<Payment> | null;
  return !!o && typeof o === "object" && typeof o.id === "string" && typeof o.amountMinor === "number" && typeof o.updatedAt === "string"
    && typeof o.status === "string" && (PAYMENT_STATUSES as readonly string[]).includes(o.status);
}

/** Newest first, for the history screen. */
export function historyOrder(all: Payment[]): Payment[] {
  return [...all].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
}

export function dateLabel(iso: string, locale?: string): string {
  const d = new Date(iso);
  if (isNaN(d.getTime())) return "";
  return d.toLocaleDateString(locale, { month: "short", day: "numeric", year: "numeric" }) + " · " + d.toLocaleTimeString(locale, { hour: "numeric", minute: "2-digit" });
}
