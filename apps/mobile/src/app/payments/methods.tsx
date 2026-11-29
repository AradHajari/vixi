// Settings → Payment methods: saved cards (default, remove), add a card, and this phone's payment approval key.
// Stripe mode: cards are entered only in Stripe's PaymentSheet (setup mode). Fake mode (tests/dev): three test-card
// buttons. There is no card-number field anywhere in this app.
import type { PaymentMethod } from "@hermes/client";
import { methodLabel, paymentsTestMode } from "@hermes/protocol";
import { useRouter } from "expo-router";
import { useCallback, useEffect, useState } from "react";
import { Alert, Platform, RefreshControl, ScrollView, StyleSheet, Text, View } from "react-native";
import Animated, { LinearTransition } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { ScreenHeader } from "@/components/ScreenHeader";
import { Button, Card, Empty, IconButton, IconTile, PageTitle, Pill, SectionTitle, Sheet, SheetOption, SkeletonRows, Stagger, useScrolled } from "@/components/ui";
import { IS_E2E } from "@/lib/config";
import { hermes } from "@/lib/hermes";
import { motion } from "@/lib/motion";
import { paymentKey } from "@/lib/paymentKey";
import { paymentErrorText, REAUTH_TEXT } from "@/lib/payments";
import { refreshPaymentMethods, refreshPaymentsConfig, setState, signOut, useStore } from "@/lib/store";
import { addCardWithPaymentSheet } from "@/lib/stripe";
import { colors, font, height, size, space, type, themed, weight } from "@/theme";

type FakeCard = "visa" | "visa_3ds" | "declined";
const FAKE_CARDS: Array<{ id: FakeCard; title: string; note: string }> = [
  { id: "visa", title: "Visa ••4242", note: "Always succeeds" },
  { id: "visa_3ds", title: "3-D Secure card ••3184", note: "Your bank asks to confirm each payment" },
  { id: "declined", title: "Declining card ••0002", note: "Payments with it are declined" },
];

function confirm(title: string, body: string, action: string, go: () => void) {
  if (Platform.OS === "web") { go(); return; }
  Alert.alert(title, body, [{ text: "Cancel", style: "cancel" }, { text: action, style: "destructive", onPress: go }]);
}

export default function PaymentMethodsScreen() {
  const insets = useSafeAreaInsets();
  const { scrolled, scrollProps } = useScrolled();
  const router = useRouter();
  const methods = useStore((s) => s.paymentMethods);
  const config = useStore((s) => s.paymentsConfig);
  const currency = useStore((s) => s.settings?.currency ?? "CAD");
  const [refreshing, setRefreshing] = useState(false);
  const [adding, setAdding] = useState(false);
  const [fakeOpen, setFakeOpen] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [keyReady, setKeyReady] = useState<boolean | null>(null);
  const [keyBusy, setKeyBusy] = useState(false);
  const [keyErr, setKeyErr] = useState<string | null>(null);

  const reload = useCallback(async () => {
    await Promise.all([refreshPaymentMethods(), refreshPaymentsConfig(), paymentKey.isReady().then(setKeyReady)]);
  }, []);
  useEffect(() => { void reload(); }, [reload]);

  const added = (m: PaymentMethod) => {
    setMsg({ ok: true, text: `${methodLabel(m)} added${m.isDefault ? " as your default" : ""}.` });
    void refreshPaymentMethods();
    // Register the payment key now, while the sign-in is likely recent (the server allows it for 10 minutes).
    if (keyReady === false) void setupKey();
  };

  const addCard = async () => {
    setMsg(null);
    if (config?.processor === "fake" && (__DEV__ || IS_E2E)) { setFakeOpen(true); return; }
    if (config?.processor !== "stripe") { setMsg({ ok: false, text: "Payments aren't available on this server yet." }); return; }
    setAdding(true);
    try {
      const setup = await hermes.setupPaymentMethod("mobile");
      const r = await addCardWithPaymentSheet(setup, currency);
      if (r === "added") added(await hermes.syncPaymentMethod(setup.setupIntentId));
    } catch (e) {
      setMsg({ ok: false, text: paymentErrorText(e) });
    } finally { setAdding(false); }
  };

  const addFake = async (card: FakeCard) => {
    setFakeOpen(false);
    setAdding(true);
    try {
      const setup = await hermes.setupPaymentMethod("mobile");
      added(await hermes.syncPaymentMethod(setup.setupIntentId, card));
    } catch (e) {
      setMsg({ ok: false, text: paymentErrorText(e) });
    } finally { setAdding(false); }
  };

  const makeDefault = async (m: PaymentMethod) => {
    setBusyId(m.id); setMsg(null);
    try { setState({ paymentMethods: await hermes.setDefaultPaymentMethod(m.id) }); }
    catch (e) { setMsg({ ok: false, text: paymentErrorText(e) }); }
    finally { setBusyId(null); }
  };

  const remove = (m: PaymentMethod) => confirm(`Remove ${methodLabel(m)}?`, "Vixi won't be able to pay with this card any more.", "Remove", async () => {
    setBusyId(m.id); setMsg(null);
    try {
      await hermes.removePaymentMethod(m.id);
      setState((s) => ({ paymentMethods: (s.paymentMethods ?? []).filter((x) => x.id !== m.id) }));
      void refreshPaymentMethods();
    } catch (e) { setMsg({ ok: false, text: paymentErrorText(e) }); }
    finally { setBusyId(null); }
  });

  const setupKey = async () => {
    setKeyBusy(true); setKeyErr(null);
    try { await paymentKey.ensure("Turn on payment approval on this phone"); setKeyReady(true); }
    catch (e) { setKeyErr(paymentErrorText(e)); }
    finally { setKeyBusy(false); }
  };

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <ScreenHeader largeTitle title={"Payment methods"} scrolled={scrolled} right={paymentsTestMode(config) ? <Pill label="Test mode" tone="warn" testID="test-mode" /> : undefined} />
      <ScrollView {...scrollProps} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" contentContainerStyle={{ paddingHorizontal: space(4), paddingBottom: insets.bottom + space(12) }}
        refreshControl={<RefreshControl tintColor={colors.textDim} refreshing={refreshing} onRefresh={async () => { setRefreshing(true); await reload(); setRefreshing(false); }} />}>
        <PageTitle title="Payment methods" lead="Cards Vixi can pay with, only after you approve each payment." />

        <SectionTitle>Approvals on this phone</SectionTitle>
        <Card testID="payment-key-card">
          <View style={styles.head}>
            <IconTile icon="finger-print" />
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text style={styles.title} testID={keyReady ? "payment-key-on" : "payment-key-off"}>{keyReady ? "Fingerprint / Face ID approval is on" : "Payment approval is off"}</Text>
              <Text style={[type.small, { marginTop: 1 }]}>{keyReady ? "Every payment needs a hold plus your fingerprint or face. Voice can never approve." : "Turn it on to approve payments from this phone."}</Text>
            </View>
          </View>
          {keyErr ? <Text style={styles.err} accessibilityLiveRegion="polite" testID="payment-key-error">{keyErr}</Text> : null}
          {keyReady === false || keyErr === REAUTH_TEXT ? (
            <View style={styles.foot}>
              {keyErr === REAUTH_TEXT ? <Button title="Sign out" kind="ghost" size="md" testID="payment-key-signout" onPress={() => void signOut().then(() => router.replace("/sign-in"))} /> : null}
              {keyReady === false ? <Button title="Turn on" kind="secondary" size="md" icon="finger-print" busy={keyBusy} onPress={() => void setupKey()} testID="payment-key-setup" /> : null}
            </View>
          ) : null}
        </Card>

        <SectionTitle>Cards</SectionTitle>
        {methods === null ? <SkeletonRows n={2} /> : methods.length === 0 ? (
          <Empty icon="card-outline" title="No cards yet" body="Add a card so Vixi can pay for things you approve. Card details go straight to our payment processor (Stripe); Vixi never sees them." />
        ) : (
          <Card style={{ paddingVertical: 0 }}>
            {methods.map((m, i) => (
              <Animated.View key={m.id} layout={motion(LinearTransition)}>
                <Stagger i={i}>
                  <View style={[styles.row, i > 0 && styles.sep]} testID={`method-${m.last4}`}>
                    <IconTile icon={m.wallet === "google_pay" ? "logo-google" : m.wallet === "apple_pay" ? "logo-apple" : "card-outline"} />
                    <View style={{ flex: 1, minWidth: 0 }}>
                      <Text style={styles.title} numberOfLines={1}>{methodLabel(m)}</Text>
                      {m.expMonth && m.expYear ? <Text style={[type.small, { marginTop: 1 }]}>Expires {String(m.expMonth).padStart(2, "0")}/{String(m.expYear).slice(-2)}</Text> : null}
                    </View>
                    {m.isDefault ? <Pill label="Default" testID={`method-default-badge-${m.last4}`} />
                      : <Button title="Make default" kind="secondary" size="sm" busy={busyId === m.id} onPress={() => void makeDefault(m)} testID={`method-make-default-${m.last4}`} />}
                    <IconButton icon="trash-outline" label="Remove" hint={`Remove ${methodLabel(m)}`} size={32} color={colors.dangerText} disabled={busyId === m.id} onPress={() => remove(m)} testID={`method-remove-${m.last4}`} />
                  </View>
                </Stagger>
              </Animated.View>
            ))}
          </Card>
        )}
        {msg ? <Text style={[styles.err, { paddingHorizontal: 4 }, msg.ok && { color: colors.textDim }]} accessibilityLiveRegion="polite" testID="method-msg">{msg.text}</Text> : null}
        <Button title="Add card" icon="add" busy={adding} onPress={() => void addCard()} testID="method-add" style={{ marginTop: space(6) }} />
        <Text style={[type.small, { marginTop: space(4), paddingHorizontal: 4 }]}>
          Cards here are only used when Vixi buys things for you, such as shopping and bookings, and only after you approve each payment.{" "}
          {paymentsTestMode(config) ? "Test mode: no real cards or money." : "Cards are saved by Stripe (PCI DSS Level 1)."}
        </Text>
      </ScrollView>

      <Sheet open={fakeOpen} onClose={() => setFakeOpen(false)} title="Add a test card" testID="fake-card-sheet"
        footer={<Button title="Cancel" kind="ghost" onPress={() => setFakeOpen(false)} testID="fake-card-cancel" />}>
        <Text style={[type.body, { color: colors.textDim, marginBottom: space(3) }]}>Test mode: pick a simulated card. No card details are entered or stored.</Text>
        <View style={{ marginHorizontal: -space(2) }}>
          {FAKE_CARDS.map((c) => (
            <SheetOption key={c.id} icon="card-outline" label={c.title} description={c.note} onPress={() => void addFake(c.id)} testID={`fake-card-${c.id}`} />
          ))}
        </View>
      </Sheet>
    </View>
  );
}

const styles = themed(() => StyleSheet.create({
  head: { flexDirection: "row", alignItems: "center", gap: space(3) },
  foot: { flexDirection: "row", justifyContent: "flex-end", gap: space(2), marginTop: space(4) },
  row: { flexDirection: "row", alignItems: "center", gap: space(3), paddingVertical: 10, minHeight: height.row },
  sep: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
  title: { fontSize: size.read, lineHeight: 20, fontWeight: weight.medium, letterSpacing: -0.1, color: colors.text, fontFamily: font.text },
  err: { ...type.small, color: colors.dangerText, marginTop: space(3) },
}));
