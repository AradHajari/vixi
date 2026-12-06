"use client";
// Plan & billing (docs/BILLING.md): current plan + status, card, change / cancel / resume, plans, invoices, activity.
// A paid plan always starts on a saved card (Payment Element / test cards), then a 1-month free trial when eligible.
// Activity here is tokens and requests only. Today's AI allowance (amount left, reset time) lives in Settings → Usage
// (usage/usage-section.tsx), because the owner decided on 2026-11-08 that costs are shown; there are no model names.
import Link from "../../platform/router";
import { useRouter, useSearchParams } from "../../platform/router";
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { HermesApiError, isUpgradeRequired, startPlan, switchPlan, type PlanCheckoutDeps } from "@hermes/client";
import { allInputTokens } from "../../lib/usage-totals";
import type { Billing, BillingInterval, BillingInvoice, PaidPlanId, PaymentMethod, PlanId, PlanInfo, UsageReport } from "@hermes/protocol";
import {
  classifyChange, formatPlanPrice, hasFeature, paymentsTestMode, planDef, PUBLIC_PLANS, TRIAL_DAYS, trialDaysLeft, trialFor, yearlySavingMinor, type GatedFeature,
} from "@hermes/protocol";
import { errorMessage } from "../../lib/hermes";
import { planLevel, upgradeMessage } from "../../lib/proto-text";
import { getStripe } from "../../lib/stripe";
import { usePlanCopy } from "../plan-cards";
import { ErrorBox, Modal, Skeleton, Spinner, cx } from "../ui";
import { useApp } from "./app-root";
import { EmptyCard, PageFrame, PageHead, Row, Rows, RowsSkeleton, Section, Seg } from "./pages-ui";
import "./money.css";
import { storeManagedSource, storeManagedText } from "../../lib/billing-source";
import { brandCopy } from "../../lib/format";
import { useLocale, useT } from "../i18n/provider";
import { isSelfHosted } from "../../lib/edition";
import { formatDay } from "./billing-banner";
import { Icon } from "./icons";
import { TEST_CARDS, methodText } from "./payments";
import { TestModeBadge } from "./test-mode-badge";

const StripeSetup = lazy(() => import("./stripe-setup"));

class Cancelled extends Error {}

/** Billing actions (change, cancel, resume, card, checkout) replace each other's toast instead of stacking. */
const BILLING_TOAST = { key: "billing" };
const INCLUDED_KEY = "vixi.billing.included";

const per = (i: BillingInterval | null): "year" | "month" => (i === "year" ? "year" : "month");

function StatusBadge({ b }: { b: Billing }) {
  const t = useT("app.billing.status");
  const [tone, label] =
    b.complimentary ? ["accent", t("complimentary")]
      : b.status === "trialing" ? ["accent", t("trial", { days: trialDaysLeft(b) ?? 0 })]
        : b.status === "past_due" ? ["danger", t("pastDue")]
          : b.cancelAtPeriodEnd ? ["warn", t("endsSoon")]
            : b.status === "active" ? ["success", t("active")]
              : b.status === "canceled" ? ["muted", t("ended")] : ["muted", t("free")];
  return <span className={cx("badge", tone !== "muted" && `badge-${tone}`)} data-testid="billing-status">{label}</span>;
}

/** Inline upgrade prompt for a gated feature (settings, connections). */
export function UpgradePrompt({ feature, className, message }: { feature: GatedFeature; className?: string; message?: string }) {
  const { billing } = useApp();
  const t = useT("app.billing");
  // A self-hosted server has nothing to upgrade to: what it said still shows, without the offer.
  if (isSelfHosted()) return message ? <p className={cx("text-fs-13 text-muted", className)}>{brandCopy(message)}</p> : null;
  const target = "pro";
  const href = billing && billing.plan !== "free" ? "/app/billing#plans" : `/app/billing?start=${target}&interval=month`;
  return (
    <p className={cx("flex items-start gap-2 text-fs-13 text-muted", className)} data-testid={`upgrade-${feature}`}>
      <Icon name="lock" className="mt-px size-4 shrink-0" />
      <span className="min-w-0">
        {brandCopy(message || upgradeMessage(feature, true))}{" "}
        <Link href={href} className="link whitespace-nowrap font-medium">{billing?.trialEligible !== false ? t("tryPro") : t("upgradePro")}</Link>
      </span>
    </p>
  );
}
export function useHasFeature(f: GatedFeature): boolean | null {
  const { billing } = useApp();
  return billing ? hasFeature(billing.plan, f) : null;
}

/** Plans exist only on Vixi Cloud: elsewhere an old link to this page opens Settings. */
export function BillingPage() {
  const router = useRouter();
  const none = isSelfHosted();
  useEffect(() => { if (none) router.replace("/app/settings"); }, [none, router]);
  return none ? null : <BillingView />;
}

function BillingView() {
  const { client, h, billing, setBilling, reloadBilling, toast, instance } = useApp();
  const t = useT("app.billing");
  const ux = useT("app.pagesUx");
  const tp = useT("app.paymentsPage");
  const ti = (k: "date" | "status" | "amount") => (t.has(`invoices.col.${k}`) ? t(`invoices.col.${k}`) : { date: "Date", status: "Status", amount: "Amount" }[k]);
  const payConfig = h.config?.payments ?? null;
  const plans: readonly PlanInfo[] = h.config?.plans ?? PUBLIC_PLANS;
  const [interval, setPeriod] = useState<BillingInterval>("month");
  const [checkout, setCheckout] = useState<{ plan: PaidPlanId; interval: BillingInterval } | null>(null);
  const [change, setChange] = useState<{ plan: PlanId; interval: BillingInterval } | null>(null);
  const [cardPicker, setCardPicker] = useState(false);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [invoices, setInvoices] = useState<BillingInvoice[] | null>(null);
  const [usage, setUsage] = useState<UsageReport | null | undefined>(undefined);
  const [noTrial, setNoTrial] = useState<{ message: string; done: (ok: boolean) => void } | null>(null);
  const [bank, setBank] = useState<{ kind: "setup" | "payment"; done: (r: "complete" | "fail" | null) => void } | null>(null);
  const started = useRef(false);
  const search = useSearchParams();
  // What each plan includes is folded at rest; the choice is remembered on this device (read after mount: no hydration mismatch).
  const [included, setIncluded] = useState(false);
  useEffect(() => { try { setIncluded(localStorage.getItem(INCLUDED_KEY) === "1"); } catch { /* storage blocked */ } }, []);
  const toggleIncluded = () => setIncluded((v) => { try { localStorage.setItem(INCLUDED_KEY, v ? "0" : "1"); } catch { /* storage blocked */ } return !v; });
  // Saved cards: whether any of them can still start a free trial (the plan buttons say "Start free trial" only then).
  const { methods } = useMethods();

  const loadInvoices = useCallback(() => client.invoices().then(setInvoices, () => setInvoices([])), [client]);
  useEffect(() => { void loadInvoices(); client.billingUsage(30).then(setUsage, () => setUsage(null)); }, [client, loadInvoices]);
  useEffect(() => { if (billing?.interval) setPeriod(billing.interval); }, [billing?.interval]);
  // Sign-up with a plan (or an upgrade link) lands on /app/billing?start=plus&interval=month: open the checkout once.
  useEffect(() => {
    if (!billing || started.current) return;
    const q = search;
    const start = q.get("start");
    if (!start) return;
    started.current = true;
    // Drop ?start without a router navigation (that would remount this page and lose the open checkout).
    window.history.replaceState(window.history.state, "", "/app/billing");
    if ((start === "plus" || start === "pro") && billing.plan === "free" && !billing.complimentary) {
      const iv = q.get("interval") === "year" ? "year" : "month";
      setPeriod(iv);
      setCheckout({ plan: start, interval: iv });
    }
  }, [billing, search]);

  const deps = useMemo<PlanCheckoutDeps>(() => ({
    subscribe: (b) => client.subscribe(b),
    changePlan: (p, i) => client.changePlan(p, i),
    syncBilling: (b) => client.syncBilling(b),
    // Fallback only (the checkout already shows "charged today" for a card without a trial): the trial became
    // unavailable meanwhile. The checkout button isn't busy while the user decides.
    confirmNoTrial: async (message) => {
      setBusy(null);
      try { return await new Promise<boolean>((done) => setNoTrial({ message, done })); } finally { setBusy("checkout"); }
    },
    confirmIntent: async (clientSecret, kind) => {
      if (payConfig?.processor === "stripe" && payConfig.publishableKey) {
        const stripe = await getStripe(payConfig.publishableKey);
        if (!stripe) throw new Error(t("errors.bankLoad"));
        const r = await stripe.handleNextAction({ clientSecret });
        if (r.error) throw new Error(r.error.message ?? t("errors.bankNotConfirmed"));
        return undefined;
      }
      const r = await new Promise<"complete" | "fail" | null>((done) => setBank({ kind, done }));
      if (!r) throw new Cancelled(t("errors.bankLater"));
      return r;
    },
  }), [client, payConfig, t]);

  async function run(key: string, fn: () => Promise<Billing | void>, ok?: string | ((b: Billing | void) => string)) {
    setBusy(key); setError(null);
    try {
      const b = await fn();
      if (b) setBilling(b);
      if (ok) toast(typeof ok === "function" ? ok(b) : ok, "success", BILLING_TOAST);
      void loadInvoices();
      // The instance applies the plan's default model right away instead of within a minute.
      if (instance.status === "running") client.refreshInstanceSettings().catch(() => undefined);
      return true;
    } catch (e) {
      if (!(e instanceof Cancelled)) setError(errorMessage(e));
      else toast(e.message, "info", BILLING_TOAST);
      void reloadBilling();
      return false;
    } finally { setBusy(null); }
  }

  if (!billing) {
    return (
      <PageFrame wide>
        <PageHead title={t("title")} lead={t("description")} />
        <div className="mt-8" aria-label={t("title")}><RowsSkeleton rows={2} /></div>
      </PageFrame>
    );
  }
  const b = billing;
  const d = planDef(b.plan);
  // A plan bought in the App Store / Google Play is managed there: every Stripe action answers 409 store_managed.
  const store = b.complimentary ? null : storeManagedSource(b);
  const paid = b.plan !== "free" && !b.complimentary && b.status !== "canceled" && !store;

  const planAction = (p: PlanInfo) => {
    if (b.complimentary || store) return null;
    const isCurrent = p.id === b.plan && (p.id === "free" || b.interval === interval) && b.status !== "canceled";
    if (isCurrent) return { label: b.scheduledChange || b.cancelAtPeriodEnd ? t("plan.keep") : t("plan.current"), current: true, disabled: !(b.scheduledChange || b.cancelAtPeriodEnd), onClick: !(b.scheduledChange || b.cancelAtPeriodEnd) ? undefined : () => run("keep", () => switchPlan(deps, b.plan, b.interval ?? interval), t("toast.keeping")), testId: `choose-${p.id}` };
    if (!paid) {
      if (p.id === "free") return null;
      const trial = b.trialEligible && (!methods?.length || methods.some((m) => m.trialAvailable !== false));
      return { label: trial ? t("plan.startTrial") : t("plan.subscribe", { plan: p.name }), primary: true, onClick: () => setCheckout({ plan: p.id as PaidPlanId, interval }), testId: `choose-${p.id}` };
    }
    if (p.id === "free") return { label: t("plan.switchFree"), onClick: () => setConfirmCancel(true), testId: "choose-free" };
    const kind = classifyChange({ plan: b.plan, interval: b.interval }, { plan: p.id, interval });
    return { label: kind === "upgrade" ? t("plan.upgradeTo", { plan: p.name }) : t("plan.switchTo", { plan: p.name }), primary: kind === "upgrade", onClick: () => setChange({ plan: p.id, interval }), testId: `choose-${p.id}` };
  };

  const changing = !!(b.scheduledChange || b.cancelAtPeriodEnd);
  const card = b.paymentMethod;

  return (
    <PageFrame wide>
      <PageHead title={t("title")} lead={t("description")} actions={paymentsTestMode(payConfig) ? <TestModeBadge config={payConfig} /> : undefined} />
      {instance.status !== "running" && (
        <p className="note mt-4" role="status"><Spinner className="size-3.5" /><span>{t("gettingReady")}{" "}<Link href="/app" className="link">{t("openChat")}</Link></span></p>
      )}
      {error && <div className="mt-4"><ErrorBox>{error}</ErrorBox></div>}

      {/* The sentence about a free or provided plan waits behind the "i": the row itself says the plan in one line. */}
      <Section id="current" title={t("yourPlan")} testid="current-plan" info={b.complimentary ? t("complimentary") : b.status === "free" && !store ? (b.trialEligible ? t("freeLineTrial") : t("freeLine")) : undefined}>
        <Rows>
          <div className="group-row mn-method">
            <span aria-hidden className="tile"><Icon name="sparkle" /></span>
            <div className="pg-row-text">
              <p className="mn-plan-now"><span data-testid="plan-name">{t("planName", { plan: d.name })}</span><StatusBadge b={b} /></p>
              <div className="mn-lines" data-testid="plan-details">
                <p>{b.interval && paid ? t("intelligenceBilled", { level: planLevel(d.id), interval: b.interval }) : t("intelligence", { level: planLevel(d.id) })}</p>
                {b.complimentary && <p>{ux("planGift")}</p>}
                {store && <p data-testid="store-managed">{storeManagedText(store)}</p>}
                {b.status === "canceled" && (
                  <p data-testid="ended-line">{b.endedReason === "payment_failed" ? t("endedPaymentLine", { date: formatDay(b.endedAt) }) : t("endedLine", { date: formatDay(b.endedAt) })}</p>
                )}
                {b.status === "trialing" && !b.cancelAtPeriodEnd && b.nextCharge && (
                  <p data-testid="trial-line">{t.rich("trialLine", { date: formatDay(b.trialEndsAt), price: formatPlanPrice(b.nextCharge.amountMinor), interval: per(b.scheduledChange?.interval ?? b.interval), b: (c) => <strong>{c}</strong> })}</p>
                )}
                {b.status === "active" && !b.cancelAtPeriodEnd && b.nextCharge && <p>{t.rich("renewsLine", { date: formatDay(b.nextCharge.at), price: formatPlanPrice(b.nextCharge.amountMinor), b: (c) => <strong>{c}</strong> })}</p>}
                {b.status === "past_due" && (
                  <p className="is-danger" data-testid="past-due-line">
                    {b.pastDue?.retryAt && b.pastDue.endsAt
                      ? t.rich("pastDueLineRetry", { retry: formatDay(b.pastDue.retryAt), date: formatDay(b.pastDue.endsAt), b: (c) => <strong>{c}</strong> })
                      : b.pastDue?.endsAt
                        ? t.rich("pastDueLineBy", { date: formatDay(b.pastDue.endsAt), b: (c) => <strong>{c}</strong> })
                        : t("pastDueLine")}
                  </p>
                )}
                {b.cancelAtPeriodEnd && <p data-testid="ends-line">{t.rich("endsLine", { date: formatDay(b.currentPeriodEnd), b: (c) => <strong>{c}</strong> })}</p>}
                {b.scheduledChange && (
                  <p data-testid="scheduled-line">{t.rich("scheduledLine", { plan: planDef(b.scheduledChange.plan).name, interval: b.scheduledChange.interval === "year" ? "year" : "month", date: formatDay(b.scheduledChange.at), b: (c) => <strong>{c}</strong> })}</p>
                )}
              </div>
            </div>
            {(paid || store?.manage?.url) && (
              <div className="pg-row-end mn-actions">
                {store?.manage?.url && <a href={store.manage.url} target="_blank" rel="noopener noreferrer" className="btn btn-secondary btn-sm">{t("manageIn", { store: store.provider === "apple" ? "apple" : "google" })}</a>}
                {paid && <a href="#plans" className="btn btn-secondary btn-sm">{t("changePlan")}</a>}
                {paid && (b.cancelAtPeriodEnd
                  ? <button type="button" className="btn btn-primary btn-sm" disabled={busy === "resume"} onClick={() => run("resume", () => client.resumePlan(), (nb) => (nb && nb.scheduledChange
                    ? t("toast.continueSwitch", { plan: planDef(nb.scheduledChange.plan).name, date: formatDay(nb.scheduledChange.at) })
                    : t("toast.continue")))} data-testid="resume-plan">{busy === "resume" && <Spinner />}{t("resumePlan")}</button>
                  : <button type="button" className="btn btn-ghost btn-sm mn-quiet-danger" onClick={() => setConfirmCancel(true)} data-testid="cancel-plan">{t("cancelPlan")}</button>)}
              </div>
            )}
          </div>
          {paid && (
            <div className="group-row mn-method">
              <span aria-hidden className="tile"><Icon name="card" /></span>
              <span className="pg-row-text" data-testid="billing-card">
                <span className="group-title">
                  {card ? t.rich("chargedTo", { label: card.label, b: (c) => <>{c}</> }) : t("noCard")}
                </span>
                {card?.expMonth && card.expYear && <span className="group-detail">{tp("methods.expires", { date: `${String(card.expMonth).padStart(2, "0")}/${String(card.expYear).slice(-2)}` })}</span>}
              </span>
              <span className="pg-row-end mn-actions">
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => setCardPicker(true)} data-testid="change-card">{t("changeCard")}</button>
                {payConfig?.processor === "stripe" && <button type="button" className="btn btn-ghost btn-sm" disabled={busy === "portal"} onClick={() => run("portal", async () => { window.location.assign((await client.billingPortal()).url); })}>{t("billingDetails")}</button>}
              </span>
            </div>
          )}
        </Rows>
      </Section>

      <Section
        id="plans" title={t("plans")} className="mn-plans-sec"
        info={<><span className="block">{t("pricesNote")}</span><span className="mt-1 block">{t("work.body")}</span></>}
        action={<div className="mn-plans-tools">
          <button type="button" className="btn btn-ghost btn-sm" aria-expanded={included} aria-controls={plans.map((p) => `plan-${p.id}-more`).join(" ")} onClick={toggleIncluded} data-testid="plans-more">
            {ux("planIncluded")}<Icon name="chevron-down" className="mn-chev" />
          </button>
          <IntervalSeg value={interval} onChange={setPeriod} />
        </div>}
      >
        <PlanGrid interval={interval} current={b.status === "canceled" ? "free" : b.plan} highlightCurrent={paid || changing} plans={plans} action={planAction} open={included} />
      </Section>

      <aside aria-label={t("work.label")} data-testid="work-teaser" className="mt-3">
        <Rows>
          <Row icon="people" title={t("work.title")} wrap>
            <Link href="/enterprise" className="btn btn-secondary btn-sm" title={t("work.body")}>{t("work.link")}</Link>
          </Row>
        </Rows>
      </aside>

      <Section id="activity" title={t("activity.title")} info={t("activity.description")}>
        <ActivitySummary usage={usage} />
      </Section>

      <Section
        id="invoices" title={t("invoices.title")}
        info={<>
          <span className="block">{t("invoices.description")}{invoices?.length === 0 && <> {t("invoices.emptyBody")}</>}</span>
          <span className="mt-1 block">{t.rich("questions", { link: (c) => <Link href="/terms#fees" className="link">{c}</Link> })}</span>
        </>}
      >
        {invoices === null && <RowsSkeleton rows={2} />}
        {invoices?.length === 0 && <EmptyCard icon="receipt" title={t("invoices.emptyTitle")} />}
        {invoices && invoices.length > 0 && (
          <div className="table-wrap vx-fade">
            <table className="table mn-invoices">
              <thead>
                <tr><th>{ti("date")}</th><th className="mn-hide-sm">{t("invoices.fallback")}</th><th>{ti("status")}</th><th className="num">{ti("amount")}</th><th><span className="sr-only">{t("invoices.view")}</span></th></tr>
              </thead>
              <tbody data-testid="invoice-list">
                {invoices.map((i) => (
                  <tr key={i.id} data-testid="invoice-row">
                    <td className="whitespace-nowrap font-medium">{formatDay(i.date)}</td>
                    <td className="mn-hide-sm text-muted">{i.number ?? t("invoices.fallback")}</td>
                    <td><span className={cx("badge", i.status === "paid" ? "badge-success" : i.status === "open" && "badge-warn")}>{i.status === "paid" ? t("invoices.paid") : i.status === "open" ? t("invoices.due") : i.status === "void" ? t("invoices.void") : t("invoices.unpaid")}</span></td>
                    <td className="num">{formatPlanPrice(i.amountMinor, i.currency)}</td>
                    <td>
                      {i.hostedUrl && <a href={i.hostedUrl} target="_blank" rel="noopener noreferrer" className="btn btn-ghost btn-sm">{t("invoices.view")}</a>}
                      {i.pdfUrl && <a href={i.pdfUrl} target="_blank" rel="noopener noreferrer" className="btn btn-ghost btn-sm" data-testid="invoice-pdf">{t("invoices.pdf")}</a>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Section>

      <CheckoutDialog
        open={!!checkout} plan={checkout?.plan ?? "plus"} interval={checkout?.interval ?? "month"} billing={b}
        onClose={() => setCheckout(null)}
        onStart={async (pmId, trial) => {
          const c = checkout!;
          // No trial for this card/account: the checkout already said "charged today", so don't ask again.
          const ok = await run("checkout", async () => {
            const r = await startPlan(deps, c.plan, c.interval, pmId, !trial);
            if (r.status === "cancelled") throw new Cancelled(t("toast.noPlan"));
            return r.billing;
          }, (nb) => (nb && nb.status === "trialing" ? t("toast.trialStarted", { plan: planDef(c.plan).name }) : t("toast.onPlan", { plan: planDef(c.plan).name })));
          if (ok) setCheckout(null);
          return ok;
        }}
        busy={busy === "checkout"} error={busy === null && checkout ? error : null}
      />
      <ChangeDialog
        change={change} billing={b} busy={busy === "change"}
        onClose={() => setChange(null)}
        onConfirm={async () => {
          const c = change!;
          const kind = classifyChange({ plan: b.plan, interval: b.interval }, c);
          const ok = await run("change", () => switchPlan(deps, c.plan, c.interval), kind === "upgrade" ? t("toast.onPlanNow", { plan: planDef(c.plan).name }) : t("toast.willSwitch", { date: formatDay(b.currentPeriodEnd) }));
          if (ok) setChange(null);
        }}
      />
      <CardPickerDialog
        open={cardPicker} current={b.paymentMethod?.id ?? null} busy={busy === "card"}
        onClose={() => setCardPicker(false)}
        onPick={async (id) => { if (await run("card", () => client.setBillingPaymentMethod(id), t("toast.cardUpdated"))) setCardPicker(false); }}
      />
      <Modal
        open={confirmCancel} size="sm" onClose={() => setConfirmCancel(false)} title={b.status === "trialing" ? t("cancel.titleTrial") : t("cancel.title", { plan: d.name })}
        description={<>
          {b.status === "trialing"
            ? t("cancel.descriptionTrial", { plan: d.name, date: formatDay(b.currentPeriodEnd) })
            : t("cancel.description", { plan: d.name, date: formatDay(b.currentPeriodEnd) })}
          {b.scheduledChange && (
            <span className="mt-2 block" data-testid="cancel-scheduled-note">{t("cancel.scheduledNote", { plan: planDef(b.scheduledChange.plan).name, date: formatDay(b.scheduledChange.at) })}</span>
          )}
        </>}
        footer={<>
          <button type="button" className="btn btn-ghost" onClick={() => setConfirmCancel(false)}>{t("cancel.keep")}</button>
          <button type="button" className="btn btn-danger" data-testid="confirm-cancel" disabled={busy === "cancel"} onClick={async () => { if (await run("cancel", () => client.cancelPlan(), t("toast.willEnd"))) setConfirmCancel(false); }}>{busy === "cancel" && <Spinner />}{t("cancelPlan")}</button>
        </>}
      />
      <Modal
        open={!!noTrial} size="sm" onClose={() => { noTrial?.done(false); setNoTrial(null); }} title={t("noTrial.title")}
        description={noTrial ? brandCopy(noTrial.message) : undefined}
        footer={<>
          <button type="button" className="btn btn-ghost" onClick={() => { noTrial?.done(false); setNoTrial(null); }}>{t("notNow")}</button>
          <button type="button" className="btn btn-primary" data-testid="confirm-no-trial" onClick={() => { noTrial?.done(true); setNoTrial(null); }}>{t("noTrial.subscribeNow")}</button>
        </>}
      />
      <Modal
        open={!!bank} size="sm" onClose={() => { bank?.done(null); setBank(null); }}
        title={t("bank.title")}
        description={t("bank.description")}
        footer={<>
          <button type="button" className="btn btn-ghost" onClick={() => { bank?.done("fail"); setBank(null); }} data-testid="bank-fail">{t("bank.fail")}</button>
          <button type="button" className="btn btn-primary" onClick={() => { bank?.done("complete"); setBank(null); }} data-testid="bank-complete">{t("bank.complete")}</button>
        </>}
      >
        <p className="text-fs-14 text-muted" data-testid="bank-dialog">{bank?.kind === "setup" ? t("bank.setup") : t("bank.payment")}</p>
      </Modal>
    </PageFrame>
  );
}

// ---------------------------------------------------------------- cards (shared by checkout + change card)

function useMethods() {
  const { client, methodsVersion } = useApp();
  const [methods, setMethods] = useState<PaymentMethod[] | null>(null);
  const reload = useCallback(() => client.paymentMethods().then(setMethods, () => setMethods([])), [client]);
  useEffect(() => { void reload(); }, [reload, methodsVersion]);
  return { methods, reload };
}

function CardChooser({ selected, onSelect, onAdded, showTrial = false }: {
  selected: string | null; onSelect: (m: PaymentMethod) => void; onAdded: (m: PaymentMethod) => void;
  /** Tag cards that can't start a free trial any more (checkout for a trial-eligible account). */
  showTrial?: boolean;
}) {
  const { client, h } = useApp();
  const t = useT("app.billing.cards");
  const cardsT = useT("app.payments.addMethod");
  const config = h.config?.payments ?? null;
  const { methods, reload } = useMethods();
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { if (methods && methods.length === 0) setAdding(true); }, [methods]);
  // Default selection, and keep the selected card's details (trialAvailable) current when the list reloads.
  useEffect(() => {
    if (!methods?.length) return;
    const cur = selected ? methods.find((m) => m.id === selected) : null;
    if (!selected) onSelect(methods.find((m) => m.isDefault) ?? methods[0]!);
    else if (cur) onSelect(cur);
  }, [methods, selected, onSelect]);
  const added = async (m: PaymentMethod) => { await reload(); setAdding(false); onSelect(m); onAdded(m); };
  async function addFake(card: "visa" | "visa_3ds" | "declined") {
    setBusy(card); setError(null);
    try { const s = await client.setupPaymentMethod("web", "off_session"); await added(await client.syncPaymentMethod(s.setupIntentId, card)); }
    catch (e) { setError(errorMessage(e)); } finally { setBusy(null); }
  }
  if (methods === null) return <RowsSkeleton rows={1} />;
  return (
    <div className="grid gap-3" data-testid="card-chooser">
      {methods.length > 0 && (
        <div role="radiogroup" aria-label={t("label")} className="group">
          {methods.map((m) => (
            <button key={m.id} type="button" role="radio" aria-checked={selected === m.id && !adding} onClick={() => { setAdding(false); onSelect(m); }} data-testid={`pick-card-${m.last4}`} className="group-row">
              <span aria-hidden className="tile"><Icon name="card" /></span>
              <span className="pg-row-text">
                <span className="group-title">{methodText(m)}</span>
                {(m.isDefault || (showTrial && m.trialAvailable === false)) && (
                  <span className="group-detail">
                    {m.isDefault && t("default")}{m.isDefault && showTrial && m.trialAvailable === false && " · "}
                    {showTrial && m.trialAvailable === false && <span data-testid="card-trial-used">{t("trialUsed")}</span>}
                  </span>
                )}
              </span>
              <Icon name="check" className="mn-pick-check" strokeWidth={2.2} />
            </button>
          ))}
        </div>
      )}
      {methods.length > 0 && !adding && <div><button type="button" className="btn btn-ghost btn-sm" onClick={() => setAdding(true)} data-testid="add-new-card"><Icon name="plus" className="size-3.5" strokeWidth={2.2} />{t("useNew")}</button></div>}
      {adding && (
        <div className="card mn-add vx-fade">
          {config?.processor === "fake" && (
            <div className="grid gap-2" role="group" aria-label={cardsT("testCards")}>
              <p className="text-fs-13 text-muted">{cardsT("descriptionTest")}</p>
              {TEST_CARDS.map((c) => (
                <button key={c.card} type="button" className="btn btn-secondary btn-block" disabled={!!busy} onClick={() => addFake(c.card)} data-testid={`test-card-${c.card}`}>
                  {busy === c.card ? <Spinner /> : <Icon name="card" className="size-4" />}{cardsT(`cards.${c.card}.label`)}
                </button>
              ))}
            </div>
          )}
          {config?.processor === "stripe" && config.publishableKey && (
            <Suspense fallback={<div className="grid gap-3" aria-hidden><Skeleton className="h-11 rounded-[12px]" /><Skeleton className="h-11 rounded-[12px]" /></div>}>
              <StripeSetup publishableKey={config.publishableKey} usage="off_session" returnPath="/app/billing" submitLabel={t("save")} onSaved={(m) => void added(m)} onCancel={() => setAdding(methods.length === 0)} />
            </Suspense>
          )}
          {(!config?.processor || (config.processor === "stripe" && !config.publishableKey)) && <p className="text-fs-14 text-muted">{t("unavailable")}</p>}
          {error && <ErrorBox>{error}</ErrorBox>}
        </div>
      )}
      <p className="note"><Icon name="lock" />{t("note")}</p>
    </div>
  );
}

function CheckoutDialog({ open, plan, interval, billing, onClose, onStart, busy, error }: {
  open: boolean; plan: PaidPlanId; interval: BillingInterval; billing: Billing; busy: boolean; error: string | null;
  onClose: () => void; onStart: (paymentMethodId: string, trial: boolean) => Promise<boolean>;
}) {
  const t = useT("app.billing.checkout");
  const [pm, setPm] = useState<PaymentMethod | null>(null);
  useEffect(() => { if (!open) setPm(null); }, [open]);
  const d = planDef(plan);
  const price = formatPlanPrice(d.prices[interval]);
  const firstCharge = new Date(Date.now() + TRIAL_DAYS * 86_400_000).toISOString();
  // One trial per account AND per card: the summary follows the selected card, live.
  const trial = trialFor(billing, pm);
  const cardUsed = billing.trialEligible && !trial;
  return (
    <Modal open={open} onClose={onClose} dismissable={!busy} size="lg"
      title={trial ? t("titleTrial", { plan: d.name }) : t("title", { plan: d.name })}
      description={t("summary", { level: planLevel(d.id), price, interval: per(interval) })}
      footer={<>
        <button type="button" className="btn btn-ghost" onClick={onClose} disabled={busy}>{t("notNow")}</button>
        <button type="button" className="btn btn-primary" disabled={!pm || busy} onClick={() => pm && void onStart(pm.id, trial)} data-testid="start-trial">{busy && <Spinner />}{trial ? t("startTrial") : t("payAndSubscribe", { price })}</button>
      </>}>
      <div className="grid gap-4" data-testid="checkout">
        <div>
          <dl className="mn-stats mn-stats-inset" data-stack="true">
            <div className="mn-stat"><dt>{t("dueToday")}</dt><dd data-testid="checkout-due-today">{trial ? formatPlanPrice(0) : price}</dd></div>
            <div className="mn-stat"><dt>{trial ? t("thenFrom", { date: formatDay(firstCharge) }) : t("renews")}</dt><dd>{t("pricePer", { price, interval: per(interval) })}</dd></div>
          </dl>
          <p className="field-help" data-testid="checkout-terms">
            {trial
              ? t("termsTrial", { date: formatDay(firstCharge), interval: per(interval) })
              : t("terms", { interval: per(interval) })}
          </p>
        </div>
        {cardUsed && <p className="note" role="status" data-testid="checkout-card-no-trial"><Icon name="info" />{t("cardNoTrial", { plan: d.name, price, interval: per(interval) })}</p>}
        <div>
          <p className="label">{t("card")}</p>
          <CardChooser selected={pm?.id ?? null} onSelect={setPm} onAdded={() => undefined} showTrial={billing.trialEligible} />
        </div>
        {!pm && <p className="text-fs-13 text-muted" role="status" data-testid="checkout-need-card">{trial ? t("needCardTrial") : t("needCard")}</p>}
        {error && <ErrorBox>{error}</ErrorBox>}
        <p className="text-fs-13 text-muted">{t.rich("agree", { link: (c) => <Link href="/terms#fees" className="link" target="_blank">{c}</Link> })}</p>
      </div>
    </Modal>
  );
}

function ChangeDialog({ change, billing: b, busy, onClose, onConfirm }: {
  change: { plan: PlanId; interval: BillingInterval } | null; billing: Billing; busy: boolean; onClose: () => void; onConfirm: () => void;
}) {
  const t = useT("app.billing.change");
  const common = useT("app.common");
  if (!change) return <Modal open={false} onClose={onClose} title="" />;
  const kind = classifyChange({ plan: b.plan, interval: b.interval }, change);
  const to = planDef(change.plan);
  const price = formatPlanPrice(to.prices[change.interval]);
  const text = kind === "upgrade"
    ? b.status === "trialing"
      ? t("upgradeTrial", { plan: to.name, date: formatDay(b.trialEndsAt), price, interval: per(change.interval) })
      : t("upgrade", { plan: to.name, price, interval: per(change.interval) })
    : t("downgrade", { current: planDef(b.plan).name, date: formatDay(b.currentPeriodEnd), plan: to.name, price, interval: per(change.interval) });
  return (
    <Modal open onClose={onClose} dismissable={!busy} size="sm" title={kind === "upgrade" ? t("titleUpgrade", { plan: to.name }) : t("titleSwitch", { plan: to.name })} description={text}
      footer={<>
        <button type="button" className="btn btn-ghost" onClick={onClose} disabled={busy}>{common("cancel")}</button>
        <button type="button" className="btn btn-primary" onClick={onConfirm} disabled={busy} data-testid="confirm-change">{busy && <Spinner />}{kind === "upgrade" ? t("upgradeNow") : t("switchAtEnd")}</button>
      </>} />
  );
}

function CardPickerDialog({ open, current, busy, onClose, onPick }: { open: boolean; current: string | null; busy: boolean; onClose: () => void; onPick: (id: string) => void }) {
  const t = useT("app.billing.cardPicker");
  const common = useT("app.common");
  const [pm, setPm] = useState<string | null>(current);
  useEffect(() => { if (open) setPm(current); }, [open, current]);
  const pick = useCallback((m: PaymentMethod) => setPm(m.id), []);
  return (
    <Modal open={open} onClose={onClose} dismissable={!busy} title={t("title")} description={t("description")}
      footer={<>
        <button type="button" className="btn btn-ghost" onClick={onClose} disabled={busy}>{common("cancel")}</button>
        <button type="button" className="btn btn-primary" disabled={!pm || pm === current || busy} onClick={() => pm && onPick(pm)} data-testid="use-card">{busy && <Spinner />}{t("use")}</button>
      </>}>
      {open && <CardChooser selected={pm} onSelect={pick} onAdded={() => undefined} />}
    </Modal>
  );
}

// ---------------------------------------------------------------- plans

function IntervalSeg({ value, onChange }: { value: BillingInterval; onChange: (v: BillingInterval) => void }) {
  const { t } = usePlanCopy();
  return (
    <Seg<BillingInterval>
      hug value={value} onChange={onChange} label={t("interval.aria")}
      options={[
        { value: "month", label: t("interval.month"), testid: "interval-month" },
        { value: "year", label: <>{t("interval.year")}<span className="badge badge-success">{t("interval.yearSave")}</span></>, testid: "interval-year" },
      ]}
    />
  );
}

interface PlanAction { label: string; onClick?: () => void; primary?: boolean; disabled?: boolean; testId?: string; current?: boolean }

/** Three equal cards. One carries the ink border: the plan you pay for, or the suggested one while you are on Free. */
/** Part of a plan card that shows only while "What's included" is open (all three cards open together, so they stay comparable). */
function Fold({ open, id, children }: { open: boolean; id?: string; children: ReactNode }) {
  return <div id={id} className="vx-collapse" data-open={open} inert={!open}><div>{children}</div></div>;
}

function PlanGrid({ interval, current, highlightCurrent, plans, action, open }: {
  interval: BillingInterval; current: PlanId; highlightCurrent: boolean; plans: readonly PlanInfo[]; action: (p: PlanInfo) => PlanAction | null; open: boolean;
}) {
  const { t, copy } = usePlanCopy();
  const bt = useT("app.billing.plan");
  const on: PlanId = highlightCurrent && current !== "free" ? current : "plus";
  const actions = plans.map((p) => action(p));
  // One primary button in the grid: the highlighted plan's if it has one, else the first upgrade.
  const onAt = actions.findIndex((a, i) => a?.primary && plans[i]!.id === on);
  const primaryAt = onAt >= 0 ? onAt : actions.findIndex((a) => a?.primary);
  return (
    <div className="mn-plans">
      {plans.map((p, i) => {
        const a = actions[i];
        const c = copy(p.id);
        const isCurrent = current === p.id;
        const amount = p.id === "free" ? null : p.prices[interval];
        return (
          <section key={p.id} aria-label={t("aria", { name: p.name })} data-testid={`plan-${p.id}`} data-on={p.id === on} className="card mn-plan">
            <div className="mn-plan-head">
              <h3 className="mn-plan-name">{p.name}</h3>
              {isCurrent
                ? <span className="badge" data-testid={a?.current && !a.onClick ? a.testId : undefined} aria-current="true">{bt("current")}</span>
                : p.id === on ? <span className="badge badge-accent">{t("popular")}</span> : null}
            </div>
            <Fold open={open}><p className="mn-plan-tag">{c.tagline}</p></Fold>
            <div key={interval} className="mn-swap">
              <p className="mn-price">
                {amount === null
                  ? <><span className="mn-price-num">{t("freePrice")}</span><span className="mn-price-per">{t("freeNote")}</span></>
                  : <><span className="mn-price-num" data-testid={`price-${p.id}`}>{formatPlanPrice(amount)}</span><span className="mn-price-per">{interval === "month" ? t("perMonth") : t("perYear")}</span></>}
              </p>
              <Fold open={open}>
                <p className="mn-price-note">
                  {amount === null ? "" : interval === "year"
                    ? t("yearlyNote", { monthly: formatPlanPrice(Math.round(amount / 12)), saving: formatPlanPrice(yearlySavingMinor(p.id as PaidPlanId)) })
                    : t("monthlyNote", { yearly: formatPlanPrice(p.prices.year) })}
                </p>
              </Fold>
            </div>
            <p className="mn-plan-level" data-testid={`intelligence-${p.id}`}><Icon name="sparkle" />{t("intelligence", { level: c.intelligence })}</p>
            <Fold open={open} id={`plan-${p.id}-more`}>
              <ul className="mn-feats">
                {c.features.map((f) => <li key={f}><Icon name="check" strokeWidth={2} /><span>{f}</span></li>)}
              </ul>
            </Fold>
            <div className="mn-plan-foot">
              {a && !(a.current && !a.onClick) && (
                <button type="button" className={cx("btn btn-block", i === primaryAt && a.primary ? "btn-primary" : "btn-secondary")} onClick={a.onClick} disabled={a.disabled} data-testid={a.testId}>{a.label}</button>
              )}
            </div>
          </section>
        );
      })}
    </div>
  );
}

// ---------------------------------------------------------------- activity (requests and tokens only)

const fmt = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(n >= 1e4 ? 0 : 1)}K` : String(n));

/** The last 30 days in three figures; the full breakdown lives in Settings → Usage. */
function ActivitySummary({ usage }: { usage: UsageReport | null | undefined }) {
  const t = useT("app.billing.activity");
  const tu = useT("app.usage");
  const locale = useLocale();
  if (usage === undefined) return <RowsSkeleton rows={1} />;
  if (!usage) return <EmptyCard icon="clock" title={t("unavailable")} />;
  const tot = usage.totals;
  const full = (v: number) => v.toLocaleString(locale === "en" ? undefined : locale);
  return (
    <div className="pg-stack" data-testid="activity">
      <dl className="mn-stats" style={{ ["--n" as string]: 3 }}>
        {/* Input counts cached tokens too, so input + output matches the Settings → Usage total (QA #21). */}
        {([["requests", tot.requests], ["inputTokensAll", allInputTokens(tot)], ["outputTokens", tot.outputTokens]] as const).map(([k, v]) => (
          <div key={k} className="mn-stat"><dt>{t(`stats.${k}`)}</dt><dd title={full(v)}>{fmt(v)}</dd></div>
        ))}
      </dl>
      <Rows>
        <Row href="/app/settings#usage" icon="receipt" title={tu("title")} detail={tot.requests === 0 ? t("none") : undefined} testid="activity-usage-link" />
      </Rows>
    </div>
  );
}

export function isUpgradeError(e: unknown): boolean {
  return isUpgradeRequired(e);
}
