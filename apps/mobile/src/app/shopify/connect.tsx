// Connect (or reconnect, with ?shop=) a Shopify store.
import { useLocalSearchParams, useRouter } from "expo-router";
import { ShopifyScreen } from "@/components/shopify/bits";
import { ConnectStore } from "@/components/shopify/ConnectStore";

export default function ConnectScreen() {
  const router = useRouter();
  const { shop } = useLocalSearchParams<{ shop?: string }>();
  return (
    <ShopifyScreen title={shop ? "Reconnect store" : "Connect a store"} subtitle={shop || undefined} testID="shopify-connect-screen">
      <ConnectStore initialShop={shop || undefined} onConnected={(st) => router.replace(`/shopify/${st.id}`)} onCancel={() => (router.canGoBack() ? router.back() : router.replace("/shopify"))} />
    </ShopifyScreen>
  );
}
