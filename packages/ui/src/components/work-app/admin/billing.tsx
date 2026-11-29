"use client";
// Admin › Billing: plan (changes go through sales), seats (change via checkout), pooled credits, caps.
import { useState } from "react";
import type { AnalyticsOverview, OrgBilling } from "@hermes/client";
import { ORG_PLANS, pooledCreditsCents } from "@hermes/protocol";
import { Modal } from "../../ui";
import { useT } from "../../i18n/provider";
import { Glyph } from "../glyphs";
import { salesMailto } from "../../../lib/sales";
import { Btn, BtnLink, ErrorState, Meter, Pill, Section, dateShort, money, useAction, useLoad } from "../kit";
import { useWork } from "../org";
import { useSeatTopUp } from "../seat-payment";

export function BillingSection() {
  const t = useT("app.work.admin.billing");
  const { client, can } = useWork();
  const state = useLoad(async () => {
    const [billing, analytics] = await Promise.all([client.work.billing(), can("org.manage", "audit.read", "billing.manage") ? client.work.analytics().catch(() => null) : Promise.resolve(null)]);
    return { billing, analytics };
  }, [client]);
  if (state.error && !state.data) return <ErrorState error={state.error} onRetry={state.reload} />;
  if (!state.data) return <div className="space-y-4" aria-busy="true" aria-label={t("loading")}><div className="skel h-[180px] rounded-2xl" /><div className="skel h-[160px] rounded-2xl" /></div>;
  return <BillingView b={state.data.billing} a={state.data.analytics} onChange={state.reload} />;
}

function BillingView({ b, a, onChange }: { b: OrgBilling; a: AnalyticsOverview | null; onChange: () => Promise<void> }) {
  const t = useT("app.work.admin.billing");
  const c = useT("app.common");
  const { cur, toast, reload } = useWork();
  const plan = ORG_PLANS.find((p) => p.id === b.plan)!;
  const interval = b.interval ?? "month";
  const [seats, setSeats] = useState(b.seats);
  const [confirm, setConfirm] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const topUp = useSeatTopUp();
  const { busy, run } = useAction();
  const min = Math.max(b.seatsUsed, plan.minSeats);
  // seatPriceCents is per seat per billing period; show the monthly equivalent (annual = two months free).
  const perPeriod = b.seatPriceCents;
  const perSeat = perPeriod === null ? null : interval === "year" ? Math.round(perPeriod / 12) : perPeriod;
  const total = (n: number) => (perPeriod === null ? null : n * perPeriod);
  const spent = a?.spend.totalCents ?? null;

  return (
    <>
      <div className="card p-4" data-testid="billing-plan">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <p className="text-xs font-medium text-faint-text">{t("plan")}</p>
            <p className="wk-stat-v mt-1">{plan.name}</p>
            <p className="text-fs-13 text-muted mt-1" data-testid="billing-model">{t("model")}</p>
            <p className="text-fs-13 text-muted mt-1">
              {perSeat === null ? t("customPricing") : t("perSeat", { price: money(perSeat), interval })}
              {b.currentPeriodEnd && <>{" "}{t("renews", { date: dateShort(b.currentPeriodEnd) })}</>}
            </p>
          </div>
          <Pill tone={b.status === "active" || b.status === "trialing" ? "ok" : "warn"}>{b.status === "trialing" ? t("status.trial") : b.status === "active" ? t("status.active") : b.status ?? t("status.notStarted")}</Pill>
        </div>
        <div className="mt-5">
          <div className="mb-2 flex justify-between text-sm"><span>{t("seatsUsed", { used: b.seatsUsed, total: b.seats })}</span><span className="text-muted">{t("freeRoles")}</span></div>
          <Meter value={b.seatsUsed} max={b.seats} label={t("seatsUsedMeter")} />
        </div>
        {/* Plan and interval changes aren't self-serve (control answers 409 and points here), so this is where to ask. */}
        <div className="mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4" data-testid="billing-change-plan">
          <p className="text-fs-13 text-muted min-w-0 flex-1 basis-[220px]">{t("changePlan.body")}</p>
          <div className="flex flex-wrap gap-2">
            <BtnLink href="/pricing#work" kind="ghost" size="sm">{t("changePlan.compare")}</BtnLink>
            <a className="btn btn-secondary btn-sm" href={salesMailto(t("changePlan.subject", { org: cur.org.name }))}>{t("changePlan.contact")}</a>
          </div>
        </div>
      </div>

      <Section title={t("seats.title")} sub={t("seats.sub")}>
        <div className="card p-4 flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-2" role="group" aria-label={t("seats.number")}>
            <Btn kind="secondary" className="w-9 px-0" aria-label={t("seats.fewer")} disabled={seats <= min} onClick={() => setSeats((s) => Math.max(min, s - 1))}><Glyph name="minus" /></Btn>
            <label><span className="sr-only">{t("seats.label")}</span>
              <input type="number" inputMode="numeric" className="input tabular-nums !w-24 text-center text-fs-15 font-semibold" min={min} max={plan.maxSeats ?? undefined} value={seats}
                onChange={(e) => setSeats(Math.max(0, Math.floor(Number(e.target.value) || 0)))} data-testid="seat-input" />
            </label>
            <Btn kind="secondary" className="w-9 px-0" aria-label={t("seats.more")} disabled={!!plan.maxSeats && seats >= plan.maxSeats} onClick={() => setSeats((s) => s + 1)}><Glyph name="plus" /></Btn>
          </div>
          <div className="text-end">
            {total(seats) !== null && <p className="tabular-nums text-fs-15 font-semibold">{t.rich("seats.total", { amount: money(total(seats)!), interval, muted: (x) => <span className="text-sm font-normal text-muted">{x}</span> })}</p>}
            <p className="text-fs-13 text-muted">{seats === b.seats ? t("seats.noChange") : t(seats > b.seats ? "seats.deltaUp" : "seats.deltaDown", { delta: seats - b.seats })}</p>
          </div>
          <div className="w-full">
            {seats < min && <p className="field-help text-danger-text" role="alert">{t("seats.inUse", { count: b.seatsUsed })}</p>}
            {err && <p className="field-help text-danger-text" role="alert">{err}</p>}
            {b.status === "incomplete" && !topUp.paying && <p className="banner mt-2" data-testid="payment-due"><Glyph name="info" />{t("seats.paymentDue")}</p>}
          </div>
          <div className="flex w-full justify-end"><Btn kind="primary" disabled={seats === b.seats || seats < min} onClick={() => { setErr(null); setConfirm(true); }}>{t("seats.change")}</Btn></div>
        </div>
      </Section>

      <Section title={t("credits.title")} sub={t("credits.sub")}>
        <div className="card p-4 space-y-4">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <p className="wk-stat-v">{t.rich("credits.perMonth", { amount: money(b.pooledCreditsCents), muted: (x) => <span className="text-sm font-normal text-muted">{x}</span> })}</p>
              <p className="text-fs-13 text-muted">{t("credits.perSeat", { amount: money(pooledCreditsCents(b.plan)) })}</p>
            </div>
            {spent !== null && <p className="text-sm">{t.rich("credits.used", { amount: money(spent), num: (x) => <span className="tabular-nums font-medium">{x}</span>, muted: (x) => <span className="text-muted">{x}</span> })}</p>}
          </div>
          {spent !== null && <Meter value={spent} max={b.pooledCreditsCents} label={t("credits.usedMeter")} />}
          <div className="flex items-start gap-3 rounded-2xl bg-[var(--hover)] px-4 py-3">
            <Glyph name="shieldCheck" className="mt-0.5 size-5 shrink-0 text-success" />
            <div className="text-sm">
              <p className="font-medium">{t("credits.capsState", { caps: b.caps.enabled ? "on" : "off", overage: b.caps.overage ? "on" : "off" })}</p>
              <p className="text-fs-13 text-muted">{b.caps.enabled && !b.caps.overage ? t("credits.capsOn") : b.caps.overage ? t("credits.overage") : t("credits.noLimit")}</p>
            </div>
          </div>
        </div>
      </Section>

      <Modal open={confirm} onClose={() => setConfirm(false)} size="sm" title={t("confirm.title", { count: seats })}
        description={total(seats) !== null ? t("confirm.description", { price: money(total(seats)!), interval }) : undefined}
        footer={<><Btn kind="ghost" onClick={() => setConfirm(false)}>{c("cancel")}</Btn><Btn kind="primary" busy={busy === "seats"} onClick={() => run("seats", async () => {
          const paid = topUp.buy({ plan: b.plan, seats, interval });
          setConfirm(false);
          if (await paid) toast(t("confirm.done", { count: seats }), "success");
          await Promise.all([onChange(), reload()]);
        }, (m) => { setErr(m); setConfirm(false); })}>{t("confirm.confirm")}</Btn></>}>
        <p className="text-sm text-muted">{seats > b.seats ? t("confirm.added") : t("confirm.removed")}</p>
      </Modal>
      {topUp.sheet}
    </>
  );
}
