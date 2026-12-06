"use client";
// /app/payments: payments waiting for you, saved payment methods, passkeys, and payment history (filterable) with
// receipts and refunds.
import { useRouter } from "../../platform/router";
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { historyFilter, splitHistory, type HistoryFilter, type Payment, type PaymentMethod } from "@hermes/client";
import { USER_CANCELABLE_STATUSES, fromMinor, paymentsTestMode, toMinor } from "@hermes/protocol";
import { verificationText } from "../../lib/proto-text";
import { money, relativeTime } from "../../lib/format";
import { errorMessage } from "../../lib/hermes";
import { brandName, countdown, liveStatus, parseRefund, refundMode } from "../../lib/payments";
import { useLocale, useT } from "../i18n/provider";
import { ErrorBox, Modal, Spinner } from "../ui";
import { useApp } from "./app-root";
import { Icon } from "./icons";
import { PageFrame, PageHead, Row, Rows, RowsSkeleton, Section, Seg } from "./pages-ui";
import "./money.css";
import { TestModeBadge } from "./test-mode-badge";
import { PasskeyError, ReauthButton, StatusBadge, methodText, useMoney, useNow, usePasskeyRegistration, usePasskeyStepUp, usePayments, type Passkey } from "./payments";
import { StepUpPanel } from "./step-up";
import { hasInPlaceMethod, reauthMethodsOf } from "../../lib/reauth-methods";

const FILTER_KEY = "vixi.payments.historyFilter";
function readFilter(): HistoryFilter {
  try { const v = localStorage.getItem(FILTER_KEY); return v === "paid" || v === "unpaid" ? v : "all"; } catch { return "all"; }
}

/** Caps are stored in major units; show them like every other amount on this page. */
function capText(major: number, currency: string, fmt: (minor: number, currency: string) => string) {
  try { return fmt(toMinor(major, currency), currency); } catch { return money(major, currency); }
}

/** Card actions replace each other's toast instead of stacking. */
const METHODS_TOAST = { key: "payment-methods" };
const WALLET: Record<string, string> = { apple_pay: "Apple Pay", google_pay: "Google Pay", link: "Link" };

export function PaymentsPage() {
  const { client, payments, upsertPayment, settings, toast } = useApp();
  const pay = usePayments();
  const t = useT("app.paymentsPage");
  const ts = useT("app.settings");
  const common = useT("app.common");
  const fmtMoney = useMoney();
  const router = useRouter();
  const [removing, setRemoving] = useState<PaymentMethod | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [refunding, setRefunding] = useState<Payment | null>(null);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [filter, setFilterState] = useState<HistoryFilter>("all");
  useEffect(() => { setFilterState(readFilter()); }, []);
  const setFilter = (f: HistoryFilter) => { setFilterState(f); try { localStorage.setItem(FILTER_KEY, f); } catch { /* per-viewer convenience only */ } };

  useEffect(() => {
    client.payments({ limit: 100 }).then((ps) => { ps.forEach(upsertPayment); setHistoryError(null); }, (e) => setHistoryError(errorMessage(e))).finally(() => setLoaded(true));
    void pay.reloadMethods();
    void pay.reloadPasskeys();
  }, [client]); // eslint-disable-line react-hooks/exhaustive-deps

  // Stripe redirect return (only for payment methods that need a full-page redirect to save).
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const seti = q.get("setup_intent");
    if (!seti) return;
    router.replace("/app/payments");
    if (q.get("redirect_status") === "failed") { toast(t("cardNotSaved"), "error"); return; }
    client.syncPaymentMethod(seti).then((m) => { toast(t("toast.saved", { method: methodText(m) }), "success"); void pay.reloadMethods(); }, (e) => toast(errorMessage(e), "error"));
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // "View in history" / banner deep links: scroll once the row exists.
  useEffect(() => {
    const hash = window.location.hash;
    if (!loaded || !(hash.startsWith("#payment-") || hash === "#waiting")) return;
    document.getElementById(hash.slice(1))?.scrollIntoView({ block: hash === "#waiting" ? "start" : "center" });
  }, [loaded]);

  async function setDefault(m: PaymentMethod) {
    setBusy(m.id);
    try { pay.setMethods(await client.setDefaultPaymentMethod(m.id)); toast(t("toast.default", { method: methodText(m) }), "success", METHODS_TOAST); }
    catch (e) { toast(errorMessage(e), "error", METHODS_TOAST); } finally { setBusy(null); }
  }
  async function remove(m: PaymentMethod) {
    setRemoving(null); setBusy(m.id);
    try { await client.removePaymentMethod(m.id); await pay.reloadMethods(); toast(t("toast.removed", { method: methodText(m) }), "info", METHODS_TOAST); }
    catch (e) { toast(errorMessage(e), "error", METHODS_TOAST); } finally { setBusy(null); }
  }

  // Ticks while anything is waiting, so countdowns run and rows flip to Expired without a reload.
  const anyOpen = payments.some((p) => p.status === "proposed" || p.status === "requires_action");
  const now = useNow(anyOpen);
  const { waiting, past } = splitHistory(payments, now);
  const history = past.filter((p) => historyFilter(p, filter, now));
  const methods = pay.methods;

  const addButton = (
    <button type="button" className="btn btn-secondary btn-sm" onClick={() => void pay.addMethod()} data-testid="add-method-button"><Icon name="plus" className="size-3.5" strokeWidth={2.2} />{t("methods.add")}</button>
  );
  const noMethods = methods?.length === 0 && !pay.methodsError;

  return (
    <PageFrame>
      <PageHead title={t("title")} lead={t("description")} actions={paymentsTestMode(pay.config) ? <TestModeBadge config={pay.config} /> : undefined} />

      {waiting.length > 0 && (
        <Section id="waiting" title={t("waiting.title")} description={t("waiting.description")}>
          <Rows className="vx-stagger" data-testid="waiting" role="list" aria-label={t("waiting.title")}>
            {waiting.map((p) => <HistoryRow key={p.id} p={p} now={now} waiting onRefund={() => undefined} />)}
          </Rows>
        </Section>
      )}

      <Section id="methods" title={t("methods.title")} info={<><span className="block">{t("methods.description")}</span><span className="mt-2 block" data-testid="methods-note">{t("methods.note")}</span></>} action={noMethods ? undefined : addButton}>
        {pay.methodsError && <div className="mb-3"><ErrorBox onRetry={pay.reloadMethods}>{pay.methodsError}</ErrorBox></div>}
        {methods === null && !pay.methodsError && <RowsSkeleton rows={2} />}
        {noMethods && <EmptyRow icon="card" title={t("methods.emptyTitle")} action={addButton}>{t("methods.emptyBody")}</EmptyRow>}
        {methods && methods.length > 0 && (
          <Rows className="vx-stagger" data-testid="method-list" role="list" aria-label={t("methods.listLabel")}>
            {methods.map((m) => (
              <div key={m.id} role="listitem" className="group-row mn-method" data-testid="method-row" data-method-id={m.id} data-default={m.isDefault ? "true" : "false"}>
                <span aria-hidden className="tile"><Icon name="card" /></span>
                <span className="pg-row-text">
                  <span className="group-title mn-pay-title">
                    <span className="tabular-nums">{brandName(m.brand)} ••{m.last4}</span>
                    {m.wallet && <span className="badge">{WALLET[m.wallet] ?? m.wallet}</span>}
                    {m.isDefault && <span className="badge badge-accent">{t("methods.default")}</span>}
                  </span>
                  <span className="group-detail">
                    {t("methods.rowSub", { expiry: m.expMonth && m.expYear ? t("methods.expires", { date: `${String(m.expMonth).padStart(2, "0")}/${String(m.expYear).slice(-2)}` }) : t("methods.noExpiry"), when: relativeTime(m.createdAt) })}
                  </span>
                </span>
                <span className="pg-row-end">
                  {!m.isDefault && <button type="button" className="btn btn-ghost btn-sm" disabled={busy === m.id} onClick={() => setDefault(m)}>{t("methods.setDefault")}</button>}
                  <button type="button" className="btn btn-ghost btn-sm mn-quiet-danger" disabled={busy === m.id} onClick={() => setRemoving(m)} aria-label={t("methods.removeLabel", { method: methodText(m) })}>{common("remove")}</button>
                </span>
              </div>
            ))}
          </Rows>
        )}
      </Section>

      <Passkeys />

      <Section id="caps" title={t("caps.title")} info={ts("spend.description")}>
        <Rows>
          <Row title={ts("spend.perPurchase")}><span className="group-value tabular-nums" data-testid="cap-per-purchase">{capText(settings.spendCapPerTxn, settings.currency, fmtMoney)}</span></Row>
          <Row title={ts("spend.perMonth")}><span className="group-value tabular-nums" data-testid="cap-per-month">{capText(settings.spendCapMonthly, settings.currency, fmtMoney)}</span></Row>
          <Row href="/app/settings?from=payments#spend" title={t("caps.change")} testid="caps-change-link" />
          <Row href="/app/settings?from=payments#payment-routes" title={t("caps.preference")} testid="payment-routes-link" />
        </Rows>
      </Section>

      {/* Only waiting payments so far: they are listed above, so History stays out of the way (no "No payments yet"). */}
      {!(loaded && past.length === 0 && waiting.length > 0) && <Section
        id="history" title={t("history.title")} info={t("history.description")}
        action={past.length > 0 ? (
          <div data-testid="history-filter">
            <Seg<HistoryFilter>
              hug value={filter} onChange={setFilter} label={t("history.filter.label")}
              options={[{ value: "all", label: t("history.filter.all") }, { value: "paid", label: t("history.filter.paid") }, { value: "unpaid", label: t("history.filter.unpaid") }]}
            />
          </div>
        ) : undefined}
      >
        {historyError && <div className="mb-3"><ErrorBox>{historyError}</ErrorBox></div>}
        {!loaded && past.length === 0 && <RowsSkeleton rows={3} />}
        {loaded && past.length === 0 && !historyError && <EmptyRow icon="receipt" title={t("history.emptyTitle")}>{t("history.emptyBody")}</EmptyRow>}
        {past.length > 0 && history.length === 0 && <EmptyRow icon="receipt" title={t("history.emptyFiltered")} />}
        {history.length > 0 && (
          <Rows key={filter} className="vx-fade" data-testid="history" role="list" aria-label={t("history.listLabel")}>
            {history.map((p) => <HistoryRow key={p.id} p={p} now={now} onRefund={() => setRefunding(p)} />)}
          </Rows>
        )}
      </Section>}

      <Modal
        open={!!removing} size="sm" onClose={() => setRemoving(null)} title={removing ? t("removeDialog.title", { method: methodText(removing) }) : t("removeDialog.titleFallback")}
        description={t("removeDialog.description")}
        footer={<>
          <button type="button" className="btn btn-ghost" onClick={() => setRemoving(null)}>{common("cancel")}</button>
          <button type="button" className="btn btn-danger" onClick={() => removing && remove(removing)}>{common("remove")}</button>
        </>}
      />
      <RefundDialog p={refunding} onClose={() => setRefunding(null)} />
    </PageFrame>
  );
}

/** One compact empty card in place of a list; on phones its action drops under the text like every other row here. */
function EmptyRow({ icon, title, children, action }: { icon: string; title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="group" role="status">
      <div className="group-row mn-method">
        <span aria-hidden className="tile"><Icon name={icon} /></span>
        <span className="pg-row-text">
          <span className="group-title">{title}</span>
          {children && <span className="group-detail">{children}</span>}
        </span>
        {action && <span className="pg-row-end">{action}</span>}
      </div>
    </div>
  );
}

/** One payment. `waiting`: still needs the user (countdown, Review, Decline) in the "Waiting for you" section. */
function HistoryRow({ p, now, waiting = false, onRefund }: { p: Payment; now: number; waiting?: boolean; onRefund: () => void }) {
  const t = useT("app.paymentsPage.row");
  const tw = useT("app.paymentsPage.waiting");
  const common = useT("app.common");
  const locale = useLocale();
  const loc = locale === "en" ? undefined : locale;
  const money = useMoney();
  const status = liveStatus(p, now);
  const refund = refundMode(p);
  const refundable = refund === "refund";
  const via = p.route && p.route !== "network_token" ? p.routes.find((r) => r.kind === p.route)?.label : null;
  const verified = status === "succeeded" ? verificationText(p) : null;
  const pay = usePayments();
  const { toast } = useApp();
  const [canceling, setCanceling] = useState(false);
  const [declining, setDeclining] = useState(false);
  const cancelable = USER_CANCELABLE_STATUSES.includes(status);
  async function cancel() {
    setCanceling(true);
    try { await pay.cancel(p); toast(t("canceled"), "success"); } catch (e) { toast(errorMessage(e), "error"); } finally { setCanceling(false); }
  }
  async function decline() {
    setDeclining(true);
    try { await pay.decline(p); } catch (e) { toast(errorMessage(e), "error"); } finally { setDeclining(false); }
  }
  const muted = status === "refunded" || status === "declined" || status === "expired" || status === "failed" || status === "canceled";
  return (
    <div role="listitem" id={`payment-${p.id}`} className="group-row mn-pay" data-testid={waiting ? "waiting-row" : "history-row"} data-status={status} data-payment-id={p.id}>
      <div className="mn-pay-top">
        <span aria-hidden className="tile"><Icon name="receipt" /></span>
        <div className="pg-row-text">
          <span className="group-title mn-pay-title">{p.merchant.name}<StatusBadge status={status} /></span>
          <span className="group-detail truncate">{p.purpose}</span>
          <span className="mn-pay-meta">
            {waiting && <><span className="font-medium tabular-nums text-muted" role="timer" aria-live="off" data-testid="waiting-countdown">{tw("expiresIn", { time: countdown(p, now) })}</span> · </>}
            <time dateTime={p.createdAt} title={new Date(p.createdAt).toLocaleString(loc)}>{new Date(p.createdAt).toLocaleDateString(loc, { month: "short", day: "numeric", year: "numeric" })}</time>
            {p.method && (p.route === "network_token" || p.route === null) && <> · {methodText(p.method)}</>}
            {via && <> · {via}</>}
            {p.reference && <> · {t.rich("order", { reference: p.reference, mono: (c) => <span className="font-mono">{c}</span> })}</>}
            {verified && <> · <span data-testid="history-verified">{verified}</span></>}
            {p.failureReason && status !== "declined" && <> · {p.failureReason}</>}
          </span>
        </div>
        <div className="flex-none text-end">
          <p className="mn-pay-amount" data-void={muted || undefined} data-testid="history-amount">{money(p.amountMinor, p.currency)}</p>
          {p.amountRefundedMinor > 0 && <p className="text-fs-12 text-muted" data-testid="history-refunded">{t("refunded", { amount: money(p.amountRefundedMinor, p.currency) })}</p>}
        </div>
      </div>
      {waiting && (
        <div className="mn-pay-actions" data-end="true">
          <button type="button" className="btn btn-ghost btn-sm mn-quiet-danger" onClick={decline} disabled={declining} data-testid="waiting-decline">
            {declining && <Spinner className="size-3" />}{tw("decline")}
          </button>
          <button type="button" className="btn btn-primary btn-sm" onClick={() => pay.review(p)} data-testid="waiting-review" aria-label={tw("reviewLabel", { amount: money(p.amountMinor, p.currency), merchant: p.merchant.name })}>
            {tw("review")}
          </button>
        </div>
      )}
      {!waiting && (p.receiptUrl || refundable || cancelable) && (
        <div className="mn-pay-actions">
          {p.receiptUrl && <a href={p.receiptUrl} target="_blank" rel="noopener noreferrer" className="btn btn-secondary btn-sm"><Icon name="receipt" className="size-3.5" />{t("receipt")}</a>}
          {refundable && <button type="button" className="btn btn-ghost btn-sm" onClick={onRefund}>{t("refund")}</button>}
          {cancelable && (
            <button type="button" className="btn btn-ghost btn-sm mn-quiet-danger" onClick={cancel} disabled={canceling} data-testid="history-cancel" aria-label={t("cancelLabel", { merchant: p.merchant.name })}>
              {canceling && <Spinner className="size-3" />}{common("cancel")}
            </button>
          )}
        </div>
      )}
      {refund === "merchant" && <p className="note mn-pay-actions" data-testid="refund-by-merchant"><Icon name="info" />{t("merchantRefund")}</p>}
    </div>
  );
}

function RefundDialog({ p, onClose }: { p: Payment | null; onClose: () => void }) {
  const { client, upsertPayment, toast } = useApp();
  const t = useT("app.paymentsPage.refundDialog");
  const common = useT("app.common");
  const money = useMoney();
  const [mode, setMode] = useState<"full" | "partial">("full");
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { setMode("full"); setAmount(""); setReason(""); setError(null); }, [p?.id]);
  if (!p) return <Modal open={false} onClose={onClose} title={t("fallbackTitle")} />;
  const left = p.amountCapturedMinor - p.amountRefundedMinor;
  const partial = mode === "partial" ? parseRefund(amount, p.currency, left) : left;

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!p || partial === null) { setError(t("amountError", { min: money(1, p!.currency), max: money(left, p!.currency) })); return; }
    setBusy(true); setError(null);
    try {
      upsertPayment(await client.refundPayment(p.id, { amountMinor: mode === "full" ? undefined : partial, reason: reason.trim() || undefined }));
      toast(t("refunded", { amount: money(partial, p.currency) }), "success");
      onClose();
    } catch (err) { setError(errorMessage(err)); } finally { setBusy(false); }
  }
  return (
    <Modal
      open onClose={onClose} size="sm" dismissable={!busy}
      title={t("title", { merchant: p.merchant.name })}
      description={p.method ? t("descriptionMethod", { amount: money(left, p.currency), method: methodText(p.method) }) : t("descriptionCard", { amount: money(left, p.currency) })}
      footer={<>
        <button type="button" className="btn btn-ghost" onClick={onClose} disabled={busy}>{common("cancel")}</button>
        <button type="submit" form="refund-form" className="btn btn-danger" disabled={busy || partial === null} data-testid="refund-confirm">
          {busy && <Spinner />}{partial !== null ? t("confirm", { amount: money(partial, p.currency) }) : t("confirmEmpty")}
        </button>
      </>}
    >
      <form id="refund-form" onSubmit={submit} className="space-y-3" data-testid="refund-form">
        <Seg<"full" | "partial">
          value={mode} onChange={setMode} label={t("legend")}
          options={[{ value: "full", label: t("full", { amount: money(left, p.currency) }) }, { value: "partial", label: t("part") }]}
        />
        {mode === "partial" && (
          <div className="vx-fade">
            <label htmlFor="refund-amount" className="label">{t("amount", { currency: p.currency })}</label>
            <input id="refund-amount" className="input" inputMode="decimal" autoComplete="off" placeholder={fromMinor(left, p.currency)} value={amount} onChange={(e) => setAmount(e.target.value)} autoFocus data-autofocus />
          </div>
        )}
        <div>
          <label htmlFor="refund-reason" className="label">{t("reason")} <span className="font-normal text-faint-text">{t("optional")}</span></label>
          <input id="refund-reason" className="input" maxLength={200} value={reason} onChange={(e) => setReason(e.target.value)} />
        </div>
        {error && <ErrorBox>{error}</ErrorBox>}
      </form>
    </Modal>
  );
}

function Passkeys() {
  const { client, toast } = useApp();
  const pay = usePayments();
  const register = usePasskeyRegistration();
  const t = useT("app.paymentsPage.passkeys");
  const common = useT("app.common");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<PasskeyError | null>(null);
  const [removing, setRemoving] = useState<Passkey | null>(null);
  const [confirmRemove, setConfirmRemove] = useState<{ k: Passkey; methods: string[] } | null>(null);
  const stepUp = usePasskeyStepUp();

  async function add() {
    setBusy(true); setError(null);
    try { await register(); await pay.reloadPasskeys(); toast(t("added"), "success"); }
    catch (e) { setError(e instanceof PasskeyError ? e : new PasskeyError("failed", errorMessage(e))); } finally { setBusy(false); }
  }
  // The sign-in was not recent: confirm in place (password / emailed code / Google), then carry on; Google finishes in
  // another window, so its confirmation shows "Add a passkey" again instead of opening the passkey sheet without a click.
  function confirmedToAdd(via: "password" | "email_code" | "google") {
    setError(null);
    if (via !== "google") void add();
  }
  const stepUpSetup = error?.kind === "reauth" && hasInPlaceMethod(error.methods);
  async function remove(k: Passkey, proof?: unknown) {
    setRemoving(null);
    try { await client.deletePasskey(k.id, proof); setConfirmRemove(null); await pay.reloadPasskeys(); toast(t("removed")); } catch (e) {
      // Not signed in recently: confirm in place (a passkey, password, emailed code or Google), then remove.
      const methods = reauthMethodsOf(e);
      if (methods) setConfirmRemove({ k, methods }); else { setConfirmRemove(null); toast(errorMessage(e), "error"); }
    }
  }
  const list = pay.passkeys;
  const addButton = (
    <button type="button" className="btn btn-secondary btn-sm" onClick={add} disabled={busy} data-testid="add-passkey">{busy ? <Spinner className="size-3" /> : <Icon name="plus" className="size-3.5" strokeWidth={2.2} />}{t("add")}</button>
  );
  return (
    <Section id="passkeys" title={t("title")} info={t("description")} action={list?.length === 0 ? undefined : addButton}>
      {error && (
        <div className="mb-3 space-y-3">
          {stepUpSetup ? <p className="text-sm text-muted">{error.message}</p> : <ErrorBox>{error.message}</ErrorBox>}
          {stepUpSetup && <StepUpPanel methods={error.methods} onConfirmed={confirmedToAdd} busy={busy} />}
          {error.kind === "reauth" && <ReauthButton variant={stepUpSetup ? "link" : "button"} />}
        </div>
      )}
      {list === null && <RowsSkeleton rows={1} />}
      {list?.length === 0 && <EmptyRow icon="key" title={t("emptyTitle")} action={addButton}>{t("emptyBody")}</EmptyRow>}
      {list && list.length > 0 && (
        <Rows className="vx-stagger" data-testid="passkey-list" role="list" aria-label={t("listLabel")}>
          {list.map((k) => (
            <div key={k.id} role="listitem" className="group-row mn-method" data-testid="passkey-row">
              <span aria-hidden className="tile"><Icon name="key" /></span>
              <span className="pg-row-text">
                <span className="group-title truncate">{k.name}</span>
                <span className="group-detail">{t("rowSub", { added: relativeTime(k.createdAt), used: relativeTime(k.lastUsedAt) })}</span>
              </span>
              <span className="pg-row-end">
                <button type="button" className="btn btn-ghost btn-sm mn-quiet-danger" onClick={() => setRemoving(k)} aria-label={t("removeLabel", { name: k.name })}>{common("remove")}</button>
              </span>
            </div>
          ))}
        </Rows>
      )}
      <Modal
        open={!!removing} size="sm" onClose={() => setRemoving(null)} title={t("removeTitle")}
        description={t("removeDescription")}
        footer={<>
          <button type="button" className="btn btn-ghost" onClick={() => setRemoving(null)}>{common("cancel")}</button>
          <button type="button" className="btn btn-danger" onClick={() => removing && remove(removing)}>{common("remove")}</button>
        </>}
      />
      <Modal
        open={!!confirmRemove} size="sm" onClose={() => setConfirmRemove(null)} title={t("confirmRemoveTitle")}
        description={hasInPlaceMethod(confirmRemove?.methods) || confirmRemove?.methods.includes("passkey") ? t("confirmRemoveDescription") : t("confirmRemoveSignIn")}
        footer={<button type="button" className="btn btn-ghost" onClick={() => setConfirmRemove(null)}>{common("cancel")}</button>}
      >
        {confirmRemove && (
          <div className="space-y-3" data-testid="passkey-remove-stepup">
            <StepUpPanel
              methods={confirmRemove.methods}
              onConfirmed={() => void remove(confirmRemove.k)}
              onPasskey={confirmRemove.methods.includes("passkey") ? async () => { await remove(confirmRemove.k, await stepUp()); } : undefined}
            />
            <ReauthButton variant={hasInPlaceMethod(confirmRemove.methods) || confirmRemove.methods.includes("passkey") ? "link" : "button"} />
          </div>
        )}
      </Modal>
    </Section>
  );
}
