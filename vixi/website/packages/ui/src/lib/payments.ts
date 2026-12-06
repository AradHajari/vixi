// Web-only payment UI helpers (unit tested). Shared payment logic lives in @hermes/client (payments.ts) and
// @hermes/protocol; this file only maps it onto the chat stream and the web's own error wording.
import { secondsLeft, type Payment } from "@hermes/client";
import { formatMoney, isAwaitingUser, toMinor, type PaymentRoute, type RouteKind } from "@hermes/protocol";
import type { UiMessage } from "./chat";
import { brandCopy } from "./format";
import { uiText } from "./ui-text";

export const PAYMENT_TOOL = "request_payment";

/**
 * Where each payment of the open chat renders: at the assistant message whose `request_payment` step proposed it
 * (k-th payment ↔ k-th request_payment step, both in stream order), else after the last message.
 */
export function placePayments(messages: UiMessage[], sessionPayments: Payment[]): { at: Map<string, Payment[]>; trailing: Payment[] } {
  const at = new Map<string, Payment[]>();
  let i = 0;
  for (const m of messages) {
    if (m.role !== "assistant") continue;
    for (const t of m.tools) {
      if (t.name !== PAYMENT_TOOL || i >= sessionPayments.length) continue;
      at.set(m.id, [...(at.get(m.id) ?? []), sessionPayments[i++]!]);
    }
  }
  return { at, trailing: sessionPayments.slice(i) };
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

/** Status shown in the UI: a proposal past its expiry is expired even before the server's event arrives. */
export function liveStatus(p: Pick<Payment, "status" | "expiresAt">, now = Date.now()): Payment["status"] {
  return (p.status === "proposed" || p.status === "requires_action") && !isAwaitingUser(p, now) ? "expired" : p.status;
}

/** "14:05" / "0:09" */
export function countdown(p: Pick<Payment, "expiresAt">, now = Date.now()): string {
  const s = secondsLeft(p, now);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** Parse a refund amount typed in major units; null when empty/invalid or out of range. */
export function parseRefund(input: string, currency: string, maxMinor: number): number | null {
  const s = input.trim().replace(/^[^\d]+/, "").replace(/,/g, "");
  if (!s) return null;
  let v: number;
  try { v = toMinor(s, currency); } catch { return null; }
  return v > 0 && v <= maxMinor ? v : null;
}

/** Plain-language text for WebAuthn failures (never raw DOMException text). */
export function passkeyErrorText(e: unknown, action: "approve" | "create"): string {
  const name = (e as { name?: string } | null)?.name ?? "";
  const code = (e as { code?: string } | null)?.code ?? "";
  if (code === "ERROR_AUTHENTICATOR_PREVIOUSLY_REGISTERED" || name === "InvalidStateError") return uiText("payments.passkeyExists", "This device already has a passkey for Vixi AI.");
  if (code === "ERROR_INVALID_DOMAIN" || code === "ERROR_INVALID_RP_ID" || name === "SecurityError") return uiText("payments.passkeyDomain", "Passkeys aren’t available on this address. Open Vixi AI from its usual web address and try again.");
  if (name === "NotSupportedError" || code === "ERROR_AUTHENTICATOR_MISSING_USER_VERIFICATION_SUPPORT") return uiText("payments.passkeyUnsupported", "This browser or device can’t use passkeys with a screen lock or biometrics. Try another browser, or approve on your phone.");
  if (name === "NotAllowedError" || code === "ERROR_CEREMONY_ABORTED" || name === "AbortError") {
    return action === "approve"
      ? uiText("payments.passkeyCancelledApprove", "The passkey check was cancelled or timed out. If your passkey is on another device, approve there, or add a passkey for this browser in Payments.")
      : uiText("payments.passkeyCancelledCreate", "Passkey setup was cancelled or timed out.");
  }
  return action === "approve" ? uiText("payments.passkeyVerifyFailed", "We couldn’t verify your passkey. Please try again.") : uiText("payments.passkeyCreateFailed", "We couldn’t create a passkey. Please try again.");
}

/** One short line under the selected route on the payment card: what happens to the money if the user approves. */
export function routeExplanation(r: Pick<PaymentRoute, "kind" | "params">, p: Pick<Payment, "amountMinor" | "currency" | "merchant">): string {
  if (r.kind === "network_token") {
    return uiText("payments.routeToken", "Stripe shares a one-time token for at most {amount} with {merchant}; your card number isn’t shared.", { amount: formatMoney(p.amountMinor, p.currency), merchant: p.merchant.name });
  }
  if (r.kind === "merchant_api") return uiText("payments.routeDuffel", "Paid from your Duffel balance; Vixi books exactly this offer.");
  const account = (r.params as { account?: string }).account || p.merchant.name;
  return uiText("payments.routeAccount", "Vixi orders in your {account} account; it’s paid with your card on file there.", { account });
}

/** Why a payment can't be approved when none of its routes is available (null when one is). */
export function noRouteText(p: Pick<Payment, "routes">): string | null {
  if (p.routes.some((r) => r.available)) return null;
  const reasons = p.routes.map((r) => r.reason).filter((x): x is string => !!x).map(brandCopy);
  return reasons.length
    ? uiText("payments.noRouteReasons", "There’s no way to pay this merchant right now. {reasons} Ask Vixi to find another option.", { reasons: reasons.join(" ") })
    : uiText("payments.noRoute", "There’s no way to pay this merchant right now. Ask Vixi to find another option.");
}

/** Route preference after moving `kind` up (-1) or down (+1); unchanged at the ends. */
export function moveRoute(order: readonly RouteKind[], kind: RouteKind, dir: -1 | 1): RouteKind[] {
  const next = [...order];
  const i = next.indexOf(kind);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= next.length) return next;
  [next[i], next[j]] = [next[j]!, next[i]!];
  return next;
}

/** What the history row offers for a completed payment: Vixi AI's own refund (pre-v3), a note that the merchant
 *  refunds (routed payments), or nothing. */
export function refundMode(p: Pick<Payment, "status" | "refundable" | "route">): "refund" | "merchant" | null {
  const done = p.status === "succeeded" || p.status === "partially_refunded";
  if (!done) return null;
  if (p.refundable) return "refund";
  return p.route ? "merchant" : null;
}

/** Card brand for display ("visa" → "Visa", "amex" → "American Express"). */
export function brandName(brand: string): string {
  const b = brand.toLowerCase();
  return ({ amex: "American Express", mastercard: "Mastercard", visa: "Visa", discover: "Discover", jcb: "JCB", diners: "Diners Club", unionpay: "UnionPay", interac: "Interac" } as Record<string, string>)[b]
    ?? (b ? b[0]!.toUpperCase() + b.slice(1) : "Card");
}
