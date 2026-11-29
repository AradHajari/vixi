// Coding agents for one store: connect Claude Code / Codex, revoke, delegated tasks.
import { useLocalSearchParams, useRouter } from "expo-router";
import { PendingShopifyApprovals } from "@/components/shopify/ApprovalCard";
import { ShopifyScreen } from "@/components/shopify/bits";
import { CodingAgents } from "@/components/shopify/CodingAgents";
import { defaultStore, storeLabel } from "@/lib/shopify";
import { useShopify } from "@/lib/shopifyStore";
import { Btn, EmptyState } from "@/components/work/ui";

export default function AgentsScreen() {
  const router = useRouter();
  const { storeId } = useLocalSearchParams<{ storeId?: string }>();
  const stores = useShopify((s) => s.stores);
  const store = (stores ?? []).find((s) => s.id === storeId) ?? defaultStore(stores);
  return (
    <ShopifyScreen title="Coding agents" subtitle={store ? storeLabel(store) : undefined} testID="shopify-agents-screen">
      {store ? (
        <>
          <PendingShopifyApprovals storeId={store.id} title="Waiting for your OK" />
          <CodingAgents store={store} />
        </>
      ) : (
        <EmptyState icon="storefront-outline" title="Connect a store first" body="Coding agents connect to one store."
          action={<Btn title="Connect a store" onPress={() => router.replace("/shopify")} />} />
      )}
    </ShopifyScreen>
  );
}
