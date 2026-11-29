// Connect (or reconnect) a Shopify store: shop domain, one-tap OAuth in the in-app browser, and an honest custom-app token fallback.
import * as Linking from "expo-linking";
import * as WebBrowser from "expo-web-browser";
import { useEffect, useRef, useState } from "react";
import { View } from "react-native";
import type { ShopifyStore } from "@hermes/protocol";
import { checkShopInput, connectErrorText, looksLikeAdminToken } from "@/lib/shopify";
import { putStore, refreshShopifyConfig, refreshStores, shopify, useShopify, getShopify } from "@/lib/shopifyStore";
import { space } from "@/theme";
import { Btn, Card, CardHead, ErrorText, Input, T } from "../work/ui";
import { Hint } from "./bits";

export function ConnectStore({ initialShop, onConnected, onCancel }: { initialShop?: string; onConnected: (s: ShopifyStore) => void; onCancel?: () => void }) {
  const config = useShopify((s) => s.config);
  const [shop, setShop] = useState(initialShop ?? "");
  const [tokenMode, setTokenMode] = useState(false);
  const [has, setHas] = useState(false);
  const token = useRef("");
  const [busy, setBusy] = useState<null | "oauth" | "token">(null);
  const [err, setErr] = useState<string | null>(null);
  const [showToken, setShowToken] = useState(false);
  useEffect(() => { if (!config) void refreshShopifyConfig(); }, [config]);

  const input = checkShopInput(shop);
  const oauth = config?.oauthConfigured !== false;

  const startOAuth = async () => {
    if (input.kind !== "ok") return;
    setBusy("oauth"); setErr(null);
    try {
      const { url } = await shopify.connectStart(input.shop);
      await WebBrowser.openAuthSessionAsync(url, Linking.createURL("shopify"));
      await refreshStores();
      const got = (getShopify().stores ?? []).find((s) => s.shop === input.shop && s.state === "connected");
      if (got) onConnected(got); else setErr("The store isn't connected yet. If you finished approving in Shopify, tap Connect again to check; otherwise nothing was changed.");
    } catch (e) {
      const m = connectErrorText(e);
      setErr(m.text);
      if (m.useToken) setTokenMode(true);
    } finally { setBusy(null); }
  };
  const submitToken = async () => {
    if (input.kind !== "ok") return;
    setBusy("token"); setErr(null);
    try {
      const st = await shopify.connectToken({ shop: input.shop, token: token.current.trim() });
      token.current = ""; setHas(false);
      putStore(st);
      onConnected(st);
    } catch (e) { setErr(connectErrorText(e).text); } finally { setBusy(null); }
  };

  return (
    <Card testID="shopify-connect">
      <CardHead icon="storefront-outline" title="Your store" subtitle="Enter your .myshopify.com address. Letters only is fine, like acme." lines={3} />
      <View style={{ height: space(3) }} />
      <Input value={shop} onChangeText={(t) => { setShop(t); setErr(null); }} placeholder="acme.myshopify.com" autoCapitalize="none" autoCorrect={false} keyboardType="url"
        editable={!initialShop} accessibilityLabel="Shop domain" testID="shopify-shop-input" returnKeyType="go" />
      <View style={{ minHeight: 20, marginTop: 6 }} accessibilityLiveRegion="polite">
        {input.kind === "ok" ? <Hint tone="ok" testID="shopify-shop-normalized">{`Will connect ${input.shop}`}</Hint> : input.kind === "invalid" ? <Hint tone="bad" testID="shopify-shop-invalid">{input.message}</Hint> : null}
      </View>

      {oauth && !tokenMode ? (
        <>
          <Hint>You approve the permissions in Shopify, then come back here.</Hint>
          <Btn title="Connect with Shopify" busy={busy === "oauth"} disabled={input.kind !== "ok"} onPress={() => void startOAuth()} style={{ marginTop: space(3) }} testID="shopify-connect-oauth" />
          <Btn title="Use a custom app token instead" kind="ghost" onPress={() => setTokenMode(true)} style={{ marginTop: space(2) }} testID="shopify-use-token" />
        </>
      ) : (
        <View testID="shopify-token-panel" style={{ marginTop: space(2), gap: space(3) }}>
          <T kind="small">{config && !config.oauthConfigured ? "One-tap connect isn't set up on this server, so use a custom app token. " : ""}In Shopify admin open Settings, Apps and sales channels, Develop apps, create an app, give it the Admin API permissions you want Vixi to have, install it, and paste its Admin API access token here. It is stored encrypted and never shown again.</T>
          <Input onChangeText={(t) => { token.current = t.trim(); setHas(t.trim().length > 0); }} placeholder="shpat_..." secureTextEntry={!showToken} autoComplete="off"
            importantForAutofill="no" textContentType="none" autoCapitalize="none" autoCorrect={false} accessibilityLabel="Admin API access token" testID="shopify-token-input"
            trailing={<Btn title={showToken ? "Hide" : "Show"} kind="ghost" onPress={() => setShowToken((v) => !v)} testID="shopify-token-show" />} />
          {has && !looksLikeAdminToken(token.current) ? <Hint>That doesn't look like an Admin API token (they start with shpat_). You can still try it.</Hint> : null}
          <Btn title="Connect with token" busy={busy === "token"} disabled={input.kind !== "ok" || !has} onPress={() => void submitToken()} testID="shopify-token-submit" />
          {oauth ? <Btn title="Back to one-tap connect" kind="ghost" onPress={() => setTokenMode(false)} /> : null}
        </View>
      )}
      <ErrorText testID="shopify-connect-error">{err}</ErrorText>
      {onCancel ? <Btn title="Cancel" kind="ghost" onPress={onCancel} style={{ marginTop: space(2) }} testID="shopify-connect-cancel" /> : null}
    </Card>
  );
}
