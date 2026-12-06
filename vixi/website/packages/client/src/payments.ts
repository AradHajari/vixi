// Shared payment-approval logic for web + mobile (docs/PAYMENTS.md). UI layers supply the surface-specific pieces:
// how to prove user presence (passkey on web, biometric payment key on mobile) and how to run 3-D Secure (Stripe.js /
// Stripe RN, or the fake bank dialog).
import {
  AWAITING_USER_STATUSES, isAwaitingUser, paymentApprovalString, paymentHash, preferredRoute, type LimitRaise, type Payment, type PaymentMethod, type PaymentProof,
  type PaymentStatus, type RouteKind,
} from "@hermes/protocol";
import type { HermesClient } from "./index";

export interface ApprovalDeps {
  client: HermesClient;
  userId: string;
  /** Web: run navigator.credentials.get with the server's options and return the AuthenticationResponseJSON.
   *  Mobile: unlock the biometric payment key and sign `approvalString`. */
  prove: (args: { paymentId: string; route: RouteKind; paymentMethodId: string | null; ts: number; hash: string; approvalString: string; raise: LimitRaise | null }) => Promise<PaymentProof>;
  /** Finish 3-D Secure for a `requires_action` payment (Stripe handleNextAction or the fake bank dialog).
   *  Return `{fake3ds}` only in fake-processor mode. */
  handleNextAction: (p: Payment) => Promise<{ fake3ds?: "complete" | "fail" } | void>;
  now?: () => number;
}

export class PaymentApprovalError extends Error {
  constructor(public code: "expired" | "no_method" | "no_route" | "cancelled" | "failed", message: string) { super(message); }
}

/** The user's pick on the payment card: a route, for network_token the saved card, and (over a spending limit) the
 *  raised limits approved with it ("Raise limit and approve"). */
export interface PaymentChoice { route: RouteKind | null; paymentMethodId: string | null; raise?: LimitRaise | null }

/** Approve → (3DS) → final state. Throws PaymentApprovalError for user-facing problems. `onApproved` runs as soon as the
 *  server accepted the approval, before any 3-D Secure step: from then on a raise in `choice` is committed even if the
 *  bank step later fails or is cancelled, so that is where clients refresh their settings. */
export async function approvePayment(deps: ApprovalDeps, p: Payment, choice: PaymentChoice, onApproved?: (r: Payment) => void): Promise<Payment> {
  const now = deps.now ?? Date.now;
  if (!isAwaitingUser(p, now()) || p.status !== "proposed") throw new PaymentApprovalError("expired", "This payment can no longer be approved.");
  const route = choice.route ? p.routes.find((r) => r.kind === choice.route) : null;
  if (!route || !route.available) throw new PaymentApprovalError("no_route", "Choose how to pay first.");
  const paymentMethodId = route.kind === "network_token" ? choice.paymentMethodId : null;
  if (route.kind === "network_token" && !paymentMethodId) throw new PaymentApprovalError("no_method", "Add a card first.");
  const ts = Math.floor(now() / 1000);
  const hash = paymentHash(p, deps.userId, route.kind, paymentMethodId);
  const raise = choice.raise ?? null;
  let proof: PaymentProof;
  try {
    proof = await deps.prove({ paymentId: p.id, route: route.kind, paymentMethodId, ts, hash, approvalString: paymentApprovalString(hash, ts, raise), raise });
  } catch (e) {
    throw new PaymentApprovalError("cancelled", e instanceof Error && e.message ? e.message : "Approval cancelled.");
  }
  let r = await deps.client.approvePayment(p.id, { route: route.kind, paymentMethodId, ts, proof, ...(raise ? { raise } : {}) });
  try { onApproved?.(r); } catch { /* a UI hook never undoes an approval */ }
  if (r.status === "requires_action" && r.nextAction) r = await finishAction(deps, r);
  return r;
}

/** Which route to preselect: the approved one, else the first available in the user's preference order. */
export function pickDefaultRoute(p: Pick<Payment, "routes" | "route">): RouteKind | null {
  return preferredRoute(p)?.kind ?? null;
}

/** Routes the payment card shows (unavailable ones are hidden). */
export function visibleRoutes(p: Pick<Payment, "routes">) {
  return p.routes.filter((r) => r.available);
}

/** Runs 3-D Secure for a payment already in `requires_action` (also used when another device resumes it). */
export async function finishAction(deps: ApprovalDeps, p: Payment): Promise<Payment> {
  const extra = await deps.handleNextAction(p);
  const body = extra && extra.fake3ds ? { fake3ds: extra.fake3ds } : {};
  return deps.client.syncPayment(p.id, body);
}

/** Which method to preselect: the payment's own choice, else the default, else the newest. */
export function pickDefaultMethod(methods: PaymentMethod[], p?: Pick<Payment, "paymentMethodId">): string | null {
  if (p?.paymentMethodId && methods.some((m) => m.id === p.paymentMethodId)) return p.paymentMethodId;
  return methods.find((m) => m.isDefault)?.id ?? methods[0]?.id ?? null;
}

/** Payments to render inline in a chat: those tied to this session, newest last (stream order). */
export function paymentsForSession(all: Payment[], sessionId: string | null | undefined): Payment[] {
  if (!sessionId) return [];
  return all.filter((p) => p.sessionId === sessionId).sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
}

/** Payments waiting on the user that are NOT shown inline in the open chat (banner / inbox). */
export function pendingElsewhere(all: Payment[], openSessionId: string | null | undefined, now = Date.now()): Payment[] {
  return all.filter((p) => isAwaitingUser(p, now) && (!openSessionId || p.sessionId !== openSessionId));
}

/** Seconds left before expiry (0 when expired). */
export function secondsLeft(p: Pick<Payment, "expiresAt">, now = Date.now()): number {
  return Math.max(0, Math.floor((Date.parse(p.expiresAt) - now) / 1000));
}

// ------------------------------------------------------------------ spending limits (server-computed `overLimit`)

/** The limits to raise with "Raise limit and approve", or null when the payment fits or can't be raised. */
export function limitRaise(p: Pick<Payment, "overLimit">): LimitRaise | null {
  const o = p.overLimit;
  return o?.raiseTo ? { ...o.raiseTo, currency: o.currency } : null;
}

/** Whether the card may offer an approve action: within limits, or over them with a raise available. */
export function canApprove(p: Pick<Payment, "overLimit">): boolean {
  return !p.overLimit || !!p.overLimit.raiseTo;
}

// ------------------------------------------------------------------ history

export type HistoryFilter = "all" | "paid" | "unpaid";
const PAID: readonly PaymentStatus[] = ["succeeded", "partially_refunded", "refunded", "authorized", "processing"];
const UNPAID: readonly PaymentStatus[] = ["declined", "expired", "failed", "canceled"];

/** Payments still waiting for the user (soonest to expire first) and the rest (newest first). */
export function splitHistory(all: Payment[], now = Date.now()): { waiting: Payment[]; past: Payment[] } {
  const waiting = all.filter((p) => isAwaitingUser(p, now)).sort((a, b) => Date.parse(a.expiresAt) - Date.parse(b.expiresAt));
  const ids = new Set(waiting.map((p) => p.id));
  const past = all.filter((p) => !ids.has(p.id)).sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  return { waiting, past };
}

/** History filter: Paid (went through or is going through), Didn't go through, or all. Uses the clock like the rows do:
 *  a request past its deadline is expired (didn't go through) even before the server publishes `expired`. */
export function historyFilter(p: Pick<Payment, "status" | "expiresAt">, f: HistoryFilter, now = Date.now()): boolean {
  if (f === "all") return true;
  const expiredLocally = AWAITING_USER_STATUSES.includes(p.status) && !isAwaitingUser(p, now);
  const status: PaymentStatus = expiredLocally ? "expired" : p.status;
  return (f === "paid" ? PAID : UNPAID).includes(status);
}
