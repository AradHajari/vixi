"use client";
import Link from "../../../platform/router";
import { pickDefaultRoute, visibleRoutes, type Payment, type PaymentMethod } from "@hermes/client";
import { USER_CANCELABLE_STATUSES, duffelDetails, duffelSliceText, type RouteKind } from "@hermes/protocol";
import { brandCopy } from "../../../lib/format";
import { brandName, routeExplanation } from "../../../lib/payments";
import { methodLabel, paymentStatusText, routeOptionText, verificationText } from "../../../lib/proto-text";
import { useT } from "../../i18n/provider";
import { Skeleton, Spinner, cx } from "../../ui";
import { Icon } from "../icons";
import { usePayments } from "../payments";

export function methodText(m: Pick<PaymentMethod, "brand" | "last4" | "wallet">): string {
  const base = `${brandName(m.brand)} ••${m.last4}`;
  return m.wallet ? `${base} (${m.wallet === "apple_pay" ? "Apple Pay" : m.wallet === "google_pay" ? "Google Pay" : m.wallet})` : base;
}

export function PaymentOutcome({ p, status, busy, onResume, onDecline, onCancel }: {
  p: Payment; status: Payment["status"]; busy: string | null; onResume: () => void; onDecline: () => void; onCancel: () => void;
}) {
  const t = useT("app.payments.outcome");
  const common = useT("app.common");
  const text = status === "expired" ? t("expired") : status === "declined" ? t("declined") : paymentStatusText(p);
  // "Paid with Visa ••4242" only when a card was used here (network token, or pre-v3 payments charged by Hermes).
  const method = p.method && (p.route === "network_token" || p.route === null) ? methodLabel({ ...p.method, brand: brandName(p.method.brand) }) : null;
  const done = status === "succeeded" || status === "partially_refunded" || status === "refunded";
  const verified = done ? brandCopy(verificationText(p) ?? "") || null : null;
  const via = p.route && p.route !== "network_token" ? p.routes.find((r) => r.kind === p.route) : null;
  const auto = p.approvedVia === "auto";
  const tone = status === "succeeded" ? "ok" : status === "failed" ? "bad" : undefined;
  return (
    <div className="vx-fade flex flex-col gap-2" data-testid="payment-outcome">
      <p role="status" className="vc-result !min-h-7" data-tone={tone}>
        {(status === "processing" || status === "authorized") && <Spinner className="size-4" label={t("working")} />}
        {status === "succeeded" && <Icon name="check" />}
        {status === "failed" && <Icon name="x" />}
        <span className={cx(status === "succeeded" && "text-text")} data-testid="payment-status-text">{text}</span>
      </p>
      {(auto || verified || (done && (method || via || p.reference))) && (
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-fs-13 text-muted">
          {auto && <span className="badge" data-testid="payment-auto"><Icon name="bolt" className="size-3.5" />{t("autoApproved")}</span>}
          {verified && (
            <span className={cx("badge", p.verifiedBy !== "hermes" && "badge-success")} data-testid="payment-verified">
              <Icon name={p.verifiedBy === "hermes" ? "info" : "shield"} className="size-3.5" />{verified}
            </span>
          )}
          {done && method && <span>{t("paidWith", { method })}</span>}
          {done && via && <span data-testid="payment-via">{via.kind === "merchant_api" ? t("fromDuffel") : t("inRoute", { route: via.label.replace(/^Your /, "your ") })}</span>}
          {done && p.reference && <span data-testid="payment-reference">{t.rich("order", { reference: p.reference, mono: (c) => <span className="font-mono">{c}</span> })}</span>}
        </p>
      )}
      {!done && method && status !== "failed" && <p className="text-fs-13 text-muted">{t("with", { method })}</p>}
      {status === "requires_action" && (
        <div className="flex flex-wrap items-center justify-end gap-2">
          <p className="me-auto min-w-0 text-fs-13 text-muted">{t("bankNeeds")}</p>
          <button type="button" className="btn btn-ghost" disabled={!!busy} onClick={onDecline}>{t("cancelPayment")}</button>
          <button type="button" className="btn btn-primary" disabled={!!busy} onClick={onResume} data-testid="payment-continue">
            {busy === "resume" && <Spinner className="size-4" />}{common("continue")}
          </button>
        </div>
      )}
      {USER_CANCELABLE_STATUSES.includes(status) && (
        <div className="flex flex-wrap items-center justify-end gap-2">
          <p className="me-auto min-w-0 text-fs-13 text-muted">{t("changedMind", { merchant: p.merchant.name })}</p>
          <button type="button" className="btn btn-ghost btn-sm" disabled={!!busy} onClick={onCancel} data-testid="payment-cancel">
            {busy === "cancel" && <Spinner className="size-3.5" />}{common("cancel")}
          </button>
        </div>
      )}
      {(status === "succeeded" || status === "partially_refunded" || status === "refunded") && (
        <div className="-ms-2.5 flex flex-wrap gap-1">
          {p.receiptUrl && (
            <a href={p.receiptUrl} target="_blank" rel="noopener noreferrer" className="btn btn-ghost btn-sm" data-testid="payment-receipt">
              <Icon name="external" className="size-4" />{t("receipt")}
            </a>
          )}
          <Link href={`/app/payments#payment-${p.id}`} className="btn btn-ghost btn-sm" data-testid="payment-history-link">{t("viewInHistory")}</Link>
        </div>
      )}
    </div>
  );
}

export function FlightDetails({ p }: { p: Payment }) {
  const t = useT("app.payments.flight");
  const d = duffelDetails(p);
  if (!d || (!d.offer?.slices.length && !d.passengers?.length)) return null;
  return (
    <div className="flex flex-col gap-2" data-testid="payment-flight">
      {d.offer?.slices.length ? (
        <ul className="vc-rows" aria-label={t("flights")}>
          {d.offer.slices.map((s, i) => (
            <li key={i} className="vc-row" data-testid="payment-flight-slice">
              <Icon name="plane" className="size-[18px] shrink-0 text-muted" /><span className="min-w-0 break-words">{duffelSliceText(s)}</span>
            </li>
          ))}
        </ul>
      ) : null}
      {d.passengers?.length ? (
        <p className="text-fs-13 text-muted" data-testid="payment-passengers">
          <span className="font-medium">{t("passengers", { count: d.passengers.length })}</span>{" "}
          {d.passengers.map((x) => `${x.givenName} ${x.familyName}`).join(", ")}
        </p>
      ) : null}
    </div>
  );
}

const ROUTE_ICON: Record<RouteKind, string> = { network_token: "card", merchant_api: "plane", merchant_account: "store" };

/** "How to pay": every available route as a radio (unavailable ones hidden), in the user's preference order. */
export function RoutePicker({ p, value, onChange, method, disabled }: {
  p: Payment; value: RouteKind | null; onChange: (k: RouteKind) => void; method: PaymentMethod | null; disabled?: boolean;
}) {
  const t = useT("app.payments.card");
  const routes = visibleRoutes(p);
  const best = pickDefaultRoute(p);
  return (
    <fieldset data-testid="payment-routes">
      <legend className="vc-legend">{t("howToPay")}</legend>
      <div className="vc-rows">
        {routes.map((r) => {
          const on = value === r.kind;
          const text = brandCopy(routeOptionText(r, r.kind === "network_token" && method ? { ...method, brand: brandName(method.brand) } : null));
          return (
            <label key={r.kind} data-testid={`route-${r.kind}`} data-checked={on ? "true" : "false"} className="vc-row vc-opt">
              <input type="radio" name={`pay-route-${p.id}`} value={r.kind} checked={on} onChange={() => onChange(r.kind)} disabled={disabled} />
              <Icon name={ROUTE_ICON[r.kind]} />
              <span className="min-w-0 flex-1 break-words">{text}</span>
              {r.kind === best && routes.length > 1 && <span className="badge shrink-0" aria-hidden>{t("preferred")}</span>}
              <svg viewBox="0 0 16 16" className="vc-opt-check" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M3.5 8.4l3 3 6-6.4" /></svg>
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}

export function MethodPicker({ paymentId, methods, value, onChange, disabled }: { paymentId: string; methods: PaymentMethod[] | null; value: string | null; onChange: (id: string) => void; disabled?: boolean }) {
  const pay = usePayments();
  const t = useT("app.payments.card");
  const common = useT("app.common");
  if (methods === null) return <Skeleton className="h-11 rounded-xl" />;
  return (
    <fieldset data-testid="payment-methods">
      <legend className="vc-legend">{t("cardLegend")}</legend>
      {methods.length === 0 && <p className="text-fs-14 text-muted">{t("noSavedCards")}</p>}
      {methods.length > 0 && (
        <div className="vc-rows">
          {methods.map((m) => (
            <label key={m.id} className="vc-row vc-opt">
              <input type="radio" name={`pay-method-${paymentId}`} checked={value === m.id} onChange={() => onChange(m.id)} disabled={disabled} />
              <Icon name="card" />
              <span className="min-w-0 flex-1">{methodText(m)}</span>
              {m.isDefault && <span className="badge shrink-0">{t("default")}</span>}
              <svg viewBox="0 0 16 16" className="vc-opt-check" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M3.5 8.4l3 3 6-6.4" /></svg>
            </label>
          ))}
        </div>
      )}
      <button type="button" className="btn btn-ghost btn-sm -ms-2.5 mt-1" disabled={disabled} onClick={async () => { const m = await pay.addMethod(); if (m) onChange(m.id); }}>
        <Icon name="plus" className="size-4" />{t("addCard")}
      </button>
    </fieldset>
  );
}

