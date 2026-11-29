// One store: approvals waiting, health, permission mode, and the way into the launcher, history and coding agents.
import { useLocalSearchParams, useRouter } from "expo-router";
import { useEffect, useState } from "react";
import { Text, View } from "react-native";
import { PendingShopifyApprovals } from "@/components/shopify/ApprovalCard";
import { SectionTitle, ShopifyScreen, useNow } from "@/components/shopify/bits";
import { Card as Group, Row } from "@/components/ui";
import { colors, space, type } from "@/theme";
import { HealthCard } from "@/components/shopify/HealthCard";
import { ChangeRow } from "@/components/shopify/History";
import { ModeCard } from "@/components/shopify/ModeCard";
import { agentKindSummary, errorText, storeLabel } from "@/lib/shopify";
import { dropStore, putStore, refreshAgents, refreshChanges, refreshStores, shopify, useShopify } from "@/lib/shopifyStore";
import { Btn, Card, EmptyState, ErrorText, Loading, T } from "@/components/work/ui";

export default function StoreDetail() {
  const router = useRouter();
  const { id } = useLocalSearchParams<{ id: string }>();
  const stores = useShopify((st) => st.stores);
  const agents = useShopify((st) => st.agents);
  const changes = useShopify((st) => st.changes);
  const store = (stores ?? []).find((x) => x.id === id) ?? null;
  const now = useNow(true, 30_000);
  const [ask, setAsk] = useState(false);
  const [busy, setBusy] = useState<null | "default" | "disconnect">(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (!id) return;
    void refreshStores();
    void refreshAgents(id).catch(() => {});
    void refreshChanges(id).catch(() => {});
  }, [id]);

  if (!store) {
    return (
      <ShopifyScreen title="Store" testID="shopify-store-missing">
        {stores === null ? <Loading n={3} /> : (
          <EmptyState icon="storefront-outline" title="This store isn't connected" body="It may have been disconnected. Go back to see your stores."
            action={<Btn title="All stores" kind="secondary" onPress={() => router.replace("/shopify")} />} />
        )}
      </ShopifyScreen>
    );
  }
  const recent = changes.filter((c) => c.storeId === store.id).slice(0, 3);
  const kinds = agentKindSummary(agents, store.id);
  const agentLine = kinds.some((k) => k.connected) ? kinds.filter((k) => k.connected).map((k) => k.label).join(" and ") + " connected" : "No coding agent connected";
  const mine = (path: string) => router.push({ pathname: path as never, params: { storeId: store.id } });

  const makeDefault = async () => {
    setBusy("default"); setErr(null);
    try { putStore(await shopify.patchStore(store.id, { isDefault: true })); await refreshStores(); } catch (e) { setErr(errorText(e, "Couldn't change the default store.")); } finally { setBusy(null); }
  };
  const disconnect = async () => {
    setBusy("disconnect"); setErr(null);
    try { await shopify.disconnectStore(store.id); dropStore(store.id); router.replace("/shopify"); } catch (e) { setErr(errorText(e, "Couldn't disconnect the store.")); setBusy(null); }
  };

  return (
    <ShopifyScreen title={storeLabel(store)} subtitle={store.shop} testID="shopify-store" onRefresh={() => Promise.all([refreshStores(), refreshChanges(store.id).catch(() => {})])}>
      <PendingShopifyApprovals storeId={store.id} title="Waiting for your OK" />

      <Btn title="Ask Vixi about this store" onPress={() => mine("/shopify/launcher")} testID="shopify-open-launcher" />

      <SectionTitle>Connection</SectionTitle>
      <HealthCard store={store} onReconnect={() => router.push({ pathname: "/shopify/connect", params: { shop: store.shop } })} />

      <SectionTitle>When Vixi changes your store</SectionTitle>
      <ModeCard store={store} />

      <SectionTitle>What is Vixi doing?</SectionTitle>
      {recent.length === 0 ? (
        <Card><T kind="small" testID="shopify-activity-empty">No changes yet. Everything Vixi or your coding agents change is recorded here, and most changes can be restored.</T></Card>
      ) : <View style={{ gap: space(3) }}>{recent.map((c) => <ChangeRow key={c.id} c={c} now={now} />)}</View>}
      <Group style={{ marginTop: space(3) }}><Row icon="time-outline" title="All activity and restore" subtitle={recent.length ? undefined : "History of changes"} onPress={() => mine("/shopify/history")} testID="shopify-open-history" /></Group>

      <SectionTitle>Coding agents</SectionTitle>
      <Group><Row icon="terminal-outline" title="Claude Code and Codex" subtitle={agentLine} onPress={() => mine("/shopify/agents")} testID="shopify-open-agents" /></Group>

      <SectionTitle>Manage</SectionTitle>
      <Card>
        {!store.isDefault ? <Btn title="Make default store" kind="secondary" small busy={busy === "default"} onPress={() => void makeDefault()} testID="shopify-make-default" style={{ alignSelf: "flex-start" }} /> : <T kind="small">This is your default store.</T>}
        {ask ? (
          <View style={{ gap: space(3), marginTop: space(4), paddingTop: space(4), borderTopWidth: 1, borderTopColor: colors.border }} testID="shopify-disconnect-confirm">
            <T kind="small">{`Disconnect ${store.shop}? Vixi loses access, its coding agent connections are revoked and open coding tasks are cancelled. History stays.`}</T>
            <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: space(2) }}>
              <Btn title="Keep" kind="secondary" small onPress={() => setAsk(false)} disabled={busy === "disconnect"} />
              <Btn title="Disconnect" kind="danger" small busy={busy === "disconnect"} onPress={() => void disconnect()} testID="shopify-disconnect-go" />
            </View>
          </View>
        ) : <View style={{ marginTop: space(4), paddingTop: space(4), borderTopWidth: 1, borderTopColor: colors.border, alignItems: "flex-start" }}><Btn title="Disconnect store" kind="danger" small onPress={() => setAsk(true)} testID="shopify-disconnect" /></View>}
        <ErrorText testID="shopify-manage-error">{err}</ErrorText>
      </Card>
      <Text style={[type.caption, { color: colors.textDim, marginTop: space(3), paddingHorizontal: 4 }]} accessibilityElementsHidden importantForAccessibility="no">{store.installKind === "oauth" ? "Connected with Shopify sign-in" : "Connected with a custom app token"}</Text>
    </ShopifyScreen>
  );
}

