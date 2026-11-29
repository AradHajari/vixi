// Plan & billing on iOS / Android: plans are bought with In-App Purchase (App Store, StoreKit 2) or Google Play Billing,
// verified by our server (lib/iap.ts). Prices are the store's localized strings, never ours. One plan per user applies
// everywhere: a plan from another source (web / the other store) is shown with where to manage it, and can't be bought over.
// iOS: no link, price or wording that points to buying on the web (guideline 3.1.1 / 3.1.3(b)).
import type { BillingInterval, PaidPlanId } from "@hermes/protocol";
import { planDef, PUBLIC_PLANS, trialDaysLeft } from "@hermes/protocol";
import { trialLabel } from "@/lib/format";
import { useLocalSearchParams, useRouter } from "expo-router";
import * as WebBrowser from "expo-web-browser";
import { useEffect, useMemo, useRef, useState } from "react";
import { Linking, Platform, RefreshControl, ScrollView, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { ScreenHeader } from "@/components/ScreenHeader";
import { AllowanceRow, usePlanUsage } from "@/components/settings/Allowance";
import { openLegal } from "@/components/Legal";
import { Glyph } from "@/components/Glyph";
import { TITLE_MAX_SCALE, Button, Card, IconTile, PageTitle, Pill, Row, SectionTitle, Segmented, Skeleton, useScrolled } from "@/components/ui";
import { hermes } from "@/lib/hermes";
import {
  billingSources, blockingSource, conflictText, GOOGLE_MANAGE_URL, SOURCE_LABEL, manageInfo, productIdFor, purchaseFlow, renewalHead, renewalTerms, storeSource,
  usePurchaseState, useStoreProducts, type StorePlatform,
} from "@/lib/iap";
import { PRIVACY_URL, TERMS_URL } from "@/lib/policy";
import { refreshBilling, useStore } from "@/lib/store";
import { colors, space, type } from "@/theme";
import { tr, trf } from "@/i18n";

const day = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" }) : "");
const PAID: PaidPlanId[] = ["plus", "pro"];

export function StoreBillingScreen() {
  const insets = useSafeAreaInsets();
  const { scrolled, scrollProps } = useScrolled();
  const platform: StorePlatform = Platform.OS === "ios" ? "ios" : "android";
  const b = useStore((s) => s.billing);
  const flow = usePurchaseState();
  const { usage, reload: reloadUsage } = usePlanUsage();
  const [interval, setPeriod] = useState<BillingInterval>("month");
  const [refreshing, setRefreshing] = useState(false);
  const [portalBusy, setPortalBusy] = useState(false);
  const { products, error: storeError, reload } = useStoreProducts(true);
  useEffect(() => { void refreshBilling(); return () => purchaseFlow.reset(); }, []);
  useEffect(() => { if (b?.interval) setPeriod(b.interval); }, [b?.interval]);

  const sources = billingSources(b);
  const blocked = blockingSource(b, platform);
  const own = sources.find((x) => x.provider === storeSource(platform)) ?? null;
  const ownStore = !!own;
  const currentProduct = own?.interval ? productIdFor(own.plan, own.interval) : null;
  const byId = useMemo(() => new Map((products ?? []).map((p) => [p.id, p])), [products]);
  const busy = flow.kind === "purchasing" || flow.kind === "verifying";
  // The store answered but has no price for any plan (or could not be reached): one calm note instead of a dead price on every card.
  const storeDown = products !== null && (!!storeError || PAID.every((id) => !byId.get(productIdFor(id, interval))));

  // Deep link from an Upgrade note (billing?start=pro): open the store's Pro purchase sheet once, as if the plan button was tapped.
  const { start } = useLocalSearchParams<{ start?: string }>();
  const router = useRouter();
  const startRan = useRef(false);
  const proProduct = byId.get(productIdFor("pro", interval));
  useEffect(() => {
    if (startRan.current || !b || start !== "pro") return;
    if (b.plan === "pro" || blocked || (platform === "android" && ownStore)) { startRan.current = true; router.setParams({ start: undefined }); return; }
    if (!proProduct || busy) return;   // wait for the store's products
    startRan.current = true;
    router.setParams({ start: undefined });
    void purchaseFlow.buy(proProduct);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [b, start, proProduct, busy]);

  const msg = flow.kind === "done" ? { ok: true, text: trf("You're on Vixi AI {plan}.", { plan: planDef((flow.billing?.plan ?? b?.plan ?? "free")).name }) }
    : flow.kind === "restored" ? { ok: flow.count > 0, text: flow.count > 0 ? "Your purchases are restored." : "No subscriptions to restore on this store account." }
      : flow.kind === "pending" ? { ok: true, text: "Your purchase is waiting for approval. Your plan starts as soon as it's approved." }
        : flow.kind === "conflict" || flow.kind === "error" ? { ok: false, text: flow.text }
          : null;

  const status = !b ? null : b.complimentary ? { label: "Provided by Vixi AI", tone: "accent" as const }
    : b.status === "trialing" ? { label: trialLabel(trialDaysLeft(b)), tone: "accent" as const }
      : b.status === "past_due" ? { label: "Payment issue", tone: "bad" as const }
        : b.cancelAtPeriodEnd ? { label: "Ends soon", tone: "warn" as const }
          : b.status === "active" ? { label: "Active", tone: "ok" as const }
            : b.status === "canceled" ? { label: "Ended", tone: "dim" as const } : { label: "Free", tone: "dim" as const };
  const detail = !b ? "" : b.complimentary ? "Your account has Vixi AI Pro, provided by the Vixi AI team."
    : b.status === "canceled" ? "Your paid plan has ended. You're on Free; everything is kept."
      : b.status === "free" ? "You're on Free. Pick a plan below any time."
        : b.status === "past_due" ? "Your last renewal didn't go through. Update your payment details where you subscribed to keep your plan."
          : b.cancelAtPeriodEnd && b.currentPeriodEnd ? trf("Ends on {date}, then you move to Free.", { date: day(b.currentPeriodEnd) })
            : b.currentPeriodEnd ? trf("Renews on {date}.", { date: day(b.currentPeriodEnd) }) : "";

  const openPortal = async () => {
    setPortalBusy(true);
    try { const { url } = await hermes.billingPortal(); await WebBrowser.openBrowserAsync(url); } catch { /* the portal sheet failing leaves the screen as is */ } finally { setPortalBusy(false); }
  };

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <ScreenHeader largeTitle title={"Plan & billing"} scrolled={scrolled} />
      <ScrollView {...scrollProps} contentContainerStyle={{ paddingHorizontal: space(4), paddingBottom: insets.bottom + space(12) }} testID="billing-scroll"
        refreshControl={<RefreshControl tintColor={colors.textDim} refreshing={refreshing} onRefresh={async () => { setRefreshing(true); reload(); await Promise.all([refreshBilling(), purchaseFlow.processUnfinished(), reloadUsage()]); setRefreshing(false); }} />}>
        <PageTitle title="Plan & billing" lead="Your plan and where to manage it." />
        {!b ? (
          <Card style={{ marginTop: space(4), gap: space(3) }}>
            <Skeleton width="30%" height={12} /><Skeleton width="55%" height={24} /><Skeleton width="80%" height={12} />
          </Card>
        ) : (
          <>
            <Card style={{ marginTop: space(4) }} testID="billing-current">
              <Text style={type.small}>Your plan</Text>
              <View style={{ flexDirection: "row", alignItems: "center", gap: space(2), marginTop: space(1), flexWrap: "wrap" }}>
                <Text style={type.title2} testID="billing-plan-name" maxFontSizeMultiplier={TITLE_MAX_SCALE}>Vixi AI {planDef(b.status === "canceled" ? "free" : b.plan).name}</Text>
                {status ? <Pill label={status.label} tone={status.tone} testID="billing-status" /> : null}
              </View>
              <Text style={[type.small, { marginTop: space(1) }]}>{tr(`${planDef(b.plan).intelligence} intelligence`)}{sources.length && b.interval ? ` · ${tr(b.interval === "year" ? "yearly" : "monthly")}` : ""}</Text>
              {detail ? <Text style={[type.body, { marginTop: space(3) }]} testID="billing-detail">{detail}</Text> : null}
              {b.complimentary ? null : sources.map((src) => {
                // One row per source that grants a plan (website, App Store, Google Play), each with where to manage it.
                const m = manageInfo(Platform.OS, src.provider);
                const plan = planDef(src.plan).name;
                const sub = src.cancelAtPeriodEnd && src.expiresAt ? trf("Vixi AI {plan} · ends {date}", { plan, date: day(src.expiresAt) })
                  : src.renewsAt ? trf("Vixi AI {plan} · renews {date}", { plan, date: day(src.renewsAt) })
                    : trf("Vixi AI {plan} · through {source}", { plan, source: tr(SOURCE_LABEL[src.provider]) });
                if (!m) return null;
                if (m.kind === "note") return <Text key={src.provider} style={[type.small, { marginTop: space(3) }]} testID={`billing-source-${src.provider}`}>{m.text}</Text>;
                if (m.kind === "link") return <Row key={src.provider} icon="open-outline" title={m.label} subtitle={sub} onPress={() => void Linking.openURL(src.manage?.url ?? m.url)} testID={`billing-manage-${src.provider}`} />;
                return <Row key={src.provider} icon="card-outline" title={m.label} subtitle={sub} right={portalBusy ? <Text style={type.small}>…</Text> : null} onPress={() => void openPortal()} testID={`billing-manage-${src.provider}`} />;
              })}
              <AllowanceRow usage={usage} />
            </Card>
            {msg ? <Text style={[type.small, { color: msg.ok ? colors.textDim : colors.dangerText, marginTop: space(3), paddingHorizontal: 4 }]} accessibilityLiveRegion="polite" testID="billing-msg">{msg.text}</Text> : null}

            {!b.complimentary ? (
              <>
                <SectionTitle>Plans</SectionTitle>
                {storeDown ? (
                  <Card style={{ marginBottom: space(3) }} testID="billing-unavailable">
                    <View style={{ flexDirection: "row", alignItems: "center", gap: space(3) }}>
                      <IconTile icon="cloud-offline-outline" />
                      <View style={{ flex: 1, minWidth: 0 }}>
                        <Text style={type.heading}>Plans are unavailable right now</Text>
                        <Text style={type.small}>{trf("Couldn't reach the {store}.", { store: tr(platform === "ios" ? "App Store" : "Play Store") })}</Text>
                      </View>
                      <Button title="Retry" kind="secondary" size="sm" onPress={reload} testID="billing-retry" />
                    </View>
                  </Card>
                ) : null}
                <Segmented testID="billing-interval" value={interval} options={[{ value: "month", label: "Monthly" }, { value: "year", label: "Yearly" }]} onChange={setPeriod} />
                {PAID.map((id) => {
                  const p = PUBLIC_PLANS.find((x) => x.id === id) ?? planDef(id);
                  const product = byId.get(productIdFor(id, interval));
                  const current = currentProduct === productIdFor(id, interval);
                  // Android: changing between Play plans happens in Google Play (no in-app replacement flow yet).
                  const changeInPlay = platform === "android" && ownStore && !current;
                  return (
                    <Card key={id} style={{ marginTop: space(3) }} testID={`billing-plan-${id}`}>
                      <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", minHeight: 22 }}>
                        <Text style={type.heading}>{p.name}</Text>
                        {current ? <Pill label="Current plan" tone="accent" /> : null}
                      </View>
                      {storeDown ? null : (
                        <Text style={[type.title2, { marginTop: space(2) }]} testID={`billing-price-${id}`} maxFontSizeMultiplier={TITLE_MAX_SCALE}>
                          {product ? trf(interval === "year" ? "{price}/year" : "{price}/month", { price: product.displayPrice }) : "…"}
                        </Text>
                      )}
                      <Text style={[type.small, { marginTop: 2 }]}>{tr(`${p.intelligence} intelligence`)}</Text>
                      <View style={{ marginTop: space(3), gap: space(2) }}>
                        {p.features.filter((f) => !/intelligence$/i.test(f)).map((f) => (
                          <View key={f} style={{ flexDirection: "row", gap: space(2), alignItems: "flex-start" }}>
                            <View style={{ marginTop: 2 }}><Glyph name="check" size={14} color={colors.textFaint} stroke={2} /></View>
                            <Text style={[type.small, { flex: 1, color: colors.text }]}>{tr(f)}</Text>
                          </View>
                        ))}
                      </View>
                      {current || blocked || storeDown ? null : changeInPlay ? (
                        <Button title="Change plan in Google Play" kind="secondary" style={{ marginTop: space(4) }} testID={`billing-choose-${id}`} onPress={() => void Linking.openURL(own?.manage?.url ?? GOOGLE_MANAGE_URL)} />
                      ) : (
                        <>
                          <Button title={ownStore ? trf("Switch to {plan}", { plan: p.name }) : tr("Subscribe")} kind={id === "pro" ? "primary" : "secondary"} disabled={!product || busy}
                            busy={busy && "productId" in flow && flow.productId === product?.id} style={{ marginTop: space(4) }} testID={`billing-choose-${id}`}
                            onPress={() => { if (product) void purchaseFlow.buy(product); }} />
                          {product ? <Text style={[type.small, { marginTop: space(2) }]} testID={`billing-renewal-${id}`}>{renewalHead({ planName: p.name, price: product.displayPrice, interval })}</Text> : null}
                        </>
                      )}
                    </Card>
                  );
                })}
                {blocked ? <Text style={[type.small, { marginTop: space(3), paddingHorizontal: 4 }]} testID="billing-blocked">{conflictText(sources.find((x) => x.provider === blocked)?.plan ?? b.plan, blocked)}</Text> : null}
                {storeDown ? null : <Text style={[type.small, { marginTop: space(4), paddingHorizontal: 4 }]} testID="billing-renewal-terms">{renewalTerms(platform)}</Text>}
              </>
            ) : null}

            <Button title="Restore purchases" kind="ghost" busy={flow.kind === "verifying" && flow.productId === "restore"} disabled={busy} style={{ marginTop: space(4) }}
              onPress={() => void purchaseFlow.restore()} testID="billing-restore" />
            <View style={{ flexDirection: "row", justifyContent: "center", gap: space(5), marginTop: space(2) }}>
              <Text style={[type.small, { color: colors.accentStrong }]} accessibilityRole="link" onPress={() => openLegal(TERMS_URL)} testID="billing-terms">Terms of Use</Text>
              <Text style={[type.small, { color: colors.accentStrong }]} accessibilityRole="link" onPress={() => openLegal(PRIVACY_URL)} testID="billing-privacy">Privacy Policy</Text>
            </View>
          </>
        )}
      </ScrollView>
    </View>
  );
}
