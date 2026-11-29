// Settings → Plan & billing (docs/BILLING.md). iOS / Android: plans are bought with App Store / Google Play in-app
// purchase (components/StoreBilling.tsx). The web build (below): Stripe — current plan + status, card, change plan,
// cancel/resume, invoices.
// Starting a paid plan needs a saved card: pick one or add one in Stripe's PaymentSheet (setup mode, off-session use),
// then the 1-month free trial starts. Test mode (fake processor): test-card buttons + a simulated bank dialog.
// Both screens show today's AI allowance in the plan card (amount left and local reset time, S7; docs/BILLING.md
// "Today's allowance"), opening Settings → Usage for the full card. No model names anywhere.
import { isSelfHosted } from "@/lib/server";
import { HermesApiError, startPlan, switchPlan, type PlanCheckoutDeps } from "@hermes/client";
import type { Billing, BillingInterval, BillingInvoice, PaidPlanId, PaymentMethod, PlanId, PlanInfo } from "@hermes/protocol";
import { classifyChange, formatPlanPrice, methodLabel, paymentsTestMode, planDef, PUBLIC_PLANS, TRIAL_DAYS, trialDaysLeft, trialFor } from "@hermes/protocol";
import { Redirect, useLocalSearchParams, useRouter } from "expo-router";
import * as WebBrowser from "expo-web-browser";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Alert, Platform, RefreshControl, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { ScreenHeader } from "@/components/ScreenHeader";
import { AllowanceRow, usePlanUsage } from "@/components/settings/Allowance";
import { Glyph } from "@/components/Glyph";
import { TITLE_MAX_SCALE, Button, Card, CheckMark, PageTitle, Pill, Row, SectionTitle, Segmented, Sheet, SheetOption, Skeleton, SkeletonRows, Stagger, useScrolled } from "@/components/ui";
import { IS_E2E } from "@/lib/config";
import { trialLabel } from "@/lib/format";
import { hermes } from "@/lib/hermes";
import { usesStoreBilling } from "@/lib/iap";
import { sanitizeServerCopy } from "@/lib/policy";
import { StoreBillingScreen } from "@/components/StoreBilling";
import { refreshBilling, refreshPaymentMethods, refreshPaymentsConfig, setState, useStore } from "@/lib/store";
import { addCardWithPaymentSheet, stripeHandleNextAction, stripeHandleNextActionForSetup } from "@/lib/stripe";
import { colors, space, type, themed, weight } from "@/theme";
import { tr, trf } from "@/i18n";

type FakeCard = "visa" | "visa_3ds" | "declined";
const TEST_CARDS: Array<{ id: FakeCard; title: string }> = [
  { id: "visa", title: "Visa ••4242" }, { id: "visa_3ds", title: "3-D Secure card ••3184" }, { id: "declined", title: "Declining card ••0002" },
];
const day = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" }) : "");
/** "C$14.99/month" in the device language. */
const perPrice = (price: string, i: BillingInterval | null | undefined) => trf(i === "year" ? "{price}/year" : "{price}/month", { price });
class Cancelled extends Error {}

function errText(e: unknown) {
  if (e instanceof HermesApiError) return sanitizeServerCopy(e.message, Platform.OS, e.code);
  return e instanceof Error ? sanitizeServerCopy(e.message, Platform.OS) : tr("Something went wrong.");
}

function status(b: Billing): { label: string; tone: "accent" | "ok" | "warn" | "bad" | "dim" } {
  if (b.complimentary) return { label: "Provided by Vixi AI", tone: "accent" };
  if (b.status === "trialing") return { label: trialLabel(trialDaysLeft(b)), tone: "accent" };
  if (b.status === "past_due") return { label: "Payment failed", tone: "bad" };
  if (b.cancelAtPeriodEnd) return { label: "Ends soon", tone: "warn" };
  if (b.status === "active") return { label: "Active", tone: "ok" };
  if (b.status === "canceled") return { label: "Ended", tone: "dim" };
  return { label: "Free", tone: "dim" };
}

export default function BillingScreen() {
  if (isSelfHosted()) return <Redirect href="/settings/account" />;
  return usesStoreBilling(Platform.OS) ? <StoreBillingScreen /> : <StripeBillingScreen />;
}

function StripeBillingScreen() {
  const insets = useSafeAreaInsets();
  const { scrolled, scrollProps } = useScrolled();
  const sell = true;
  const billing = useStore((s) => s.billing);
  const config = useStore((s) => s.paymentsConfig);
  const methods = useStore((s) => s.paymentMethods);
  const currency = useStore((s) => s.settings?.currency ?? "CAD");
  const [interval, setPeriod] = useState<BillingInterval>("month");
  const [invoices, setInvoices] = useState<BillingInvoice[] | null>(null);
  const { usage, reload: reloadUsage } = usePlanUsage();
  const [refreshing, setRefreshing] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [checkout, setCheckout] = useState<{ plan: PaidPlanId; interval: BillingInterval; mode: "start" | "card" } | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const [fakeOpen, setFakeOpen] = useState(false);
  const [bank, setBank] = useState<{ kind: "setup" | "payment"; done: (r: "complete" | "fail" | null) => void } | null>(null);

  const reload = useCallback(async () => {
    await Promise.all([refreshBilling(), refreshPaymentMethods(), refreshPaymentsConfig(), reloadUsage(), hermes.invoices().then(setInvoices).catch(() => setInvoices([]))]);
  }, [reloadUsage]);
  useEffect(() => { void reload(); }, [reload]);
  useEffect(() => { if (billing?.interval) setPeriod(billing.interval); }, [billing?.interval]);
  // Deep link from an Upgrade note (billing?start=pro), like the web app's /app/billing?start=pro: open the Pro checkout once.
  const { start } = useLocalSearchParams<{ start?: string }>();
  const router = useRouter();
  const startRan = useRef(false);

  const confirm = (title: string, body: string, action: string) => new Promise<boolean>((resolve) => {
    if (Platform.OS === "web") { resolve(true); return; }
    Alert.alert(title, body, [{ text: "Not now", style: "cancel", onPress: () => resolve(false) }, { text: action, onPress: () => resolve(true) }], { cancelable: true, onDismiss: () => resolve(false) });
  });

  const deps = useMemo<PlanCheckoutDeps>(() => ({
    subscribe: (b) => hermes.subscribe(b),
    changePlan: (p, i) => hermes.changePlan(p, i),
    syncBilling: (b) => hermes.syncBilling(b),
    confirmNoTrial: (message) => confirm(tr("No free trial for this card"), tr(message), tr("Subscribe now")),
    confirmIntent: async (clientSecret, kind) => {
      if (config?.processor === "stripe") { await (kind === "setup" ? stripeHandleNextActionForSetup(clientSecret) : stripeHandleNextAction(clientSecret)); return undefined; }
      const r = await new Promise<"complete" | "fail" | null>((done) => setBank({ kind, done }));
      if (!r) throw new Cancelled(tr("Confirm with your bank from Plan & billing to finish."));
      return r;
    },
  }), [config]);

  const run = async (key: string, fn: () => Promise<Billing | void>, ok?: string | ((b: Billing | void) => string)) => {
    setBusy(key); setMsg(null);
    try {
      const b = await fn();
      if (b) setState({ billing: b });
      if (ok) setMsg({ ok: true, text: typeof ok === "function" ? ok(b) : ok });
      hermes.invoices().then(setInvoices).catch(() => undefined);
      hermes.refreshInstanceSettings().catch(() => undefined);
      void reloadUsage();
      return true;
    } catch (e) {
      setMsg({ ok: e instanceof Cancelled, text: errText(e) });
      void refreshBilling();
      return false;
    } finally { setBusy(null); }
  };

  const addCard = async () => {
    if (config?.processor === "fake" && (__DEV__ || IS_E2E)) { setFakeOpen(true); return; }
    if (config?.processor !== "stripe") { setMsg({ ok: false, text: tr("Cards can't be added on this server yet.") }); return; }
    setBusy("add");
    try {
      const setup = await hermes.setupPaymentMethod("mobile", "off_session");
      if ((await addCardWithPaymentSheet(setup, currency)) === "added") {
        const m = await hermes.syncPaymentMethod(setup.setupIntentId);
        await refreshPaymentMethods(); setPicked(m.id);
      }
    } catch (e) { setMsg({ ok: false, text: errText(e) }); } finally { setBusy(null); }
  };
  const addFake = async (card: FakeCard) => {
    setFakeOpen(false); setBusy("add");
    try {
      const setup = await hermes.setupPaymentMethod("mobile", "off_session");
      const m = await hermes.syncPaymentMethod(setup.setupIntentId, card);
      await refreshPaymentMethods(); setPicked(m.id);
    } catch (e) { setMsg({ ok: false, text: errText(e) }); } finally { setBusy(null); }
  };

  const openCheckout = (plan: PaidPlanId, mode: "start" | "card" = "start") => {
    setMsg(null);
    setPicked(mode === "card" ? billing?.paymentMethod?.id ?? null : (methods?.find((m) => m.isDefault) ?? methods?.[0])?.id ?? null);
    setCheckout({ plan, interval, mode });
  };
  useEffect(() => {
    if (startRan.current || !billing || start !== "pro") return;
    startRan.current = true;
    router.setParams({ start: undefined });
    if (billing.plan === "pro" || billing.complimentary) return;
    if (billing.plan === "free") openCheckout("pro");
    else void change(PUBLIC_PLANS.find((x) => x.id === "pro") ?? planDef("pro"));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [billing, start]);
  const submitCheckout = async () => {
    if (!checkout || !picked) return;
    if (checkout.mode === "card") {
      if (await run("checkout", () => hermes.setBillingPaymentMethod(picked), tr("Card updated"))) setCheckout(null);
      return;
    }
    const c = checkout;
    // No trial for this card/account: the sheet already said "charged today", so subscribe without asking again.
    const ok = await run("checkout", async () => {
      const r = await startPlan(deps, c.plan, c.interval, picked, !trial);
      if (r.status === "cancelled") throw new Cancelled(tr("No plan was started."));
      return r.billing;
    }, (nb) => trf(nb && nb.status === "trialing" ? "Your free trial of Vixi AI {plan} has started." : "You're on Vixi AI {plan}.", { plan: planDef(c.plan).name }));
    if (ok) setCheckout(null);
  };

  const change = async (p: PlanInfo) => {
    if (!billing) return;
    if (p.id === "free") { await cancel(); return; }
    const kind = classifyChange({ plan: billing.plan, interval: billing.interval }, { plan: p.id, interval });
    const price = formatPlanPrice(p.prices[interval]);
    const body = kind === "upgrade"
      ? billing.status === "trialing" ? trf("You switch to {plan} now and your free trial continues. Then {price}.", { plan: p.name, price: perPrice(price, interval) })
        : trf("You switch to {plan} now and pay the prorated difference today. Then {price}.", { plan: p.name, price: perPrice(price, interval) })
      : trf("You keep {current} until {date}, then switch to {plan} at {price}.", { current: planDef(billing.plan).name, date: day(billing.currentPeriodEnd), plan: p.name, price: perPrice(price, interval) });
    if (!(await confirm(trf(kind === "upgrade" ? "Upgrade to {plan}?" : "Switch to {plan}?", { plan: p.name }), body, tr(kind === "upgrade" ? "Upgrade now" : "Switch later")))) return;
    await run(`plan-${p.id}`, () => switchPlan(deps, p.id, interval), kind === "upgrade" ? trf("You're on Vixi AI {plan} now.", { plan: p.name }) : trf("You'll switch to {plan} on {date}.", { plan: p.name, date: day(billing.currentPeriodEnd) }));
  };
  const cancel = async () => {
    if (!billing) return;
    const body = billing.status === "trialing"
      ? trf("You won't be charged. You keep {plan} until {date}, then move to Free. Your Vixi and its data stay.", { plan: planDef(billing.plan).name, date: day(billing.currentPeriodEnd) })
      : trf("You keep {plan} until {date}, then move to Free. Your Vixi and its data stay.", { plan: planDef(billing.plan).name, date: day(billing.currentPeriodEnd) });
    const note = billing.scheduledChange ? `\n\n${trf("Your switch to Vixi AI {plan} on {date} is canceled too. If you resume, it comes back.", { plan: planDef(billing.scheduledChange.plan).name, date: day(billing.scheduledChange.at) })}` : "";
    if (await confirm(tr(billing.status === "trialing" ? "Cancel your free trial?" : "Cancel your plan?"), body + note, tr("Cancel plan"))) {
      await run("cancel", () => hermes.cancelPlan(), tr("Your plan will end at the end of the period."));
    }
  };

  const b = billing;
  const paid = !!b && b.plan !== "free" && !b.complimentary && b.status !== "canceled";
  const st = b ? status(b) : null;
  const plans: readonly PlanInfo[] = PUBLIC_PLANS;
  const checkoutPlan = checkout ? planDef(checkout.plan) : null;
  // One trial per account AND per card: the sheet follows the picked card.
  const pickedMethod = methods?.find((m) => m.id === picked) ?? null;
  const trial = !!b && trialFor(b, pickedMethod);
  const anyTrialCard = !methods?.length || methods.some((m) => m.trialAvailable !== false);
  const pd = b?.pastDue;
  const firstCharge = new Date(Date.now() + TRIAL_DAYS * 86_400_000).toISOString();
  // The sheet keeps showing the last checkout while it slides away.
  const shownCheckout = useRef(checkout);
  if (checkout) shownCheckout.current = checkout;
  const co = checkout ?? shownCheckout.current;
  const coPlan = co ? planDef(co.plan) : null;

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <ScreenHeader largeTitle title={"Plan & billing"} scrolled={scrolled} right={paymentsTestMode(config) ? <Pill label="Test mode" tone="warn" testID="test-mode" /> : undefined} />
      <ScrollView {...scrollProps} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" contentContainerStyle={{ paddingHorizontal: space(4), paddingBottom: insets.bottom + space(12) }} testID="billing-scroll"
        refreshControl={<RefreshControl tintColor={colors.textDim} refreshing={refreshing} onRefresh={async () => { setRefreshing(true); await reload(); setRefreshing(false); }} />}>
        <PageTitle title="Plan & billing" lead="Your plan, the card it is charged to, and your invoices." />
        {!b ? (
          <Card style={{ marginTop: space(4), gap: space(3) }}>
            <Skeleton width="30%" height={12} /><Skeleton width="55%" height={24} /><Skeleton width="80%" height={12} />
          </Card>
        ) : (
          <>
            <Card style={{ marginTop: space(4) }} testID="billing-current">
              <Text style={type.small}>Your plan</Text>
              <View style={{ flexDirection: "row", alignItems: "center", gap: space(2), marginTop: space(1), flexWrap: "wrap" }}>
                <Text style={type.title2} testID="billing-plan-name" maxFontSizeMultiplier={TITLE_MAX_SCALE}>Vixi AI {planDef(b.plan).name}</Text>
                {st ? <Pill label={st.label} tone={st.tone} testID="billing-status" /> : null}
              </View>
              <Text style={[type.small, { marginTop: space(1) }]}>{tr(`${planDef(b.plan).intelligence} intelligence`)}{paid && b.interval ? ` · ${tr(b.interval === "year" ? "billed yearly" : "billed monthly")}` : ""}</Text>
              <Text style={[type.body, { marginTop: space(3) }]} testID="billing-detail">
                {b.complimentary ? "Your account has Vixi AI Pro, provided by the Vixi AI team."
                  : b.status === "free" ? tr(b.trialEligible ? "You're on Free. Upgrade any time — paid plans start with a 1-month free trial." : "You're on Free. Upgrade any time.")
                    : b.status === "canceled" ? (b.endedReason === "payment_failed"
                      ? trf("Your paid plan ended on {date} because the payment didn't go through. You're on Free now; your Vixi and everything in it is kept. Pick a plan below to start again.", { date: day(b.endedAt) })
                      : trf("Your paid plan ended on {date}. You're on Free; everything is kept.", { date: day(b.endedAt) }))
                      : b.status === "past_due" ? (pd?.retryAt && pd.endsAt
                        ? trf("Your last payment didn't go through. We'll try again on {retry} — or update your card and we'll retry right away. If it isn't paid by {date}, you'll move to Free (nothing is deleted).", { retry: day(pd.retryAt), date: day(pd.endsAt) })
                        : pd?.endsAt ? trf("Your last payment didn't go through. Update your card — we'll retry right away. If it isn't paid by {date}, you'll move to Free (nothing is deleted).", { date: day(pd.endsAt) })
                          : "Your last payment didn't go through. Update your card to keep your plan.")
                        : b.cancelAtPeriodEnd ? trf("Ends on {date}, then you move to Free. You can resume until then.", { date: day(b.currentPeriodEnd) })
                          : b.status === "trialing" && b.nextCharge ? trf("Free until {date}, then {price}. Cancel before then and you won't be charged.", { date: day(b.trialEndsAt), price: perPrice(formatPlanPrice(b.nextCharge.amountMinor), b.scheduledChange?.interval ?? b.interval) })
                            : b.nextCharge ? trf("Renews on {date} for {price}.", { date: day(b.nextCharge.at), price: formatPlanPrice(b.nextCharge.amountMinor) }) : ""}
              </Text>
              {b.scheduledChange ? <Text style={[type.small, { marginTop: space(2) }]} testID="billing-scheduled">{trf(b.scheduledChange.interval === "year" ? "Switching to Vixi AI {plan} (yearly) on {date}." : "Switching to Vixi AI {plan} (monthly) on {date}.", { plan: planDef(b.scheduledChange.plan).name, date: day(b.scheduledChange.at) })}</Text> : null}
              <AllowanceRow usage={usage} />
              {paid && sell ? (
                <>
                  <View style={styles.divider} />
                  <Row icon="card-outline" title={b.paymentMethod ? trf("Charged to {card}", { card: b.paymentMethod.label }) : tr("No card on file")} subtitle={b.paymentMethod?.expMonth && b.paymentMethod.expYear ? trf("Expires {date}", { date: `${String(b.paymentMethod.expMonth).padStart(2, "0")}/${String(b.paymentMethod.expYear).slice(-2)}` }) : null}
                    right={<Button title="Change" kind="secondary" size="sm" onPress={() => openCheckout(b.plan as PaidPlanId, "card")} testID="billing-change-card" />} />
                  {b.cancelAtPeriodEnd ? (
                    <View style={styles.foot}>
                      <Button title="Resume plan" size="md" busy={busy === "resume"} onPress={() => void run("resume", () => hermes.resumePlan(), (nb) => (nb && nb.scheduledChange ? trf("Your plan will continue. Switching to Vixi AI {plan} on {date}.", { plan: planDef(nb.scheduledChange.plan).name, date: day(nb.scheduledChange.at) }) : tr("Your plan will continue.")))} testID="billing-resume" />
                    </View>
                  ) : null}
                </>
              ) : null}
            </Card>
            {msg ? <Text style={[styles.msg, msg.ok && { color: colors.textDim }]} accessibilityLiveRegion="polite" testID="billing-msg">{msg.text}</Text> : null}

            {!b.complimentary && sell ? (
              <>
                <SectionTitle>Plans</SectionTitle>
                <Segmented testID="billing-interval" value={interval} options={[{ value: "month", label: "Monthly" }, { value: "year", label: "Yearly · 2 months free" }]} onChange={setPeriod} />
                {plans.map((p, pi) => {
                  const current = p.id === (b.status === "canceled" ? "free" : b.plan) && (p.id === "free" || b.interval === interval);
                  const kind = paid ? classifyChange({ plan: b.plan, interval: b.interval }, { plan: p.id, interval }) : null;
                  const label = current ? null
                    : !paid ? (p.id === "free" ? null : b.trialEligible && anyTrialCard ? tr("Start 1-month free trial") : trf("Subscribe to {plan}", { plan: p.name }))
                      : p.id === "free" ? tr("Switch to Free") : kind === "upgrade" ? trf("Upgrade to {plan}", { plan: p.name }) : trf("Switch to {plan}", { plan: p.name });
                  // One ink primary in the list: the top plan, when choosing it moves you up (not a switch or downgrade).
                  const primary = !!label && p.id === "pro" && !(paid && kind !== "upgrade");
                  return (
                    <Stagger key={p.id} i={pi}>
                      <Card style={{ marginTop: space(3) }} testID={`billing-plan-${p.id}`}>
                        <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", minHeight: 22 }}>
                          <Text style={type.heading}>{p.name}</Text>
                          {current ? <Pill label="Current plan" tone="accent" /> : null}
                        </View>
                        <Text style={[type.title2, { marginTop: space(2) }]} maxFontSizeMultiplier={TITLE_MAX_SCALE}>
                          {p.id === "free" ? tr("Free") : formatPlanPrice(p.prices[interval])}
                          {p.id === "free" ? null : <Text style={styles.per}>{tr(interval === "year" ? "/year" : "/month")}</Text>}
                        </Text>
                        <Text style={[type.small, { marginTop: 2 }]}>{tr(`${p.intelligence} intelligence`)}</Text>
                        <View style={{ marginTop: space(3), gap: space(2) }}>
                          {p.features.filter((f) => !/intelligence$/i.test(f)).map((f) => (
                            <View key={f} style={{ flexDirection: "row", gap: space(2), alignItems: "flex-start" }}>
                              <View style={{ marginTop: 2 }}><Glyph name="check" size={14} color={colors.textFaint} stroke={2} /></View>
                              <Text style={[type.small, { flex: 1, color: colors.text }]}>{tr(f)}</Text>
                            </View>
                          ))}
                        </View>
                        {label ? <Button title={label} kind={primary ? "primary" : "secondary"} style={{ marginTop: space(4) }}
                          busy={busy === `plan-${p.id}`} testID={`billing-choose-${p.id}`}
                          onPress={() => (paid ? void change(p) : openCheckout(p.id as PaidPlanId))} /> : null}
                      </Card>
                    </Stagger>
                  );
                })}
                <Text style={[type.small, { marginTop: space(3), paddingHorizontal: 4 }]}>Prices in Canadian dollars; taxes may apply. Upgrades apply now (you pay the difference); downgrades and billing-period changes apply at the end of the period.</Text>
              </>
            ) : null}

            <SectionTitle>Invoices</SectionTitle>
            <View testID="billing-invoices">
              {invoices === null ? <SkeletonRows n={2} /> : invoices.length === 0 ? <Text style={[type.small, { paddingHorizontal: 4 }]}>No invoices yet.</Text> : (
                <Card>
                  {invoices.map((i, n) => (
                    <Row key={i.id} icon="receipt-outline" title={`${day(i.date)} · ${formatPlanPrice(i.amountMinor, i.currency)}`} subtitle={`${i.number ?? tr("Invoice")} · ${tr(i.status === "paid" ? "Paid" : i.status === "open" ? "Due" : i.status === "void" ? "Void" : "Unpaid")}`}
                      onPress={i.pdfUrl || i.hostedUrl ? () => void WebBrowser.openBrowserAsync((i.hostedUrl ?? i.pdfUrl)!) : undefined} testID={`billing-invoice-${n}`} />
                  ))}
                </Card>
              )}
            </View>

            {paid && sell && !b.cancelAtPeriodEnd ? (
              <>
                <View style={{ height: space(8) }} />
                <Card>
                  <Row icon="close-circle-outline" danger title={tr(busy === "cancel" ? "Cancelling…" : b.status === "trialing" ? "Cancel free trial" : "Cancel plan")} onPress={busy === "cancel" ? undefined : () => void cancel()} testID="billing-cancel" />
                </Card>
              </>
            ) : null}
          </>
        )}
      </ScrollView>

      <Sheet open={sell && !!checkout} onClose={() => setCheckout(null)} testID="billing-checkout"
        title={!co || !coPlan ? undefined : co.mode === "card" ? tr("Card for your plan") : trf(trial ? "Start your free month of Vixi AI {plan}" : "Subscribe to Vixi AI {plan}", { plan: coPlan.name })}
        footer={co && coPlan ? (
          <View style={{ gap: space(2) }}>
            <Button title={co.mode === "card" ? tr("Use this card") : trial ? tr("Start free trial") : trf("Pay {price} and subscribe", { price: formatPlanPrice(coPlan.prices[co.interval]) })} disabled={!picked} busy={busy === "checkout"}
              onPress={() => void submitCheckout()} testID="billing-start" />
            <Button title="Not now" kind="ghost" onPress={() => setCheckout(null)} testID="billing-checkout-close" />
            <Text style={[type.caption, { textAlign: "center" }]}>Card details go straight to Stripe; Vixi AI never sees them.</Text>
          </View>
        ) : undefined}>
        {co && coPlan ? (
          <>
            {co.mode === "start" ? (
              <Text style={[type.body, { color: colors.textDim }]} testID="billing-checkout-terms">
                {trial
                  ? trf("Today {zero}. Free for 1 month, then {price} from {date}. We remind you 3 days before; cancel before then and you won't be charged.", { zero: formatPlanPrice(0), price: perPrice(formatPlanPrice(coPlan.prices[co.interval]), co.interval), date: day(firstCharge) })
                  : trf(co.interval === "year" ? "{price} today, then every year until you cancel." : "{price} today, then every month until you cancel.", { price: formatPlanPrice(coPlan.prices[co.interval]) })}
                {b?.trialEligible && !trial ? ` ${trf("This card was already used for a free trial, so Vixi AI {plan} starts today at {price}. Use a different card to get the free month.", { plan: coPlan.name, price: perPrice(formatPlanPrice(coPlan.prices[co.interval]), co.interval) })}` : ""}
              </Text>
            ) : <Text style={[type.body, { color: colors.textDim }]}>Future charges for your plan go to this card.</Text>}
            <Text style={[type.small, { fontWeight: weight.semibold, marginTop: space(5), marginBottom: space(1), paddingHorizontal: 4 }]}>Card</Text>
            <View style={{ marginHorizontal: -space(2) }}>
              {(methods ?? []).map((m: PaymentMethod) => (
                <SheetOption key={m.id} icon="card-outline" label={methodLabel(m)} onPress={() => setPicked(m.id)} testID={`billing-pick-${m.last4}`} selected={picked === m.id}
                  right={(
                    <View style={{ flexDirection: "row", alignItems: "center", gap: space(2) }}>
                      {co.mode === "start" && b?.trialEligible && m.trialAvailable === false ? <Text style={type.small} testID={`billing-trial-used-${m.last4}`}>Trial used</Text> : null}
                      {m.isDefault ? <Text style={type.small}>Default</Text> : null}
                      {picked === m.id ? <CheckMark size={18} color={colors.text} /> : <View style={{ width: 18 }} />}
                    </View>
                  )} />
              ))}
              <SheetOption icon="add" label="Add a card" disabled={busy === "add"} onPress={() => void addCard()} testID="billing-add-card" />
            </View>
            {msg && !msg.ok ? <Text style={styles.msg} accessibilityLiveRegion="polite" testID="billing-checkout-error">{msg.text}</Text> : null}
          </>
        ) : null}
      </Sheet>

      <Sheet open={fakeOpen} onClose={() => setFakeOpen(false)} title="Add a test card" testID="billing-fake-cards">
        <Text style={[type.body, { color: colors.textDim, marginBottom: space(3) }]}>Test mode: pick a simulated card. No card details are entered or stored.</Text>
        <View style={{ marginHorizontal: -space(2) }}>
          {TEST_CARDS.map((c) => <SheetOption key={c.id} icon="card-outline" label={c.title} onPress={() => void addFake(c.id)} testID={`billing-fake-${c.id}`} />)}
        </View>
      </Sheet>

      <Sheet open={!!bank} onClose={() => { bank?.done(null); setBank(null); }} title="Bank confirmation" testID="billing-bank"
        footer={(
          <View style={{ gap: space(2) }}>
            <Button title="Complete" onPress={() => { bank?.done("complete"); setBank(null); }} testID="billing-bank-complete" />
            <Button title="Fail" kind="ghost" onPress={() => { bank?.done("fail"); setBank(null); }} testID="billing-bank-fail" />
          </View>
        )}>
        <Text style={[type.body, { color: colors.textDim }]}>Test mode: {bank?.kind === "setup" ? "your bank asks you to allow future charges for your plan." : "your bank asks you to confirm today's payment."}</Text>
      </Sheet>
    </View>
  );
}

const styles = themed(() => StyleSheet.create({
  msg: { ...type.small, color: colors.dangerText, marginTop: space(3), paddingHorizontal: 4 },
  per: { ...type.body, color: colors.textDim, fontWeight: weight.regular, letterSpacing: 0 },
  divider: { height: StyleSheet.hairlineWidth, backgroundColor: colors.border, marginTop: space(4), marginBottom: space(1) },
  foot: { flexDirection: "row", justifyContent: "flex-end", marginTop: space(2) },
}));
