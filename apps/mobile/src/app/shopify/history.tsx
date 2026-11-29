// "What is Hermes doing?": every recorded change (Hermes, Claude Code, Codex, you) with Restore.
import { useLocalSearchParams } from "expo-router";
import { useCallback, useEffect, useState } from "react";
import { PendingShopifyApprovals } from "@/components/shopify/ApprovalCard";
import { ShopifyScreen, useNow } from "@/components/shopify/bits";
import { ChangeRow } from "@/components/shopify/History";
import { defaultStore, errorText, sortChanges, storeLabel, upsertById } from "@/lib/shopify";
import { setShopify, shopify, useShopify } from "@/lib/shopifyStore";
import { space } from "@/theme";
import { Btn, EmptyState, ErrorText, Loading, T } from "@/components/work/ui";
import { Stagger } from "@/components/ui";
import { View } from "react-native";

export default function HistoryScreen() {
  const { storeId } = useLocalSearchParams<{ storeId?: string }>();
  const stores = useShopify((s) => s.stores);
  const all = useShopify((s) => s.changes);
  const store = (stores ?? []).find((s) => s.id === storeId) ?? defaultStore(stores);
  const sid = store?.id;
  const now = useNow(true, 30_000);
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  const [err, setErr] = useState<string | null>(null);
  const [next, setNext] = useState<number | null>(null);
  const [more, setMore] = useState(false);

  const load = useCallback(async () => {
    if (!sid) return;
    setErr(null);
    try {
      const r = await shopify.changes({ storeId: sid, limit: 30 });
      setShopify((s) => ({ changes: sortChanges(r.changes.reduce((acc, c) => upsertById(acc, c), s.changes)) }));
      setNext(r.next); setState("ready");
    } catch (e) { setErr(errorText(e, "Couldn't load the history.")); setState("error"); }
  }, [sid]);
  useEffect(() => { void load(); }, [load]);

  const loadMore = async () => {
    if (!sid || next == null) return;
    setMore(true);
    try {
      const r = await shopify.changes({ storeId: sid, limit: 30, before: next });
      setShopify((s) => ({ changes: sortChanges(r.changes.reduce((acc, c) => upsertById(acc, c), s.changes)) }));
      setNext(r.next);
    } catch (e) { setErr(errorText(e, "Couldn't load more.")); } finally { setMore(false); }
  };
  const list = all.filter((c) => c.storeId === sid);

  return (
    <ShopifyScreen title="What is Vixi doing?" subtitle={store ? storeLabel(store) : undefined} testID="shopify-history-screen" onRefresh={load}>
      <PendingShopifyApprovals storeId={sid} title="Waiting for your OK" />
      <T kind="small" style={{ marginBottom: space(4) }}>Every change Vixi or your coding agents make is recorded. Restore puts a change back, after showing you what will happen.</T>
      {state === "loading" && list.length === 0 ? <View testID="shopify-history-loading"><Loading n={3} /></View> : null}
      {state === "error" && list.length === 0 ? (
        <>
          <ErrorText testID="shopify-history-error">{err}</ErrorText>
          <Btn title="Try again" kind="secondary" onPress={() => void load()} style={{ marginTop: space(3) }} />
        </>
      ) : null}
      {state === "ready" && list.length === 0 ? (
        <EmptyState icon="time-outline" title="Nothing yet" body="When Vixi changes your store, each change shows up here with who did it and a way to restore it." />
      ) : null}
      <View style={{ gap: space(3) }}>{list.map((c, i) => <Stagger key={c.id} i={i}><ChangeRow c={c} now={now} /></Stagger>)}</View>
      {next != null ? <Btn title="Show older changes" kind="ghost" style={{ marginTop: space(3) }} busy={more} onPress={() => void loadMore()} testID="shopify-history-more" /> : null}
    </ShopifyScreen>
  );
}
