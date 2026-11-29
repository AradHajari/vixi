"use client";
// Payments v2 on the web (docs/PAYMENTS.md): inline payment card, approval with a passkey, 3-D Secure, add-card
// dialog (Stripe Payment Element, or test cards in fake-processor mode), passkey setup, and the "waiting for you"
// banner. Approval logic itself is shared with mobile in @hermes/client (approvePayment / finishAction).
import Link from "../../platform/router";
import { usePathname, useRouter } from "../../platform/router";
import {
  createContext, lazy, Suspense, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode,
} from "react";
import {
  HermesApiError, PaymentApprovalError, approvePayment, canApprove, finishAction, limitRaise, pendingElsewhere, pickDefaultMethod, pickDefaultRoute, visibleRoutes,
  type ApprovalDeps, type Payment, type PaymentChoice, type PaymentMethod, type PaymentsConfig,
} from "@hermes/client";
import { useLocale, useT } from "../i18n/provider";
import type { Translator } from "../../lib/i18n/format";
import { formatMoney, type LimitRaise, type OverLimit, type RouteKind } from "@hermes/protocol";
import { methodLabel, paymentStatusText } from "../../lib/proto-text";
import { countdown, liveStatus, noRouteText, passkeyErrorText, routeExplanation } from "../../lib/payments";
import { errorMessage } from "../../lib/hermes";
import { startAuthentication } from "@simplewebauthn/browser";
import type { PublicKeyCredentialRequestOptionsJSON } from "@simplewebauthn/browser";
import { getStripe } from "../../lib/stripe";
import { ErrorBox, Modal, Skeleton, Spinner, cx } from "../ui";
import "./chat/chat.css";
import { useAppAccount, useAppClient, useAppPayments, useAppToast } from "./app-root";
import { Icon } from "./icons";
import { BankDialog, PasskeyDialog, PasskeyError, ReauthButton, usePasskeyRegistration, usePasskeyStepUp } from "./payments/passkey";
import { FlightDetails, MethodPicker, PaymentOutcome, RoutePicker, methodText } from "./payments/card-parts";
export { PasskeyError, ReauthButton, usePasskeyRegistration, usePasskeyStepUp, methodText };

const StripeSetup = lazy(() => import("./stripe-setup"));

/** Card toasts share the billing toast slot, so a card added right after a set-default replaces it instead of stacking. */
export const PM_TOAST = { key: "billing" };

export interface Passkey { id: string; name: string; createdAt: string; lastUsedAt: string | null }
type FakeCard = "visa" | "visa_3ds" | "declined";
/** Labels and hints live in app.payments.testCards.<card>.{label,hint}. */
export const TEST_CARDS: Array<{ card: FakeCard }> = [{ card: "visa" }, { card: "visa_3ds" }, { card: "declined" }];

/** formatMoney in the app language (English keeps the protocol default so amounts read as before). */
export function useMoney() {
  const locale = useLocale();
  return useCallback((amountMinor: number, currency: string) => formatMoney(amountMinor, currency, locale === "en" ? undefined : locale), [locale]);
}

interface PaymentsCtx {
  config: PaymentsConfig | null;
  methods: PaymentMethod[] | null;
  methodsError: string | null;
  reloadMethods: () => Promise<void>;
  setMethods: (m: PaymentMethod[]) => void;
  passkeys: Passkey[] | null;
  reloadPasskeys: () => Promise<Passkey[] | null>;
  /** Opens the add-card dialog; resolves with the saved method, or null when closed. */
  addMethod: () => Promise<PaymentMethod | null>;
  /** Opens the passkey setup dialog; resolves true once a passkey exists. */
  setUpPasskey: (reason?: string) => Promise<boolean>;
  /** Approve with the route picked on the card (and, for a card network token, the saved card). */
  approve: (p: Payment, choice: PaymentChoice) => Promise<void>;
  resume: (p: Payment) => Promise<void>;
  decline: (p: Payment) => Promise<void>;
  /** Cancel an approved payment the merchant hasn't completed (card token revoked, cap released). */
  cancel: (p: Payment) => Promise<void>;
  /** Opens the chat that proposed it, or an approval sheet for payments without a chat. */
  review: (p: Payment) => void;
}
const Ctx = createContext<PaymentsCtx | null>(null);
export function usePayments(): PaymentsCtx {
  const c = useContext(Ctx);
  if (!c) throw new Error("usePayments outside PaymentsProvider");
  return c;
}

/** Ticks every second while `on`. */
export function useNow(on: boolean) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [on]);
  return now;
}

type Money = (amountMinor: number, currency: string) => string;

/** Why a payment is over the user's spending limits, worded from the server's numbers (app.payments.card.overLimit.*). */
export function overLimitText(o: OverLimit, total: string, t: Translator, money: Money): string {
  const m = (x: number) => money(x, o.currency);
  switch (o.kind) {
    case "per_purchase": return t("card.overLimit.perPurchase", { total, limit: m(o.perPurchaseMinor) });
    case "monthly": return t("card.overLimit.monthly", { limit: m(o.monthlyMinor), used: m(o.monthUsedMinor) });
    case "both": return t("card.overLimit.both", { per: m(o.perPurchaseMinor), month: m(o.monthlyMinor) });
    case "currency": return t("card.overLimit.currency");
  }
}

/** What "Raise limit and approve" will change (app.payments.card.raiseNote.*). */
function raiseNoteText(o: OverLimit, raise: LimitRaise, t: Translator, money: Money): string {
  const per = raise.perPurchaseMinor > o.perPurchaseMinor;
  const month = raise.monthlyMinor > o.monthlyMinor;
  const vars = { per: money(raise.perPurchaseMinor, raise.currency), month: money(raise.monthlyMinor, raise.currency) };
  return per && month ? t("card.raiseNote.both", vars) : month ? t("card.raiseNote.monthly", vars) : t("card.raiseNote.perPurchase", vars);
}

const isOverLimit = (d: unknown): d is OverLimit =>
  !!d && typeof d === "object" && ["per_purchase", "monthly", "both", "currency"].includes((d as OverLimit).kind) && typeof (d as OverLimit).currency === "string";

/** Error text for anything thrown while approving (never raw JSON or DOMException text). `t` is app.payments. */
function approvalErrorText(e: unknown, t: Translator, money: Money, p?: Payment): string {
  if (e instanceof PaymentApprovalError) return e.message;
  if (e instanceof HermesApiError) {
    if (e.code === "over_cap" && isOverLimit(e.details)) return overLimitText(e.details, p ? money(p.cap.amountMinor, p.cap.currency) : "", t, money);
    if (e.code === "rate_limited") return t("errors.rateLimited");
    if (e.code === "payment_failed") return e.message || t("errors.processorDown");
    return e.message || t("errors.notApproved");
  }
  return errorMessage(e);
}

class CancelledError extends Error {}

export function PaymentsProvider({ children }: { children: ReactNode }) {
  const { h, client, user } = useAppClient();
  const { payments, upsertPayment, methodsVersion } = useAppPayments();
  const { setSettings } = useAppAccount();
  const { toast } = useAppToast();
  const t = useT("app.payments");
  const money = useMoney();
  const router = useRouter();
  const config = h.config?.payments ?? null;
  const [methods, setMethods] = useState<PaymentMethod[] | null>(null);
  const [methodsError, setMethodsError] = useState<string | null>(null);
  const [passkeys, setPasskeys] = useState<Passkey[] | null>(null);
  const [adding, setAdding] = useState<((m: PaymentMethod | null) => void) | null>(null);
  const [passkeyAsk, setPasskeyAsk] = useState<{ reason?: string; done: (ok: boolean) => void } | null>(null);
  const [bank, setBank] = useState<{ p: Payment; done: (r: "complete" | "fail" | null) => void } | null>(null);
  const [sheet, setSheet] = useState<string | null>(null);
  const noPasskey = useRef(false);

  const reloadMethods = useCallback(async () => {
    try { setMethods(await client.paymentMethods()); setMethodsError(null); } catch (e) { setMethodsError(errorMessage(e)); setMethods((m) => m ?? []); }
  }, [client]);
  const reloadPasskeys = useCallback(async () => {
    try { const k = await client.passkeys(); setPasskeys(k); return k; } catch { return null; }
  }, [client]);
  useEffect(() => { void reloadPasskeys(); }, [reloadPasskeys]);
  useEffect(() => { void reloadMethods(); }, [reloadMethods, methodsVersion]);

  const addMethod = useCallback(() => new Promise<PaymentMethod | null>((resolve) => setAdding(() => resolve)), []);
  const setUpPasskey = useCallback((reason?: string) => new Promise<boolean>((done) => setPasskeyAsk({ reason, done })), []);

  const deps = useMemo<ApprovalDeps>(() => ({
    client, userId: user.id,
    prove: async ({ paymentId, route, paymentMethodId, ts, raise }) => {
      let optionsJSON: PublicKeyCredentialRequestOptionsJSON;
      try {
        // The challenge binds the payment, the chosen route, (network token only) the card and any limit raise.
        optionsJSON = (await client.passkeyAssertOptions(paymentId, route, paymentMethodId, ts, raise)) as unknown as PublicKeyCredentialRequestOptionsJSON;
      } catch (e) {
        if (e instanceof HermesApiError && e.status === 409 && /passkey/i.test(e.message)) noPasskey.current = true;
        throw e;
      }
      try {
        return { kind: "passkey", response: await startAuthentication({ optionsJSON }) };
      } catch (e) {
        throw new Error(passkeyErrorText(e, "approve"));
      }
    },
    handleNextAction: async (p) => {
      if (config?.processor === "stripe") {
        const next = p.nextAction ?? (await client.payment(p.id)).nextAction;
        if (!config.publishableKey || !next) throw new Error(t("errors.bankUnavailable"));
        const stripe = await getStripe(config.publishableKey);
        if (!stripe) throw new Error(t("errors.bankLoad"));
        // The outcome (success or failure) is read back from the server by syncPayment. Card network tokens (v3) carry
        // a `hashedValue`; payments made before v3 a PaymentIntent `clientSecret`.
        if (next.hashedValue) await stripe.handleNextAction({ hashedValue: next.hashedValue });
        else if (next.clientSecret) await stripe.handleNextAction({ clientSecret: next.clientSecret });
        else throw new Error(t("errors.bankUnavailable"));
        return;
      }
      const r = await new Promise<"complete" | "fail" | null>((done) => setBank({ p, done }));
      if (!r) throw new CancelledError(t("errors.bankLater"));
      return { fake3ds: r };
    },
  }), [client, user.id, config, t]);

  const ensurePasskey = useCallback(async () => {
    const list = passkeys ?? (await reloadPasskeys()) ?? [];
    if (list.length) return true;
    return setUpPasskey(t("passkey.reasonFirst"));
  }, [passkeys, reloadPasskeys, setUpPasskey, t]);

  const approve = useCallback(async (p: Payment, picked: PaymentChoice) => {
    let choice = picked;
    if (choice.route === "network_token" && !choice.paymentMethodId) {
      const m = await addMethod();
      if (!m) return;
      choice = { ...choice, paymentMethodId: m.id };
    }
    if (choice.route !== "network_token") choice = { ...choice, paymentMethodId: null };
    if (!(await ensurePasskey())) return;
    // Runs once the server accepted the approval, before any bank step: a raise is committed from then on, even if
    // 3-D Secure later fails or is cancelled, so Settings (and every other card) refresh here without a reload.
    const raise = choice.raise;
    const onApproved = raise ? () => {
      client.settings().then(setSettings, () => undefined);
      // Name the limit that went up: per purchase, else the monthly one.
      const perUp = !p.overLimit || raise.perPurchaseMinor > p.overLimit.perPurchaseMinor;
      toast(t("toast.limitRaised", { amount: money(perUp ? raise.perPurchaseMinor : raise.monthlyMinor, raise.currency) }), "success");
    } : undefined;
    try {
      try {
        noPasskey.current = false;
        upsertPayment(await approvePayment(deps, p, choice, onApproved));
      } catch (e) {
        // Server says there's no passkey (409 from assert/options; our list was stale): set one up, then retry once.
        if (!noPasskey.current) throw e;
        await reloadPasskeys();
        if (!(await setUpPasskey(t("passkey.reasonStale")))) return;
        upsertPayment(await approvePayment(deps, p, choice, onApproved));
      }
    } catch (e) {
      if (e instanceof CancelledError) return;
      // A failed 3-D Secure hand-off still changed the payment server-side, and an over-limit refusal carries fresh
      // limits (the card then offers the raise): pick that up.
      client.payment(p.id).then(upsertPayment, () => undefined);
      throw new Error(approvalErrorText(e, t, money, p));
    } finally {
      void reloadPasskeys();
    }
  }, [addMethod, ensurePasskey, deps, upsertPayment, client, reloadPasskeys, setSettings, toast, money, t]);

  const resume = useCallback(async (p: Payment) => {
    try {
      // WS bodies never carry the client secret: fetch it (GET returns nextAction while requires_action).
      const fresh = await client.payment(p.id);
      upsertPayment(fresh);
      if (fresh.status !== "requires_action" || !fresh.nextAction) return;
      upsertPayment(await finishAction(deps, fresh));
    } catch (e) {
      if (e instanceof CancelledError) return;
      client.payment(p.id).then(upsertPayment, () => undefined);
      throw new Error(approvalErrorText(e, t, money, p));
    }
  }, [deps, upsertPayment, client, money, t]);

  const decline = useCallback(async (p: Payment) => {
    try { upsertPayment(await client.declinePayment(p.id)); } catch (e) { throw new Error(approvalErrorText(e, t, money, p)); }
  }, [client, upsertPayment, money, t]);

  const cancel = useCallback(async (p: Payment) => {
    try { upsertPayment(await client.cancelPayment(p.id)); } catch (e) {
      client.payment(p.id).then(upsertPayment, () => undefined);
      throw new Error(approvalErrorText(e, t, money, p));
    }
  }, [client, upsertPayment, money, t]);

  const review = useCallback((p: Payment) => {
    if (p.sessionId) router.push(`/app?s=${encodeURIComponent(p.sessionId)}`);
    else setSheet(p.id);
  }, [router]);

  const value = useMemo<PaymentsCtx>(() => ({
    config, methods, methodsError, reloadMethods, setMethods, passkeys, reloadPasskeys, addMethod, setUpPasskey, approve, resume, decline, cancel, review,
  }), [config, methods, methodsError, reloadMethods, passkeys, reloadPasskeys, addMethod, setUpPasskey, approve, resume, decline, cancel, review]);

  const sheetPayment = sheet ? payments.find((x) => x.id === sheet) ?? null : null;

  return (
    <Ctx.Provider value={value}>
      {children}
      <AddMethodDialog
        open={!!adding}
        onClose={(m) => { adding?.(m); setAdding(null); if (m) void reloadMethods(); }}
      />
      <PasskeyDialog
        ask={passkeyAsk}
        reloadPasskeys={reloadPasskeys}
        onDone={(ok) => { passkeyAsk?.done(ok); setPasskeyAsk(null); }}
      />
      <BankDialog bank={bank} onDone={(r) => { bank?.done(r); setBank(null); }} />
      <Modal open={!!sheetPayment} onClose={() => setSheet(null)} title={t("reviewTitle")} size="md">
        {sheetPayment && <PaymentCard p={sheetPayment} />}
      </Modal>
    </Ctx.Provider>
  );
}

// ---------------------------------------------------------------- inline card

const STATUS_STYLE: Record<Payment["status"], { tone: "warn" | "accent" | "success" | "muted" | "danger" }> = {
  proposed: { tone: "warn" },
  processing: { tone: "accent" },
  requires_action: { tone: "warn" },
  authorized: { tone: "accent" },
  succeeded: { tone: "success" },
  partially_refunded: { tone: "muted" },
  refunded: { tone: "muted" },
  declined: { tone: "muted" },
  expired: { tone: "muted" },
  canceled: { tone: "muted" },
  failed: { tone: "danger" },
};
const TONE: Record<string, string> = { warn: "badge-warn", accent: "badge-accent", success: "badge-success", muted: "", danger: "badge-danger" };

export function StatusBadge({ status }: { status: Payment["status"] }) {
  const t = useT("app.payments.status");
  const s = STATUS_STYLE[status];
  return <span className={cx("badge shrink-0", TONE[s.tone])} data-testid="payment-status">{t(status)}</span>;
}

export function PaymentCard({ p }: { p: Payment }) {
  const t = useT("app.payments.card");
  const tp = useT("app.payments");
  const money = useMoney();
  const pay = usePayments();
  const awaiting = p.status === "proposed" || p.status === "requires_action";
  const now = useNow(awaiting);
  const status = liveStatus(p, now);
  const methods = pay.methods ?? [];
  const [chosen, setChosen] = useState<string | null>(null);
  const methodId = chosen && methods.some((m) => m.id === chosen) ? chosen : pickDefaultMethod(methods, p);
  // How to pay: available routes only, the best one (user's preference order) preselected.
  const routes = visibleRoutes(p);
  const [chosenRoute, setChosenRoute] = useState<RouteKind | null>(null);
  const routeKind = chosenRoute && routes.some((r) => r.kind === chosenRoute) ? chosenRoute : pickDefaultRoute(p);
  const route = routes.find((r) => r.kind === routeKind) ?? null;
  const noRoute = noRouteText(p);
  const [busy, setBusy] = useState<null | "approve" | "decline" | "resume" | "cancel">(null);
  const [error, setError] = useState<string | null>(null);
  const headingId = `pay-${p.id}-h`;
  const total = money(p.amountMinor, p.currency);
  // The server decides the limit state (overLimit); the card only renders it.
  const limit = status === "proposed" ? p.overLimit ?? null : null;
  const raise = limit ? limitRaise(p) : null;
  // Over a limit that can't be raised (currency changed, above the maximum): no approve control at all.
  const approvable = !limit || canApprove(p);
  const converted = p.cap.currency.toUpperCase() !== p.currency.toUpperCase();

  async function run(kind: "approve" | "decline" | "resume" | "cancel", fn: () => Promise<void>) {
    setBusy(kind); setError(null);
    try { await fn(); } catch (e) { setError(errorMessage(e)); } finally { setBusy(null); }
  }

  const live = status === "proposed" || status === "requires_action";
  // One of the thread cards (.vc): what is being paid and to whom in the head, the items and the total in the body, then
  // Decline (ghost) and Approve (the one ink button). Once answered, the outcome line takes the buttons' place.
  return (
    <section aria-labelledby={headingId} data-testid="payment-card" data-status={status} data-payment-id={p.id} data-live={live || undefined} className="card vc vx-rise">
      <div className="vc-head">
        <span className="tile" aria-hidden><Icon name="card" /></span>
        <div className="vc-head-text">
          <p className="vc-title" id={headingId}>{status === "proposed" ? t("payQuestion", { merchant: p.merchant.name }) : t("paymentTo", { merchant: p.merchant.name })}</p>
          <p className="vc-sub truncate">
            <span className="sr-only" data-testid="payment-merchant">{p.merchant.name}</span>
            {p.merchant.domain && <span>{p.merchant.domain} · </span>}<span data-testid="payment-purpose">{p.purpose}</span>
          </p>
        </div>
        <StatusBadge status={status} />
      </div>

      <div className="vc-body">
        {p.newMerchant && status === "proposed" && <p><span className="badge badge-warn" data-testid="payment-new-merchant">{t("newMerchant")}</span></p>}
        {p.items.length > 0 && (
          <table className="w-full text-fs-14 leading-5" data-testid="payment-items">
            <caption className="sr-only">{t("items")}</caption>
            <thead className="sr-only"><tr><th scope="col">{t("itemName")}</th><th scope="col">{t("itemPrice")}</th></tr></thead>
            <tbody>
              {p.items.map((i, n) => (
                <tr key={n} className="align-top">
                  <td className="py-1 pe-3">
                    <span className="tabular-nums text-muted">{i.quantity} ×</span> {i.name}
                    {i.unitAmountMinor !== null && i.quantity > 1 && <span className="ms-1 text-fs-13 text-faint-text">{t("each", { price: money(i.unitAmountMinor, p.currency) })}</span>}
                  </td>
                  <td className="py-1 text-end tabular-nums">{i.unitAmountMinor !== null ? money(i.unitAmountMinor * i.quantity, p.currency) : ""}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <FlightDetails p={p} />
        <div className="flex items-baseline justify-between gap-3 border-t border-border pt-3">
          <span className="text-fs-14 text-muted">{t("total")}</span>
          <span className="font-display text-fs-20 font-[650] leading-7 tracking-tight tabular-nums" data-testid="payment-total">{total}</span>
        </div>
        {converted && (
          <p className="text-fs-13 text-muted" data-testid="payment-cap">
            {p.cap.fxRate
              ? t("capConvertedRate", { amount: money(p.cap.amountMinor, p.cap.currency), from: p.currency, rate: p.cap.fxRate, to: p.cap.currency })
              : t("capConverted", { amount: money(p.cap.amountMinor, p.cap.currency) })}
          </p>
        )}
        {status === "proposed" && (
          <>
            {noRoute ? (
              <p role="note" className="vc-note" data-tone="warn" data-testid="payment-no-route"><Icon name="shield" /><span>{noRoute}</span></p>
            ) : (
              <RoutePicker
                p={p} value={routeKind} onChange={setChosenRoute} disabled={!!busy}
                method={methods.find((m) => m.id === methodId) ?? null}
              />
            )}
            {routeKind === "network_token" && !noRoute && (
              <MethodPicker paymentId={p.id} methods={pay.methods} value={methodId} onChange={setChosen} disabled={!!busy} />
            )}
            {route && !noRoute && <p className="vc-note" data-testid="payment-route-hint"><Icon name="shield" />{routeExplanation(route, p)}</p>}
            {limit && (
              <p role="note" className="vc-note" data-tone="warn" data-testid="payment-over-limit">
                <Icon name="shield" />
                <span>
                  {overLimitText(limit, money(p.cap.amountMinor, p.cap.currency), tp, money)}{" "}
                  <Link href="/app/settings#spend" className="link" data-testid="payment-change-limits">{t("changeLimits")}</Link>
                </span>
              </p>
            )}
            {limit && raise && <p className="text-fs-13 leading-[18px] text-muted" data-testid="payment-raise-note">{raiseNoteText(limit, raise, tp, money)}</p>}
          </>
        )}
        {status !== "proposed" && <PaymentOutcome p={p} status={status} busy={busy} onResume={() => run("resume", () => pay.resume(p))} onDecline={() => run("decline", () => pay.decline(p))} onCancel={() => run("cancel", () => pay.cancel(p))} />}
        {error && <ErrorBox>{error}</ErrorBox>}
      </div>
      {status === "proposed" && (
        <div className="vc-foot">
          <p className="vc-foot-note">
            <span className="tabular-nums" role="timer" aria-live="off" data-testid="payment-countdown">{t("expiresIn", { time: countdown(p, now) })}</span>
            <span className="max-[480px]:hidden"> · {t("confirmNote", { total })}</span>
          </p>
          {/* Over a limit that can't be raised: nothing looks approvable, Decline is the action. */}
          <button type="button" className={cx("btn", approvable ? "btn-ghost" : "btn-primary")} disabled={!!busy} onClick={() => run("decline", () => pay.decline(p))} data-testid="payment-decline">
            {busy === "decline" && <Spinner className="size-4" />}{t("decline")}
          </button>
          {approvable && (
            <button
              type="button" className="btn btn-primary" disabled={!!busy || !route} data-testid="payment-approve"
              onClick={() => route && run("approve", () => pay.approve(p, { route: route.kind, paymentMethodId: route.kind === "network_token" ? methodId : null, raise }))}
            >
              {busy === "approve" && <Spinner className="size-4" label={t("approving")} />}
              {raise ? t("raiseApprove", { total }) : t("approve", { total })}
            </button>
          )}
        </div>
      )}
    </section>
  );
}

export function PaymentsBanner() {
  const { payments, openSessionId } = useAppPayments();
  const pay = usePayments();
  const onPaymentsPage = (usePathname() ?? "").startsWith("/app/payments"); // its "Waiting for you" section shows the same rows
  const t = useT("app.payments.banner");
  const money = useMoney();
  const any = payments.some((p) => p.status === "proposed" || p.status === "requires_action");
  const now = useNow(any);
  const list = pendingElsewhere(payments, openSessionId, now);
  if (!list.length || onPaymentsPage) return null;
  return (
    <div role="region" aria-label={t("label")} data-testid="payments-banner" className="app-banner shrink-0 !justify-start !bg-warn-soft !text-text px-3 py-2 sm:px-4">
      <ul className="mx-auto flex w-full max-w-3xl flex-col gap-1.5">
        {list.slice(0, 3).map((p) => (
          <li key={p.id} className="flex items-center gap-3 text-sm" data-payment-id={p.id}>
            <Icon name="card" className="size-4 shrink-0 text-warn" />
            <span className="min-w-0 flex-1 truncate">
              <span className="font-medium">{p.status === "requires_action" ? t("confirmBank") : t("approvePayment")}:</span>{" "}
              {t("line", { amount: money(p.amountMinor, p.currency), merchant: p.merchant.name })}
              <span className="hidden text-muted sm:inline"> · {t("expiresIn", { time: countdown(p, now) })}</span>
            </span>
            <button type="button" className="btn btn-primary btn-sm shrink-0" onClick={() => pay.review(p)} aria-label={t("reviewLabel", { amount: money(p.amountMinor, p.currency), merchant: p.merchant.name })}>{t("review")}</button>
          </li>
        ))}
        {list.length > 3 && <li className="text-xs text-muted"><Link href="/app/payments#waiting" className="underline">{t("more", { count: list.length - 3 })}</Link></li>}
      </ul>
    </div>
  );
}

// ---------------------------------------------------------------- dialogs

function AddMethodDialog({ open, onClose }: { open: boolean; onClose: (m: PaymentMethod | null) => void }) {
  const { client } = useAppClient();
  const { toast } = useAppToast();
  const { config } = usePayments();
  const t = useT("app.payments.addMethod");
  const [busy, setBusy] = useState<FakeCard | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { if (open) { setError(null); setBusy(null); } }, [open]);

  async function addFake(card: FakeCard) {
    setBusy(card); setError(null);
    try {
      const s = await client.setupPaymentMethod("web");
      const m = await client.syncPaymentMethod(s.setupIntentId, card);
      toast(t("saved", { method: methodText(m) }), "success", PM_TOAST);
      onClose(m);
    } catch (e) { setError(errorMessage(e)); } finally { setBusy(null); }
  }
  const saved = (m: PaymentMethod) => { toast(t("saved", { method: methodText(m) }), "success", PM_TOAST); onClose(m); };

  return (
    <Modal
      open={open} onClose={() => onClose(null)} dismissable={!busy}
      title={<span className="flex items-center gap-2"><Icon name="card" className="size-5 text-accent" />{t("title")}</span>}
      description={config?.processor === "fake" ? t("descriptionTest") : t("descriptionStripe")}
    >
      <div data-testid="add-method">
        {config?.processor === "fake" && (
          <div className="grid gap-2" role="group" aria-label={t("testCards")}>
            {TEST_CARDS.map((c) => (
              <button key={c.card} type="button" className="btn btn-secondary h-auto justify-start rounded-2xl py-3 text-start" disabled={!!busy} onClick={() => addFake(c.card)} data-testid={`test-card-${c.card}`}>
                {busy === c.card ? <Spinner /> : <Icon name="card" className="size-5 text-accent" />}
                <span>
                  <span className="block font-medium">{t(`cards.${c.card}.label`)}</span>
                  <span className="block text-xs text-muted">{t(`cards.${c.card}.hint`)}</span>
                </span>
              </button>
            ))}
          </div>
        )}
        {config?.processor === "stripe" && config.publishableKey && open && (
          <Suspense fallback={<div className="flex justify-center py-8"><Spinner /></div>}>
            <StripeSetup publishableKey={config.publishableKey} onSaved={saved} onCancel={() => onClose(null)} />
          </Suspense>
        )}
        {(!config || !config.processor || (config.processor === "stripe" && !config.publishableKey)) && (
          <p className="text-sm text-muted">{t("unavailable")}</p>
        )}
        {error && <div className="mt-3"><ErrorBox>{error}</ErrorBox></div>}
        <p className="mt-4 flex items-start gap-2 text-xs text-muted">
          <Icon name="shield" className="mt-px size-4 shrink-0 text-success" />
          {t("note")}
        </p>
      </div>
    </Modal>
  );
}

