// Settings → Payment history: payments still waiting for the user on top (countdown, Review, Decline), then every other
// payment (filter: All · Paid · Didn't go through) with status, amount, how it was paid, verification, order reference,
// date, receipt, and refunds (only payments Vixi itself charged are refundable here; routed ones go through the merchant).
import { Ionicons } from "@expo/vector-icons";
import { historyFilter, secondsLeft, splitHistory, type HistoryFilter, type Payment } from "@hermes/client";
import { formatMoney, methodLabel, paymentStatusText, USER_CANCELABLE_STATUSES, verificationText } from "@hermes/protocol";
import * as WebBrowser from "expo-web-browser";
import { useRouter } from "expo-router";
import { useEffect, useMemo, useState } from "react";
import { Alert, FlatList, Platform, RefreshControl, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { ScreenHeader } from "@/components/ScreenHeader";
import { PaymentCard } from "@/components/PaymentCard";
import { Button, Card, Empty, PageTitle, Pill, Press, SectionTitle, Segmented, Stagger, useScrolled } from "@/components/ui";
import { hermes } from "@/lib/hermes";
import { pt } from "@/lib/payment-strings";
import { canRefund, countdownText, dateLabel, paidWithLine, paymentErrorText, REFUND_BY_MERCHANT_TEXT, refundsViaMerchant, statusTone } from "@/lib/payments";
import { applyPayment, refreshPayments, useStore } from "@/lib/store";
import { colors, font, size, space, type, themed, weight } from "@/theme";

/** Ticks once a second while `on` (countdowns, and waiting rows moving to history when they expire). */
function useNow(on: boolean) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!on) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [on]);
  return now;
}

export default function PaymentHistoryScreen() {
  const insets = useSafeAreaInsets();
  const { scrolled, scrollProps } = useScrolled();
  const all = useStore((s) => s.payments);
  const anyOpen = all.some((p) => p.status === "proposed" || p.status === "requires_action");
  const now = useNow(anyOpen);
  const { waiting, past } = useMemo(() => splitHistory(all, now), [all, now]);
  const [filter, setFilter] = useState<HistoryFilter>("all");
  const list = useMemo(() => past.filter((p) => historyFilter(p, filter, now)), [past, filter, now]);
  const [refreshing, setRefreshing] = useState(false);
  useEffect(() => { void refreshPayments(); }, []);

  const header = (
    <View>
      <PageTitle title="Payment history" lead="Everything Vixi paid for, with receipts and refunds." />
      {waiting.length ? (
        <View testID="history-waiting">
          <SectionTitle>{pt("waiting.title")}</SectionTitle>
          <Text style={[type.small, { marginBottom: space(3), paddingHorizontal: 4 }]}>{pt("waiting.description")}</Text>
          <View style={{ gap: space(3) }}>
            {waiting.map((p, i) => <WaitingItem key={p.id} p={p} now={now} index={i} />)}
          </View>
        </View>
      ) : null}
      {past.length ? (
        <View style={{ marginTop: space(6), marginBottom: space(2) }}>
          <Segmented<HistoryFilter> testID="history-filter" label={pt("filter.label")} value={filter} onChange={setFilter}
            options={[{ value: "all", label: pt("filter.all") }, { value: "paid", label: pt("filter.paid") }, { value: "unpaid", label: pt("filter.unpaid") }]} />
        </View>
      ) : null}
    </View>
  );

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <ScreenHeader largeTitle title={"Payment history"} scrolled={scrolled} />
      <FlatList {...scrollProps} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag"
        data={list}
        keyExtractor={(p) => p.id}
        renderItem={({ item, index }) => <HistoryItem p={item} index={index} />}
        ListHeaderComponent={header}
        contentContainerStyle={{ paddingHorizontal: space(4), paddingBottom: insets.bottom + space(12) }}
        ItemSeparatorComponent={() => <View style={styles.sep} />}
        ListEmptyComponent={past.length
          ? <Empty icon="filter-outline" title={pt("emptyFiltered")} />
          : waiting.length ? undefined : <Empty icon="receipt-outline" title="No payments yet" body="When Vixi pays for something you approve, it shows up here with its receipt." />}
        refreshControl={<RefreshControl tintColor={colors.textDim} refreshing={refreshing} onRefresh={async () => { setRefreshing(true); await refreshPayments(); setRefreshing(false); }} />}
        testID="history-list"
      />
    </View>
  );
}

/** A payment still waiting for the user: Review opens its chat (or the card right here), Decline answers it. */
function WaitingItem({ p, now, index }: { p: Payment; now: number; index: number }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const decline = async () => {
    setBusy(true); setErr(null);
    try { applyPayment(await hermes.declinePayment(p.id)); } catch (e) { setErr(paymentErrorText(e, p)); } finally { setBusy(false); }
  };
  if (open) return <PaymentCard p={p} testID={`waiting-card-${index}`} />;
  return (
    <Card testID={`waiting-item-${index}`}>
      <View style={styles.top}>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={type.heading} numberOfLines={1}>{p.merchant.name}</Text>
          <Text style={type.small} numberOfLines={2}>{p.purpose}</Text>
        </View>
        <Text style={[type.heading, styles.num]}>{formatMoney(p.amountMinor, p.currency)}</Text>
      </View>
      <View style={[styles.head, { marginTop: space(3), gap: 6 }]}>
        <Ionicons name="time-outline" size={14} color={colors.warnText} />
        <Text style={[type.small, { color: colors.warnText, flex: 1, fontVariant: ["tabular-nums"] }]} testID={`waiting-countdown-${index}`}>
          {pt("waiting.expiresIn", { time: countdownText(secondsLeft(p, now)) })}
        </Text>
      </View>
      {err ? <Text style={styles.err} accessibilityLiveRegion="polite">{err}</Text> : null}
      <View style={[styles.head, { marginTop: space(4), gap: space(2), justifyContent: "flex-end" }]}>
        <Button title={pt("waiting.decline")} kind="ghost" size="md" busy={busy} onPress={() => void decline()} testID={`waiting-decline-${index}`} />
        <Button title={pt("waiting.review")} size="md" testID={`waiting-review-${index}`}
          onPress={() => (p.sessionId ? router.push(`/session/${encodeURIComponent(p.sessionId)}`) : setOpen(true))} />
      </View>
    </Card>
  );
}

function HistoryItem({ p, index }: { p: Payment; index: number }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const tone = statusTone(p.status);
  const refundable = p.amountCapturedMinor - p.amountRefundedMinor;

  const cancel = async () => {
    setBusy(true); setErr(null);
    try { applyPayment(await hermes.cancelPayment(p.id)); }
    catch (e) { setErr(paymentErrorText(e)); }
    finally { setBusy(false); }
  };

  const refund = () => {
    const go = async () => {
      setBusy(true); setErr(null);
      try { applyPayment(await hermes.refundPayment(p.id, { reason: "Requested in the Vixi AI app" })); }
      catch (e) { setErr(paymentErrorText(e)); }
      finally { setBusy(false); }
    };
    const body = `${formatMoney(refundable, p.currency)} goes back to ${methodLabel(p.method)}. Refunds usually show up in 5–10 days.`;
    if (Platform.OS === "web") { void go(); return; }
    Alert.alert(`Refund ${p.merchant.name}?`, body, [{ text: "Cancel", style: "cancel" }, { text: "Refund", style: "destructive", onPress: () => void go() }]);
  };

  return (
    <Stagger i={index}>
      <View style={styles.item} testID={`history-item-${index}`}>
        <View style={styles.top}>
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text style={styles.title} numberOfLines={1}>{p.merchant.name}</Text>
            <Text style={[type.small, { marginTop: 1 }]} numberOfLines={2}>{p.purpose}</Text>
          </View>
          <Text style={[styles.title, styles.num, p.status === "refunded" && styles.struck]} testID={`history-amount-${index}`}>{formatMoney(p.amountMinor, p.currency)}</Text>
        </View>
        <View style={{ marginTop: space(2), maxWidth: "100%" }}>
          <Pill label={paymentStatusText(p)} tone={tone.tone} testID={`history-status-${index}`} />
        </View>
        {verificationText(p) ? (
          <Text style={[type.small, { marginTop: space(2) }]} testID={`history-verified-${index}`}>{verificationText(p)}</Text>
        ) : null}
        <Text style={[type.caption, { marginTop: space(1) }]} testID={`history-meta-${index}`}>
          {[paidWithLine(p), p.reference ? `Order ${p.reference}` : null, dateLabel(p.createdAt)].filter(Boolean).join(" · ")}
        </Text>
        {refundsViaMerchant(p) ? (
          <View style={[styles.head, { marginTop: space(2), gap: 6, alignItems: "flex-start" }]} testID={`history-refund-note-${index}`}>
            <Ionicons name="information-circle-outline" size={14} color={colors.textDim} style={{ marginTop: 2 }} />
            <Text style={[type.small, { flex: 1 }]}>{REFUND_BY_MERCHANT_TEXT}</Text>
          </View>
        ) : null}
        {p.receiptUrl || canRefund(p) ? (
          <View style={[styles.head, { marginTop: space(3), gap: space(2) }]}>
            {p.receiptUrl ? (
              <Press onPress={() => void WebBrowser.openBrowserAsync(p.receiptUrl!)} style={styles.link} testID={`history-receipt-${index}`} role="link" hitSlop={12} accessibilityLabel="Receipt">
                <Ionicons name="receipt-outline" size={14} color={colors.accentStrong} />
                <Text style={styles.linkText}>Receipt</Text>
              </Press>
            ) : null}
            <View style={{ flex: 1 }} />
            {canRefund(p) ? <Button title="Refund" kind="secondary" size="sm" busy={busy} onPress={refund} testID={`history-refund-${index}`} /> : null}
          </View>
        ) : null}
        {USER_CANCELABLE_STATUSES.includes(p.status) ? (
          <View style={[styles.head, { marginTop: space(3), gap: space(3) }]}>
            <Text style={[type.small, { flex: 1 }]}>Not completed by the merchant yet. Cancel and nothing is charged.</Text>
            <Button title="Cancel" kind="secondary" size="sm" busy={busy} onPress={() => void cancel()} testID={`history-cancel-${index}`} />
          </View>
        ) : null}
        {err ? <Text style={styles.err} accessibilityLiveRegion="polite">{err}</Text> : null}
      </View>
    </Stagger>
  );
}

const styles = themed(() => StyleSheet.create({
  head: { flexDirection: "row", alignItems: "center", gap: space(3) },
  top: { flexDirection: "row", alignItems: "flex-start", gap: space(3) },
  item: { paddingVertical: space(4) },
  sep: { height: StyleSheet.hairlineWidth, backgroundColor: colors.border },
  title: { fontSize: size.read, lineHeight: 20, fontWeight: weight.medium, letterSpacing: -0.1, color: colors.text, fontFamily: font.text },
  num: { fontVariant: ["tabular-nums"], textAlign: "right" },
  link: { flexDirection: "row", alignItems: "center", gap: 6 },
  linkText: { fontSize: size.label, fontWeight: weight.medium, color: colors.accentStrong, fontFamily: font.text },
  struck: { textDecorationLine: "line-through", color: colors.textDim },
  err: { ...type.small, color: colors.dangerText, marginTop: space(2) },
}));
