// Store Ops home: your Shopify stores (picker), connect a store, approvals waiting for you.
import { useRouter } from "expo-router";
import { useEffect } from "react";
import { View } from "react-native";
import { AGENT_LABELS, SHOPIFY_UNSUPPORTED } from "@hermes/protocol";
import { PendingShopifyApprovals } from "@/components/shopify/ApprovalCard";
import { Hint, SectionTitle, ShopifyScreen } from "@/components/shopify/bits";
import { Glyph } from "@/components/Glyph";
import { Press, Stagger } from "@/components/ui";
import { colors, space } from "@/theme";
import { ConnectStore } from "@/components/shopify/ConnectStore";
import { healthView, sortStores, storeLabel } from "@/lib/shopify";
import { refreshShopifyApprovals, refreshStores, useShopify } from "@/lib/shopifyStore";
import { Btn, Card, CardHead, Chip, EmptyState, Loading, T } from "@/components/work/ui";

export default function StoreOps() {
  const router = useRouter();
  const stores = useShopify((st) => st.stores);
  const error = useShopify((st) => st.error);
  useEffect(() => { void refreshStores(); void refreshShopifyApprovals(); }, []);
  const list = sortStores(stores ?? []);

  return (
    <ShopifyScreen title="Store Ops" subtitle="Run your Shopify store from chat" testID="shopify-home" onRefresh={() => Promise.all([refreshStores(), refreshShopifyApprovals()])}>
      <PendingShopifyApprovals title="Waiting for your OK" />
      {stores === null ? (
        <View testID="shopify-loading" accessibilityLabel="Loading your stores…"><Loading n={2} /></View>
      ) : list.length === 0 ? (
        <>
          {error ? (
            <Card testID="shopify-load-error" style={{ marginBottom: space(3) }}>
              <T kind="small" style={{ color: colors.dangerText }}>{error}</T>
              <View style={{ flexDirection: "row", justifyContent: "flex-end", marginTop: space(3) }}><Btn title="Try again" kind="secondary" small onPress={() => void refreshStores()} /></View>
            </Card>
          ) : null}
          <EmptyState icon="storefront-outline" title="No store connected yet" body="Connect your Shopify store and ask Vixi to handle products, orders, customers, discounts and more." />
          <ConnectStore onConnected={(st) => router.replace(`/shopify/${st.id}`)} />
          <SectionTitle>What Vixi can't do</SectionTitle>
          {SHOPIFY_UNSUPPORTED.map((u) => <View key={u} style={{ marginBottom: 6 }}><Hint>{`• ${u}`}</Hint></View>)}
        </>
      ) : (
        <>
          <SectionTitle>Your stores</SectionTitle>
          <View style={{ gap: space(3) }}>
            {list.map((st, i) => {
              const v = healthView(st);
              return (
                <Stagger key={st.id} i={i}>
                  <Press testID={`shopify-store-${st.id}`} onPress={() => router.push(`/shopify/${st.id}`)} scale={0.99}
                    accessibilityLabel={`${storeLabel(st)}, ${st.shop}. ${v.label}.${st.isDefault ? " Default store." : ""}`}>
                    <Card>
                      <CardHead icon="storefront-outline" title={storeLabel(st)} subtitle={st.shop} lines={1} right={<Glyph name="chevron" size={14} color={colors.placeholder} stroke={2} />} />
                      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, marginTop: space(3) }}>
                        <Chip label={v.label} tone={v.tone} />
                        {st.isDefault ? <Chip label="Default" tone="dim" /> : null}
                      </View>
                    </Card>
                  </Press>
                </Stagger>
              );
            })}
          </View>
          <Btn title="Connect another store" kind="secondary" icon="add" onPress={() => router.push("/shopify/connect")} testID="shopify-add-store" style={{ marginTop: space(4) }} />
          <T kind="faint" style={{ marginTop: space(4), color: colors.textDim }}>{`Also works with your own ${AGENT_LABELS.claude_code} and ${AGENT_LABELS.codex}: open a store, then Coding agents.`}</T>
        </>
      )}
    </ShopifyScreen>
  );
}

