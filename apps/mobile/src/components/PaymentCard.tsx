// Inline payment card (docs/PAYMENTS.md "UI"), one of the card family (docs/design/SYSTEM.md): card tile, the merchant
// and the amount, the rows (items, Total), how to pay, then the footer: Decline beside the ink hold-to-pay button
// (hold + biometrics to approve). While it waits the card is lifted. Afterwards the same card follows the payment live
// as a quiet line with a status badge (3-D Secure, authorized, paid + receipt, failed, ...) over its receipt lines.
// Approval logic is shared with web (packages/client approvePayment / finishAction); this file is presentation plus
// the phone-specific proof (biometric-bound payment key) and 3-D Secure (Stripe RN, or the fake bank dialog).
import { Ionicons } from "@expo/vector-icons";
import {
  approvePayment, canApprove, finishAction, limitRaise, pickDefaultMethod, pickDefaultRoute, secondsLeft, visibleRoutes, type ApprovalDeps, type Payment,
  type PaymentMethod, type PaymentRoute, type RouteKind,
} from "@hermes/client";
import {
  duffelDetails, duffelSliceText, formatMoney, isAwaitingUser, methodLabel, paymentStatusText, routeOptionText, USER_CANCELABLE_STATUSES,
  verificationText,
} from "@hermes/protocol";
import { useRouter } from "expo-router";
import * as WebBrowser from "expo-web-browser";
import { useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import Animated, { LinearTransition } from "react-native-reanimated";
import { hermes } from "@/lib/hermes";
import { haptics } from "@/lib/haptics";
import { paymentFeedback } from "@/lib/hapticsCore";
import { DURATION, motion } from "@/lib/motion";
import { paymentKey } from "@/lib/paymentKey";
import { pt } from "@/lib/payment-strings";
import {
  capNote, capWarning, countdownText, itemLine, overLimitText, paidWithLine, paymentErrorText, raiseNoteText, REAUTH_TEXT, routeExplanation, statusTone,
  webPaymentUrl,
} from "@/lib/payments";
import { applyPayment, setState, signOut, useStore } from "@/lib/store";
import { stripeHandleNextAction } from "@/lib/stripe";
import { colors, font, height, radius, size, space, type, themed, weight } from "@/theme";
import { cardIn } from "./chat/anim";
import { HoldToApprove } from "./HoldToApprove";
import { Glyph } from "./Glyph";
import { Button, Card, CheckMark, CHROME_MAX_SCALE, IconTile, Pill, Sheet, tap } from "./ui";

/** Ticks once a second while `on` (countdowns). */
function useNow(on: boolean) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!on) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [on]);
  return now;
}

type BankAnswer = "complete" | "fail";

/** `onOpenChat`: where the card is shown outside its chat (Inbox), a small link back to that chat. */
export function PaymentCard({ p, testID = "payment-card", onOpenChat }: { p: Payment; testID?: string; onOpenChat?: () => void }) {
  const router = useRouter();
  const methods = useStore((s) => s.paymentMethods);
  const config = useStore((s) => s.paymentsConfig);
  const userId = useStore((s) => s.user?.id ?? null);
  const settings = useStore((s) => s.settings);
  const all = useStore((s) => s.payments);
  const awaiting = p.status === "proposed" || p.status === "requires_action";
  const now = useNow(awaiting);
  const open = isAwaitingUser(p, now);
  const [chosen, setChosen] = useState<string | null>(null);
  const [chosenRoute, setChosenRoute] = useState<RouteKind | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reauth, setReauth] = useState(false);
  const [busy, setBusy] = useState<null | "decline" | "continue" | "cancel">(null);
  const [bank, setBank] = useState<{ resolve: (a: BankAnswer) => void; reject: (e: Error) => void } | null>(null);
  const bankRef = useRef(bank);
  bankRef.current = bank;
  useEffect(() => () => bankRef.current?.reject(new Error("Bank confirmation cancelled.")), []);

  const list = methods ?? [];
  const methodId = chosen && list.some((m) => m.id === chosen) ? chosen : pickDefaultMethod(list, p);
  const method = list.find((m) => m.id === methodId) ?? null;
  // `routes` can be missing on a payment cached by an older app version (refetched on the next refresh).
  const offered = { routes: p.routes ?? [], route: p.route ?? null };
  const routes = visibleRoutes(offered);
  const route: RouteKind | null = chosenRoute && routes.some((r) => r.kind === chosenRoute) ? chosenRoute : pickDefaultRoute(offered);
  const needsCard = route === "network_token";
  // Feel the outcome when a payment settles while the card is on screen (not for ones already settled when it mounted).
  const prevStatus = useRef<string | undefined>(undefined);
  useEffect(() => {
    const f = paymentFeedback(prevStatus.current, p.status);
    prevStatus.current = p.status;
    if (f === "success") haptics.success(); else if (f === "warn") haptics.warn();
  }, [p.status]);
  const tone = statusTone(p.status);
  // Spending limits: the server decides (`overLimit`, null = fits); an older server omits it and the phone falls back to
  // its own hint. Over a limit, the hold button raises the limit as part of the signed approval, or is not offered at all.
  const proposedOpen = p.status === "proposed" && open;
  const limit = proposedOpen ? p.overLimit ?? null : null;
  const raiseBy = limit ? limitRaise(p) : null;
  // Over a limit that can't be raised (currency changed, above the maximum): no hold button, Decline is the action.
  const approvable = !limit || canApprove(p);
  const legacyWarning = proposedOpen && p.overLimit === undefined ? capWarning(p, settings, all, now) : null;
  const note = capNote(p);
  const amount = formatMoney(p.amountMinor, p.currency);
  const capTotal = formatMoney(p.cap.amountMinor, p.cap.currency);
  const raisedTo = raiseBy && limit ? formatMoney(raiseBy.perPurchaseMinor > limit.perPurchaseMinor ? raiseBy.perPurchaseMinor : raiseBy.monthlyMinor, raiseBy.currency) : null;
  const prompt = raisedTo ? pt("raisePrompt", { per: raisedTo, amount, merchant: p.merchant.name }) : `Pay ${amount} to ${p.merchant.name}`;

  const deps = useMemo<ApprovalDeps | null>(() => userId ? {
    client: hermes,
    userId,
    prove: async ({ approvalString }) => ({ kind: "device", sig: await paymentKey.sign(approvalString, prompt) }),
    handleNextAction: async (x) => {
      if (config?.processor === "fake") return { fake3ds: await new Promise<BankAnswer>((resolve, reject) => setBank({ resolve, reject })) };
      if (x.nextAction?.hashedValue) {
        // Card network token (SPT) bank check: Stripe RN has no hashedValue handler, so the web app runs
        // stripe.handleNextAction({hashedValue}) and syncs; back here, finishAction re-syncs the payment.
        const { webUrl } = await hermes.config();
        await WebBrowser.openBrowserAsync(webPaymentUrl(webUrl, x.id));
        return;
      }
      if (x.nextAction?.clientSecret) { await stripeHandleNextAction(x.nextAction.clientSecret); return; }
      throw new Error("Nothing to confirm.");
    },
  } : null, [userId, config?.processor, prompt]);

  const fail = (e: unknown) => {
    const text = paymentErrorText(e, p);
    setReauth(text === REAUTH_TEXT);
    setError(text);
    // A failure after the approval went through (e.g. 3-D Secure cancelled) leaves the payment in a new state.
    void hermes.payment(p.id).then(applyPayment).catch(() => undefined);
    return text;
  };

  const approve = async () => {
    setError(null); setReauth(false);
    if (!deps) throw new Error("Sign in again to approve payments.");
    // Once the server accepted the approval a raise is committed, even if 3-D Secure later fails or is cancelled:
    // Settings (and every other card) pick up the new limits right then.
    const onApproved = raiseBy ? () => {
      void hermes.settings().then((s) => setState({ settings: s })).catch(() => undefined);
      haptics.success();
    } : undefined;
    try {
      applyPayment(await approvePayment(deps, p, { route, paymentMethodId: needsCard ? methodId : null, raise: raiseBy }, onApproved));
    } catch (e) {
      fail(e);
      // Resets the hold button; the message is shown under the card (it outlives the button if the state moved on).
      throw new Error("");
    }
  };

  const resume = async () => {
    if (!deps) return;
    setBusy("continue"); setError(null);
    try {
      // WS events never carry the client secret: fetch the payment (GET returns nextAction while requires_action).
      const fresh = await hermes.payment(p.id);
      applyPayment(fresh);
      if (fresh.status !== "requires_action") return;
      applyPayment(await finishAction(deps, fresh));
    } catch (e) { fail(e); } finally { setBusy(null); }
  };

  const decline = async () => {
    setBusy("decline"); setError(null);
    try { applyPayment(await hermes.declinePayment(p.id)); } catch (e) { fail(e); } finally { setBusy(null); }
  };

  /** Approved but the merchant hasn't completed it: the user can still call it off (token revoked, nothing charged). */
  const cancel = async () => {
    setBusy("cancel"); setError(null);
    try { applyPayment(await hermes.cancelPayment(p.id)); } catch (e) { fail(e); } finally { setBusy(null); }
  };

  const statusLine = p.status === "proposed" && !open ? "Expired" : paymentStatusText(p);
  const statusKey = p.status === "proposed" && !open ? "expired" : p.status;
  const verified = p.status === "succeeded" || p.status === "partially_refunded" || p.status === "refunded" ? verificationText(p) : null;
  const paidWith = paidWithLine(p);
  // Card-network-token bank checks finish in the web app (real Stripe); the fake processor keeps its bank dialog.
  const inBrowser = p.route === "network_token" && config?.processor === "stripe";

  const asking = p.status === "proposed" && open;
  // A proposal nobody answered in time reads "Expired" in the neutral tone, not as a caution.
  const mark = statusKey === "expired" ? "dim" : tone.tone;
  const rows = (
    <View style={styles.rows}>
      {p.items.map((it, i) => {
        const l = itemLine(it, p.currency);
        return (
          <View key={i} style={styles.row}>
            <Text style={styles.rowKey} numberOfLines={2}>{l.label}</Text>
            {l.amount ? <Text style={styles.rowVal}>{l.amount}</Text> : null}
          </View>
        );
      })}
      <View style={[styles.row, p.items.length ? styles.rowTotal : null]}>
        <Text style={styles.rowKey}>Total</Text>
        <Text style={[styles.rowVal, { fontWeight: weight.semibold }]} testID="payment-total">{amount}</Text>
      </View>
    </View>
  );

  return (
    <Animated.View entering={cardIn()} layout={motion(LinearTransition.duration(DURATION.base))} style={styles.wrap} testID={testID}>
      <Card raised={awaiting && open} style={asking ? undefined : styles.settled}>
        {asking ? (
          <View style={styles.head}>
            <IconTile icon="card-outline" size={32} />
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text style={type.heading} numberOfLines={2} testID="payment-merchant">{p.merchant.name}</Text>
              <Text style={type.small} numberOfLines={1}>{p.merchant.domain || "Payment"}</Text>
            </View>
            <Text style={styles.amount} testID="payment-amount" maxFontSizeMultiplier={CHROME_MAX_SCALE}>{amount}</Text>
          </View>
        ) : (
          <View style={styles.line}>
            {mark === "ok" ? <CheckMark size={16} color={colors.successText} />
              : mark === "bad" ? <Glyph name="x" size={14} color={colors.dangerText} stroke={2} />
              : mark === "busy" ? null
              : <Ionicons name={tone.icon} size={16} color={mark === "warn" ? colors.warnText : colors.textDim} />}
            <Text style={styles.lineText} numberOfLines={1}>
              <Text testID="payment-merchant">{p.merchant.name}</Text>{" · "}<Text testID="payment-amount" style={styles.tabular}>{amount}</Text>
            </Text>
            <Pill label={statusLine} tone={mark === "ok" || mark === "bad" || mark === "warn" || mark === "busy" || mark === "accent" ? mark : "dim"} testID={`payment-status-${statusKey}`} />
          </View>
        )}

        {p.newMerchant && p.status === "proposed" ? (
          <View style={{ marginTop: asking ? space(3) : 0, marginBottom: asking ? 0 : space(2) }} testID="payment-new-merchant">
            <Pill label="First payment to this merchant" icon="sparkles-outline" />
          </View>
        ) : null}

        <Text style={asking ? styles.purpose : styles.purposeQuiet} testID="payment-purpose">{p.purpose}</Text>
        {rows}
        {note ? <Text style={[type.small, { marginTop: space(2) }]} testID="payment-cap-note">{note}</Text> : null}
        <FlightDetails p={p} />

        {asking ? (
          <>
            <Text style={styles.label} accessibilityRole="header">How to pay</Text>
            {routes.length ? (
              <RoutePicker routes={routes} value={route} method={method} onChange={(k) => { tap(); setChosenRoute(k); setError(null); }} />
            ) : (
              <Text style={styles.warning} testID="payment-no-route">There's no way to pay for this right now. Ask Vixi for another option.</Text>
            )}
            {route ? <Text style={[type.small, { marginTop: space(2) }]} testID="payment-route-explain">{routeExplanation(route, p)}</Text> : null}
            {needsCard ? (
              <>
                <Text style={styles.label} accessibilityRole="header">Card</Text>
                <MethodPicker methods={list} value={methodId} onChange={(id) => { tap(); setChosen(id); }} onAdd={() => router.push("/payments/methods")} loading={methods === null} />
              </>
            ) : null}
            {legacyWarning ? <Text style={styles.warning} testID="payment-cap-warning">{legacyWarning}</Text> : null}
            {limit ? (
              <View style={styles.overLimit} testID="payment-over-limit" accessibilityRole="text">
                <View style={{ marginTop: 2 }}><Glyph name="shield" size={14} color={colors.warnText} /></View>
                <View style={{ flex: 1, gap: space(1), alignItems: "flex-start" }}>
                  <Text style={styles.overLimitText}>{overLimitText(limit, capTotal)}</Text>
                  {/* Its own element (not a nested span), so it gets a real tap target and test id on both platforms. */}
                  <Pressable accessibilityRole="link" testID="payment-change-limits" hitSlop={8}
                    onPress={() => router.push({ pathname: "/settings/approvals", params: { focus: "limits", at: String(Date.now()) } })}>
                    <Text style={styles.overLimitLink}>{pt("changeLimits")}</Text>
                  </Pressable>
                </View>
              </View>
            ) : null}
            <View style={styles.badges}>
              <Pill label="Single use" icon="shield-checkmark" />
              <Pill label={`Expires in ${countdownText(secondsLeft(p, now))}`} tone="warn" testID="payment-countdown" />
            </View>
            <View style={styles.foot}>
              {onOpenChat ? <Button title="Open chat" kind="ghost" size="md" style={styles.footLeft} onPress={onOpenChat} testID="payment-open-chat" /> : null}
              {/* Over a limit that can't be raised, nothing looks approvable: Decline is the action. */}
              <Button title="Decline" kind="secondary" size="md" busy={busy === "decline"} onPress={() => void decline()} testID="payment-decline" />
              {!approvable ? null : route && (!needsCard || methodId) ? (
                <View style={{ flexShrink: 1 }}>
                  <HoldToApprove compact testID="payment-approve" biometric={false} verifiesInside prompt={prompt}
                    label={raiseBy ? pt("holdRaise", { amount }) : `Hold to pay ${amount}`} onApproved={approve} />
                </View>
              ) : route ? (
                <Button title="Add a card to pay" size="md" onPress={() => router.push("/payments/methods")} testID="payment-add-first-card" />
              ) : null}
            </View>
            {approvable && limit && raiseBy && route && (!needsCard || methodId) ? <Text style={[type.small, { marginTop: space(2), textAlign: "right" }]} testID="payment-raise-note">{raiseNoteText(limit, raiseBy)}</Text> : null}
          </>
        ) : (
          <View style={styles.after}>
            {p.receiptUrl || p.approvedVia === "auto" || verified ? (
              <View style={styles.badges}>
                {p.approvedVia === "auto" ? (
                  <View testID="payment-auto" accessibilityLabel="Approved by Auto mode"><Pill label="Approved by Auto mode" icon="flash-outline" /></View>
                ) : null}
                {verified ? (
                  <View testID="payment-verified" accessibilityLabel={verified}>
                    <Pill label={verified} tone={p.verifiedBy === "hermes" ? "dim" : "ok"} icon={p.verifiedBy === "hermes" ? "chatbubble-ellipses-outline" : undefined} />
                  </View>
                ) : null}
                {p.receiptUrl ? (
                  <Pressable onPress={() => void WebBrowser.openBrowserAsync(p.receiptUrl!)} style={styles.receipt} testID="payment-receipt" accessibilityRole="link" hitSlop={12}>
                    <Text style={styles.receiptText}>Receipt</Text>
                  </Pressable>
                ) : null}
              </View>
            ) : null}
            {paidWith ? <Text style={[type.small, { marginTop: space(2) }]} testID={p.route && p.route !== "network_token" ? "payment-route-used" : "payment-method-used"}>{paidWith}</Text> : null}
            {p.reference ? <Text style={[type.small, { marginTop: 2 }]} selectable testID="payment-reference">Order {p.reference}</Text> : null}
            {p.status === "requires_action" && open ? (
              <>
                <Text style={[type.small, { marginTop: space(3) }]} testID="payment-bank-note">
                  {inBrowser ? "Your bank needs to confirm this payment — continue in the browser." : "Your bank needs to confirm this payment before it goes through."}
                </Text>
                <View style={styles.foot}>
                  <Button title={inBrowser ? "Continue in browser" : "Continue"} size="md" busy={busy === "continue"} onPress={() => void resume()} testID="payment-continue" />
                </View>
              </>
            ) : null}
            {USER_CANCELABLE_STATUSES.includes(p.status) ? (
              <>
                <Text style={[type.small, { marginTop: space(3) }]}>Changed your mind? Cancel before {p.merchant.name} completes it; nothing is charged.</Text>
                <View style={styles.foot}>
                  <Button title="Cancel payment" kind="secondary" size="md" busy={busy === "cancel"} onPress={() => void cancel()} testID="payment-cancel" />
                </View>
              </>
            ) : null}
          </View>
        )}

        {error ? <Text style={[styles.error, !asking && { marginTop: 0, marginBottom: space(3) }]} testID="payment-error">{error}</Text> : null}
        {reauth ? (
          <View style={[styles.foot, !asking && { marginTop: 0, marginBottom: space(3) }]}>
            <Button title="Sign out to set up payments" kind="secondary" size="md" testID="payment-reauth-signout"
              onPress={() => void signOut().then(() => router.replace("/sign-in"))} />
          </View>
        ) : null}
      </Card>

      <FakeBankDialog visible={!!bank} amount={amount} merchant={p.merchant.name}
        onAnswer={(a) => { bank?.resolve(a); setBank(null); }}
        onCancel={() => { bank?.reject(new Error("Bank confirmation cancelled.")); setBank(null); }} />
    </Animated.View>
  );
}

/** Duffel route: the flights Duffel confirmed for the offer and who flies (read-only; both are part of the approval). */
function FlightDetails({ p }: { p: Payment }) {
  const d = p.routes ? duffelDetails(p) : null;
  const slices = d?.offer?.slices ?? [];
  const people = d?.passengers ?? [];
  if (!slices.length && !people.length) return null;
  return (
    <View style={styles.flight} testID="payment-flight">
      {slices.map((s, i) => (
        <View key={i} style={styles.flightRow} testID="payment-flight-slice">
          <View style={{ marginTop: 2 }}><Glyph name="plane" size={14} color={colors.textDim} /></View>
          <Text style={[type.small, { flex: 1, color: colors.text }]}>{duffelSliceText(s)}</Text>
        </View>
      ))}
      {people.length ? (
        <Text style={[type.small, { marginTop: slices.length ? space(1) : 0 }]} testID="payment-passengers">
          <Text style={{ fontWeight: weight.semibold }}>{people.length === 1 ? "Passenger" : "Passengers"}: </Text>
          {people.map((x) => `${x.givenName} ${x.familyName}`).join(", ")}
        </Text>
      ) : null}
    </View>
  );
}

const ROUTE_ICON: Record<RouteKind, keyof typeof Ionicons.glyphMap> = {
  network_token: "card-outline", merchant_api: "airplane-outline", merchant_account: "storefront-outline",
};

/** "How to pay": one radio row per available route, in the user's preference order (the first is preselected). */
function RoutePicker({ routes, value, method, onChange }: {
  routes: PaymentRoute[]; value: RouteKind | null; method: PaymentMethod | null; onChange: (k: RouteKind) => void;
}) {
  return (
    <View accessibilityRole="radiogroup" accessibilityLabel="How to pay" style={{ gap: space(1) }} testID="payment-routes">
      {routes.map((r, i) => {
        const on = r.kind === value;
        const text = routeOptionText(r, r.kind === "network_token" && method ? method : null);
        return (
          <Pressable key={r.kind} onPress={() => onChange(r.kind)} style={({ pressed }) => [styles.route, pressed && { backgroundColor: colors.pressed }]} testID={`payment-route-${r.kind}`}
            accessibilityRole="radio" accessibilityState={{ checked: on, selected: on }} accessibilityLabel={text}
            accessibilityHint={i === 0 ? "Your preferred way to pay" : undefined}>
            <Ionicons name={on ? "radio-button-on" : "radio-button-off"} size={18} color={on ? colors.accent : colors.placeholder} />
            <Ionicons name={ROUTE_ICON[r.kind]} size={16} color={on ? colors.text : colors.textDim} />
            <Text style={[styles.routeText, !on && { color: colors.textDim }]} numberOfLines={2}>{text}</Text>
            {i === 0 ? <Text style={styles.defaultTag}>Preferred</Text> : null}
          </Pressable>
        );
      })}
    </View>
  );
}

function MethodPicker({ methods, value, onChange, onAdd, loading }: {
  methods: PaymentMethod[]; value: string | null; onChange: (id: string) => void; onAdd: () => void; loading: boolean;
}) {
  if (loading) return <ActivityIndicator color={colors.textDim} style={{ alignSelf: "flex-start" }} />;
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: space(2) }} testID="payment-methods">
      {methods.map((m) => {
        const on = m.id === value;
        const fg = on ? colors.fillFg : colors.textDim;
        return (
          <Pressable key={m.id} onPress={() => onChange(m.id)} style={[styles.chip, on && styles.chipOn]} testID={`payment-method-${m.last4}`} hitSlop={{ top: 6, bottom: 6 }}
            accessibilityRole="radio" accessibilityState={{ selected: on }} accessibilityLabel={methodLabel(m)}>
            <Text style={[styles.chipText, { color: fg }]} maxFontSizeMultiplier={CHROME_MAX_SCALE}>{methodLabel(m)}</Text>
            {m.isDefault ? <Text style={[styles.defaultTag, { color: fg, opacity: 0.7 }]}>Default</Text> : null}
          </Pressable>
        );
      })}
      <Pressable onPress={onAdd} style={styles.chip} testID="payment-add-card" accessibilityRole="button" accessibilityLabel="Add card" hitSlop={{ top: 6, bottom: 6 }}>
        <Ionicons name="add" size={14} color={colors.textDim} />
        <Text style={[styles.chipText, { color: colors.textDim }]} maxFontSizeMultiplier={CHROME_MAX_SCALE}>Add card</Text>
      </Pressable>
    </ScrollView>
  );
}

/** Fake-processor stand-in for the bank's 3-D Secure page (test mode only; docs/PAYMENTS.md "Fake processor"). */
function FakeBankDialog({ visible, amount, merchant, onAnswer, onCancel }: {
  visible: boolean; amount: string; merchant: string; onAnswer: (a: BankAnswer) => void; onCancel: () => void;
}) {
  return (
    <Sheet open={visible} onClose={onCancel} title="Your bank" testID="fake3ds-dialog"
      footer={(
        <View style={{ gap: space(2) }}>
          <Button title="Complete authentication" onPress={() => onAnswer("complete")} testID="fake3ds-complete" />
          <Button title="Fail authentication" kind="secondary" onPress={() => onAnswer("fail")} testID="fake3ds-fail" />
          <Button title="Cancel" kind="ghost" onPress={onCancel} testID="fake3ds-cancel" />
        </View>
      )}>
      <Text style={type.small}>Test mode · simulated 3-D Secure check</Text>
      <Text style={[type.body, { marginTop: space(3) }]}>Confirm the payment of {amount} to {merchant}.</Text>
    </Sheet>
  );
}

const styles = themed(() => StyleSheet.create({
  wrap: { marginBottom: space(3) },
  settled: { paddingVertical: 0 },
  head: { flexDirection: "row", alignItems: "center", gap: space(3) },
  amount: { fontSize: size.input, lineHeight: 22, fontWeight: weight.semibold, color: colors.text, fontVariant: ["tabular-nums"], fontFamily: font.text },
  line: { flexDirection: "row", alignItems: "center", gap: space(2), minHeight: 44 },
  lineText: { flex: 1, minWidth: 0, fontSize: size.ui, lineHeight: 20, fontWeight: weight.medium, color: colors.textDim, fontFamily: font.text },
  tabular: { fontVariant: ["tabular-nums"] },
  purpose: { marginTop: space(3), fontSize: size.ui, lineHeight: 20, color: colors.text, fontFamily: font.text },
  purposeQuiet: { fontSize: size.label, lineHeight: 18, color: colors.textDim, fontFamily: font.text },
  rows: { marginTop: space(2) },
  row: { flexDirection: "row", alignItems: "center", gap: space(3), minHeight: 28 },
  rowTotal: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border, marginTop: space(1), paddingTop: space(1) },
  rowKey: { flex: 1, fontSize: size.label, lineHeight: 18, color: colors.textDim, fontFamily: font.text },
  rowVal: { fontSize: size.ui, lineHeight: 20, color: colors.text, fontVariant: ["tabular-nums"], fontFamily: font.text },
  label: { marginTop: space(4), marginBottom: space(2), fontSize: size.label, lineHeight: 18, fontWeight: weight.semibold, color: colors.textDim, fontFamily: font.text },
  badges: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: space(2), marginTop: space(3) },
  foot: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "flex-end", gap: space(2), marginTop: space(4) },
  footLeft: { marginRight: "auto", marginLeft: -14 },
  after: { paddingBottom: space(3) },
  receipt: { minHeight: 22, justifyContent: "center" },
  receiptText: { color: colors.accentStrong, fontWeight: weight.medium, fontSize: size.label, fontFamily: font.text, textDecorationLine: "underline" },
  chip: { flexDirection: "row", alignItems: "center", gap: 6, height: height.chip, paddingHorizontal: 12, borderRadius: radius.full, borderWidth: 1, borderColor: colors.border },
  chipOn: { backgroundColor: colors.fill, borderColor: colors.fill },
  chipText: { fontSize: size.label, fontWeight: weight.medium, fontFamily: font.text },
  defaultTag: { color: colors.textDim, fontSize: size.caption, fontWeight: weight.medium, fontFamily: font.text },
  warning: { color: colors.warnText, fontSize: size.label, lineHeight: 18, marginTop: space(3), fontFamily: font.text },
  overLimit: { flexDirection: "row", alignItems: "flex-start", gap: space(2), marginTop: space(3), paddingHorizontal: space(3), paddingVertical: space(2), borderRadius: radius.md, backgroundColor: colors.warnSoft },
  overLimitText: { color: colors.warnText, fontSize: size.label, lineHeight: 18, fontFamily: font.text },
  overLimitLink: { color: colors.warnText, fontSize: size.label, lineHeight: 18, fontFamily: font.text, fontWeight: weight.semibold, textDecorationLine: "underline" },
  route: { flexDirection: "row", alignItems: "center", gap: space(3), minHeight: height.lg, paddingHorizontal: space(3), paddingVertical: space(2), borderRadius: radius.md, backgroundColor: colors.hover },
  routeText: { flex: 1, color: colors.text, fontSize: size.ui, lineHeight: 20, fontWeight: weight.medium, fontFamily: font.text },
  flight: { marginTop: space(3), padding: space(3), borderRadius: radius.md, backgroundColor: colors.hover, gap: space(1) },
  flightRow: { flexDirection: "row", alignItems: "flex-start", gap: space(2) },
  error: { color: colors.dangerText, fontSize: size.label, lineHeight: 18, marginTop: space(3), fontFamily: font.text },
}));
