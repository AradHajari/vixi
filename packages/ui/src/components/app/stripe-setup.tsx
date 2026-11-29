"use client";
import { appOrigin, getHost } from "../../platform/host";
// Stripe mode: save a card (or wallet) with the Payment Element in setup mode. Card details are entered only in
// Stripe's iframes (PCI SAQ A); this code never sees them. 3-D Secure on save is handled by Stripe.js.
import { useEffect, useMemo, useState, type FormEvent } from "react";
import { Elements, PaymentElement, useElements, useStripe } from "@stripe/react-stripe-js";
import type { PaymentMethod } from "@hermes/client";
import { errorMessage } from "../../lib/hermes";
import { getStripe, stripeAppearance } from "../../lib/stripe";
import { useT } from "../i18n/provider";
import { ErrorBox, Skeleton, Spinner } from "../ui";
import { useApp } from "./app-root";

export default function StripeSetup(props: Parameters<typeof WebStripeSetup>[0]) {
  // In the iOS/Android apps the native payment sheet (Apple Pay / Google Pay / cards) replaces the in-page Payment Element.
  const native = getHost().payments;
  return native ? <NativeSetup {...props} addCard={native.addCard} /> : <WebStripeSetup {...props} />;
}

function NativeSetup({ publishableKey, onSaved, onCancel, usage, submitLabel, addCard }: Parameters<typeof WebStripeSetup>[0] & { addCard: NonNullable<ReturnType<typeof getHost>["payments"]>["addCard"] }) {
  const { client } = useApp();
  const t = useT("app.stripeSetup");
  const common = useT("app.common");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function open() {
    setBusy(true); setError(null);
    try {
      const s = await client.setupPaymentMethod("mobile", usage);
      if (!s.ephemeralKey) throw new Error(t("nativeUnsupported"));
      const r = await addCard({ publishableKey, clientSecret: s.clientSecret, customerId: s.customerId, ephemeralKey: s.ephemeralKey });
      if (r === "added") onSaved(await client.syncPaymentMethod(s.setupIntentId));
    } catch (err) { setError(errorMessage(err)); } finally { setBusy(false); }
  }
  return (
    <div className="grid gap-4" data-testid="stripe-setup-native">
      <p className="text-fs-14 text-muted">{t("nativeNote")}</p>
      {error && <ErrorBox>{error}</ErrorBox>}
      <div className="flex justify-end gap-2 max-sm:[&>*]:flex-1">
        <button type="button" className="btn btn-ghost" onClick={onCancel} disabled={busy}>{common("cancel")}</button>
        <button type="button" className="btn btn-primary" onClick={() => void open()} disabled={busy} data-testid="stripe-native-open">{busy && <Spinner />}{submitLabel ?? t("saveCard")}</button>
      </div>
    </div>
  );
}

function WebStripeSetup({ publishableKey, onSaved, onCancel, usage, returnPath = "/app/payments", submitLabel }: {
  publishableKey: string; onSaved: (m: PaymentMethod) => void; onCancel: () => void;
  /** "off_session" for a plan card (renewals charge it without the user present). */
  usage?: "on_session" | "off_session";
  /** Where Stripe returns after a redirect-based confirmation (rare for cards). */
  returnPath?: string;
  submitLabel?: string;
}) {
  const { client } = useApp();
  const t = useT("app.stripeSetup");
  const [setup, setSetup] = useState<{ setupIntentId: string; clientSecret: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const stripe = useMemo(() => getStripe(publishableKey), [publishableKey]);
  useEffect(() => {
    let live = true;
    client.setupPaymentMethod("web", usage).then((s) => { if (live) setSetup(s); }, (e) => { if (live) setError(errorMessage(e)); });
    return () => { live = false; };
  }, [client, usage]);
  if (error) return <ErrorBox>{error}</ErrorBox>;
  // Shaped like the card form that replaces it (number, then expiry and code), so the sheet does not jump.
  if (!setup) return (
    <div className="grid gap-3" role="status" aria-label={t("loadingForm")}>
      <Skeleton className="h-11 rounded-[12px]" />
      <div className="grid grid-cols-2 gap-3"><Skeleton className="h-11 rounded-[12px]" /><Skeleton className="h-11 rounded-[12px]" /></div>
    </div>
  );
  return (
    <Elements stripe={stripe} options={{ clientSecret: setup.clientSecret, appearance: stripeAppearance(), loader: "auto" }}>
      <SetupForm onSaved={onSaved} onCancel={onCancel} returnPath={returnPath} submitLabel={submitLabel ?? t("saveCard")} />
    </Elements>
  );
}

function SetupForm({ onSaved, onCancel, returnPath, submitLabel }: { onSaved: (m: PaymentMethod) => void; onCancel: () => void; returnPath: string; submitLabel: string }) {
  const { client } = useApp();
  const t = useT("app.stripeSetup");
  const common = useT("app.common");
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
      const r = await stripe.confirmSetup({
        elements, redirect: "if_required",
        confirmParams: { return_url: `${appOrigin()}${returnPath}` },
      });
      if (r.error) { setError(r.error.message ?? t("saveFailed")); return; }
      onSaved(await client.syncPaymentMethod(r.setupIntent.id));
    } catch (err) { setError(errorMessage(err)); } finally { setBusy(false); }
  }

  return (
    <form onSubmit={submit} className="grid gap-4" data-testid="stripe-setup">
      <PaymentElement
        onReady={() => setReady(true)}
        // Link off: Vixi AI saves the card itself, so Link's "save my info" (email/phone to a third party) would only
        // duplicate it. The business name replaces the Stripe account name in the card-on-file mandate text.
        options={{ layout: "tabs", business: { name: "Vixi AI" }, wallets: { applePay: "auto", googlePay: "auto", link: "never" } }}
      />
      {error && <ErrorBox>{error}</ErrorBox>}
      <div className="flex justify-end gap-2 max-sm:[&>*]:flex-1">
        <button type="button" className="btn btn-ghost" onClick={onCancel} disabled={busy}>{common("cancel")}</button>
        <button type="submit" className="btn btn-primary" disabled={!stripe || !ready || busy}>{busy && <Spinner />}{submitLabel}</button>
      </div>
    </form>
  );
}
