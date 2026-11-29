"use client";
import { appOrigin } from "../../platform/host";
// Pays the first invoice of a seat checkout (`POST /orgs/current/billing/checkout` answered with a client secret).
// Stripe: the Payment Element confirms the invoice's PaymentIntent (card details only in Stripe's iframes), then control
// re-reads the subscription (`/billing/confirm`). Test mode (fake processor): "Pay with a test card" / "Decline" stand in
// for the card, like the personal billing page's test-mode bank dialog.
import { useCallback, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { orgPlanDef, orgSeatPriceCents, type OrgPlanId, type SelfServeOrgPlan } from "@hermes/protocol";
import { Elements, PaymentElement, useElements, useStripe } from "@stripe/react-stripe-js";
import type { OrgBilling, OrgCheckoutResult } from "@hermes/client";
import { errorMessage } from "../../lib/hermes";
import { getStripe, stripeAppearance } from "../../lib/stripe";
import { Modal } from "../ui";
import { useApp } from "../app/app-root";
import { Glyph } from "./glyphs";
import { Btn, money } from "./kit";
import { seatsToBuy } from "./work-data";
import { useT } from "../i18n/provider";

/** What adding seats for `needed` more people costs, from a fresh billing read (never the cached org seats). */
export type SeatQuote =
  | { kind: "buy"; plan: SelfServeOrgPlan; interval: "month" | "year"; seats: number; delta: number; priceCents: number; free: number }
  | { kind: "contact" };

/** What a seat checkout sets: the plan, the new total seat count and the billing interval. */
export type SeatTarget = { plan: OrgPlanId; seats: number; interval: "month" | "year" };

/**
 * The one seat checkout (invite dialog, onboarding, Admin › Billing): `quote(people)` prices seats for that many more
 * people from a fresh billing read, `buy(target)` runs the checkout and, when the first invoice needs paying, opens
 * the payment sheet; it resolves true once the seats are there, false if the sheet was closed. `paying` is true while
 * the sheet is open. Render `sheet` once. Enterprise seats are a contract change: `{kind:"contact"}`.
 */
export function useSeatTopUp(): { quote: (people: number) => Promise<SeatQuote>; buy: (target: SeatTarget) => Promise<boolean>; paying: boolean; sheet: ReactNode } {
  const { client } = useApp();
  const [paying, setPaying] = useState<{ checkout: OrgCheckoutResult; seats: number } | null>(null);
  const settle = useRef<((ok: boolean) => void) | null>(null);
  const quote = useCallback(async (people: number): Promise<SeatQuote> => {
    const b = await client.work.billing();
    if (b.plan === "enterprise") return { kind: "contact" };
    const { seats, delta } = seatsToBuy({ minSeats: orgPlanDef(b.plan).minSeats, seatsUsed: b.seatsUsed, seats: b.seats, needed: people });
    const interval = b.interval ?? "month";
    return { kind: "buy", plan: b.plan, interval, seats, delta, priceCents: orgSeatPriceCents(b.plan, interval) * delta, free: Math.max(0, b.seats - b.seatsUsed) };
  }, [client]);
  const buy = useCallback(async (q: SeatTarget) => {
    const r = await client.work.checkout({ plan: q.plan, seats: q.seats, interval: q.interval });
    if (!r.clientSecret) return true;
    return new Promise<boolean>((resolve) => { settle.current = resolve; setPaying({ checkout: r, seats: q.seats }); });
  }, [client]);
  const done = (ok: boolean) => { setPaying(null); settle.current?.(ok); settle.current = null; };
  const sheet = <SeatPayment checkout={paying?.checkout ?? null} seats={paying?.seats ?? 0} onClose={() => done(false)} onPaid={() => done(true)} />;
  return { quote, buy, paying: !!paying, sheet };
}

export function SeatPayment({ checkout, seats, onPaid, onClose }: {
  checkout: OrgCheckoutResult | null; seats: number; onPaid: (b: OrgBilling) => void | Promise<void>; onClose: () => void;
}) {
  const t = useT("app.work.seatPayment");
  const { h } = useApp();
  const processor = h.config?.payments?.processor ?? null;
  const key = checkout?.publishableKey ?? h.config?.payments?.publishableKey ?? null;
  return (
    <Modal open={!!checkout} onClose={onClose} size="md" title={t("title", { count: seats })}
      description={checkout ? t("description", { amount: money(checkout.amountCents) }) : undefined}>
      {checkout && (processor === "stripe" && key && checkout.clientSecret
        ? <StripePay publishableKey={key} clientSecret={checkout.clientSecret} onPaid={onPaid} onCancel={onClose} />
        : processor === "fake" ? <TestPay onPaid={onPaid} onCancel={onClose} />
        : <p className="field-help text-danger-text" role="alert">{t("notSetUp")}</p>)}
    </Modal>
  );
}

function TestPay({ onPaid, onCancel }: { onPaid: (b: OrgBilling) => void | Promise<void>; onCancel: () => void }) {
  const t = useT("app.work.seatPayment");
  const c = useT("app.common");
  const { client } = useApp();
  const [busy, setBusy] = useState<"pay" | "fail" | null>(null);
  const [error, setError] = useState<string | null>(null);
  async function pay(fake: "complete" | "fail") {
    setBusy(fake === "complete" ? "pay" : "fail"); setError(null);
    try { await onPaid(await client.work.confirmCheckout({ fake })); } catch (e) { setError(errorMessage(e)); } finally { setBusy(null); }
  }
  return (
    <div data-testid="seat-payment">
      <p className="banner"><Glyph name="info" /><span>{t.rich("testMode", { b: (x) => <strong className="font-medium text-text">{x}</strong> })}</span></p>
      {error && <p className="field-help text-danger-text" role="alert">{error}</p>}
      <div className="mt-5 flex flex-wrap justify-end gap-2">
        <Btn kind="ghost" onClick={onCancel} disabled={!!busy}>{c("cancel")}</Btn>
        <Btn kind="secondary" busy={busy === "fail"} disabled={!!busy} onClick={() => void pay("fail")}>{t("decline")}</Btn>
        <Btn kind="primary" busy={busy === "pay"} disabled={!!busy} onClick={() => void pay("complete")} data-testid="seat-pay">{t("payTest")}</Btn>
      </div>
    </div>
  );
}

function StripePay({ publishableKey, clientSecret, onPaid, onCancel }: { publishableKey: string; clientSecret: string; onPaid: (b: OrgBilling) => void | Promise<void>; onCancel: () => void }) {
  const stripe = useMemo(() => getStripe(publishableKey), [publishableKey]);
  return (
    <Elements stripe={stripe} options={{ clientSecret, appearance: stripeAppearance(), loader: "auto" }}>
      <StripeForm onPaid={onPaid} onCancel={onCancel} />
    </Elements>
  );
}

function StripeForm({ onPaid, onCancel }: { onPaid: (b: OrgBilling) => void | Promise<void>; onCancel: () => void }) {
  const t = useT("app.work.seatPayment");
  const c = useT("app.common");
  const { client } = useApp();
  const stripe = useStripe();
  const elements = useElements();
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!stripe || !elements) return;
    setBusy(true); setError(null);
    try {
      const r = await stripe.confirmPayment({ elements, redirect: "if_required", confirmParams: { return_url: `${appOrigin()}/app/work/admin/billing` } });
      if (r.error) { setError(r.error.message ?? t("failed")); return; }
      await onPaid(await client.work.confirmCheckout());
    } catch (err) { setError(errorMessage(err)); } finally { setBusy(false); }
  }
  return (
    <form onSubmit={submit} className="space-y-4" data-testid="seat-payment">
      <PaymentElement onReady={() => setReady(true)} options={{ layout: "tabs", business: { name: "Vixi AI" }, wallets: { applePay: "auto", googlePay: "auto", link: "never" } }} />
      {error && <p className="field-help text-danger-text" role="alert">{error}</p>}
      <div className="flex justify-end gap-2">
        <Btn kind="ghost" onClick={onCancel} disabled={busy}>{c("cancel")}</Btn>
        <Btn kind="primary" type="submit" busy={busy} disabled={!stripe || !ready}>{t("payNow")}</Btn>
      </div>
    </form>
  );
}
