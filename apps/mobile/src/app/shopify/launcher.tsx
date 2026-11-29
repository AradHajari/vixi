// "What can I ask?": pick an idea and a new chat starts with it.
import { useLocalSearchParams, useRouter } from "expo-router";
import { useEffect } from "react";
import { PendingShopifyApprovals } from "@/components/shopify/ApprovalCard";
import { Hint, ShopifyScreen } from "@/components/shopify/bits";
import { Launcher } from "@/components/shopify/Launcher";
import { defaultStore, launcherPrompt, storeLabel } from "@/lib/shopify";
import { refreshStores, useShopify } from "@/lib/shopifyStore";
import { space } from "@/theme";
import { Btn, EmptyState } from "@/components/work/ui";
import { View } from "react-native";

export default function LauncherScreen() {
  const router = useRouter();
  const { storeId } = useLocalSearchParams<{ storeId?: string }>();
  const stores = useShopify((s) => s.stores);
  useEffect(() => { void refreshStores(); }, []);
  const store = (stores ?? []).find((s) => s.id === storeId) ?? defaultStore(stores);
  return (
    <ShopifyScreen title="What can I ask?" subtitle={store ? storeLabel(store) : undefined} testID="shopify-launcher-screen">
      {store === null && stores !== null ? (
        <EmptyState icon="storefront-outline" title="Connect a store first" body="Once a store is connected, pick an idea here and Vixi gets to work."
          action={<Btn title="Connect a store" onPress={() => router.replace("/shopify")} />} />
      ) : (
        <>
          <PendingShopifyApprovals storeId={store?.id} />
          <View style={{ marginBottom: space(3) }}><Hint>Tap an idea and Vixi starts working on it in a new chat. Changes still ask for your OK according to your permission mode.</Hint></View>
          <Launcher store={store} onPick={(p) => router.push({ pathname: "/session/[id]", params: { id: "new", prompt: launcherPrompt(p, store, stores?.length ?? 0) } })} />
        </>
      )}
    </ShopifyScreen>
  );
}
