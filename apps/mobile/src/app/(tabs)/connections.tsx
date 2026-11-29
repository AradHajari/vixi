// Connections hub (HANDOFF B10): same cards, states and flows as web. The connect flow itself is lib/useConnect.tsx
// (shared with the Connect card in chat).
import * as Linking from "expo-linking";
import { useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Alert, Platform, RefreshControl, ScrollView, type ScrollViewInstance, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import Animated, { LinearTransition } from "react-native-reanimated";
import { TabHeader } from "@/components/ScreenHeader";
import { Button, Card, IconTile, PageTitle, Pill, Skeleton, Stagger, useScrolled } from "@/components/ui";
import { browserOffline, type Card as ConnCard, cardView, mergeConnections } from "@/lib/connections";
import { hermes } from "@/lib/hermes";
import { refreshConnections, refreshEngine, useStore } from "@/lib/store";
import { AccessPanel, ICONS, useConnect } from "@/lib/useConnect";
import { borderW, colors, depth, font, radius, size, space, type, themed, weight } from "@/theme";
import { DURATION, motion } from "@/lib/motion";

/** A card-shaped placeholder while the list loads: tile, two lines, a button. */
function Skel() {
  return (
    <View style={[styles.skel, styles.row, { alignItems: "center" }]} testID="conn-skeleton" accessibilityLabel="Loading connections">
      <Skeleton width={32} height={32} />
      <View style={{ flex: 1, gap: 6 }}><Skeleton width="45%" height={12} /><Skeleton width="70%" height={10} /></View>
      <Skeleton width={72} height={32} />
    </View>
  );
}

export default function Connections() {
  const stacked = useWindowDimensions().fontScale >= 1.5; // large Dynamic Type: icon, text and button stack instead of squeezing the name
  const { scrolled, scrollProps } = useScrolled();
  const router = useRouter();
  // Store Ops (client.shopify): its home lists the stores, or shows the connect step (address, one-tap or token) when there are none.
  const openShopify = () => router.push("/shopify");
  const { focus } = useLocalSearchParams<{ focus?: string }>();
  const server = useStore((s) => s.connections);
  const cards = useMemo(() => mergeConnections(server), [server]);
  // Skeleton only while the first load is pending (cards already loaded stay put and refresh in place); if that
  // load fails or we are offline (server stays null) fall back to the catalogue after 4 s instead of pulsing forever.
  const lastError = useStore((s) => s.lastError);
  const [gaveUp, setGaveUp] = useState(false);
  useFocusEffect(useCallback(() => {
    const g = setTimeout(() => setGaveUp(true), 4000);
    void refreshConnections();
    return () => clearTimeout(g);
  }, []));
  const loading = server === null && !(gaveUp || lastError);
  const { connect, busy: connecting, panel, sheet } = useConnect({ onShopInstall: openShopify });
  const [disconnecting, setDisconnecting] = useState<string | null>(null);
  const busy = connecting ?? disconnecting;
  const [refreshing, setRefreshing] = useState(false);
  const [permsOpen, setPermsOpen] = useState<string | null>(null);
  // UX-CONN-8: apps Vixi can't connect yet show "Coming soon" and a Request button (the connector request hub).
  const [requested, setRequested] = useState<Set<string>>(new Set());
  const [requesting, setRequesting] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    hermes.connectorRequests().then((rows) => { if (live) setRequested(new Set(rows.map((r) => r.service))); }).catch(() => {});
    return () => { live = false; };
  }, []);
  const requestApp = async (c: ConnCard) => {
    setRequesting(c.id);
    try {
      await hermes.requestConnector({ service: c.name, reason: "Asked for from the Connections tab" });
      setRequested((cur) => new Set(cur).add(c.name.trim().toLowerCase().replace(/\s+/g, " ")));
    } catch { /* the button stays: tap again */ } finally { setRequesting(null); }
  };
  // A Connect link (?focus=<id>): scroll to that card (highlighted below) so there is nothing to look for; the sign-in
  // itself waits for a tap, like the web page.
  const scroll = useRef<ScrollViewInstance>(null);
  const ys = useRef<Record<string, number>>({});
  const [laidOut, setLaidOut] = useState(0);
  const started = useRef<string | null>(null);
  useEffect(() => {
    if (!focus || started.current === focus) return;
    const c = cards.find((x) => x.id === focus);
    const y = ys.current[focus];
    if (!c || y === undefined) return;
    started.current = focus;
    scroll.current?.scrollTo({ y: Math.max(0, y - space(4)), animated: true });
    if (c.state === "connected" && c.access?.length) setPermsOpen(c.id);
  }, [focus, cards, laidOut]);


  const disconnect = (c: ConnCard) => {
    const go = async () => {
      setDisconnecting(c.id);
      try {
        // WhatsApp lives on the instance: unlink the phone there first (best effort; control is the source of truth).
        if (c.id === "whatsapp") await hermes.whatsappUnlink().catch(() => {});
        if (c.id === "telegram_account") await hermes.telegramUnlink().catch(() => {});
        await hermes.disconnect(c.id); setPermsOpen(null); await refreshConnections(); await refreshEngine();
      } finally { setDisconnecting(null); }
    };
    if (Platform.OS === "web") { void go(); return; }
    const note = c.kind === "telegram_bot" ? "Your Vixi bot stops answering. It stays in your Telegram; you can delete it in @BotFather." : "Vixi will lose access until you connect it again.";
    Alert.alert(`Disconnect ${c.name}?`, note, [
      { text: "Cancel", style: "cancel" }, { text: "Disconnect", style: "destructive", onPress: () => void go() },
    ]);
  };

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <TabHeader title="Connections" scrolled={scrolled} right={null} />
      <ScrollView ref={scroll} {...scrollProps} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" contentContainerStyle={{ paddingHorizontal: space(4), paddingBottom: space(12) }}
        refreshControl={<RefreshControl tintColor={colors.textDim} refreshing={refreshing} onRefresh={async () => { setRefreshing(true); await refreshConnections(); setRefreshing(false); }} />}>
        <PageTitle title="Connections" lead="Connect once. Vixi never asks again while it works." />
        <View style={{ height: space(4) }} />
        {loading ? [0, 1, 2, 3, 4, 5].map((i) => <Skel key={i} />) : cards.map((c, i) => {
          const v = cardView(c);
          return (
            <Animated.View key={c.id} onLayout={(e) => { ys.current[c.id] = e.nativeEvent.layout.y; if (c.id === focus) setLaidOut((n) => n + 1); }} layout={motion(LinearTransition.duration(DURATION.base))}>
              <Stagger i={i}>
              <Card style={[styles.card, focus === c.id && styles.focused]} testID={`conn-${c.id}`}>
                <View style={[styles.row, stacked && { flexDirection: "column" }]}>
                  <IconTile icon={ICONS[c.icon] ?? "link"} style={v.disabled && c.state !== "connected" ? { opacity: 0.5 } : undefined} />
                  <View style={stacked ? { alignSelf: "stretch" } : { flex: 1, minWidth: 0 }}>
                    <Text style={styles.name}>{c.name}</Text>
                    <Text style={[type.small, { marginTop: 1 }]}>{c.unlocks.join(" · ")}</Text>
                    <View style={{ marginTop: space(2) }}><Pill label={v.label} tone={v.tone} testID={`conn-state-${c.id}`} /></View>
                  </View>
                  {c.kind === "shop_install" && v.action !== "none" ? (
                    <Button title={c.state === "connected" ? "Manage" : c.state === "needs_attention" ? "Reconnect" : "Connect"} kind={c.state === "connected" ? "secondary" : c.state === "needs_attention" ? "primary" : "secondary"}
                      size="md" onPress={openShopify} testID={c.state === "connected" ? "conn-manage-shopify" : "conn-connect-shopify"} />
                  ) : v.action === "grant" ? (
                    <Button title="Reconnect" kind="primary" size="md" busy={busy === c.id} onPress={() => void connect(c)}
                      testID={`conn-grant-${c.id}`} />
                  ) : v.action === "connect" || v.action === "reconnect" ? (
                    <Button title={c.state === "connecting" ? "Continue" : browserOffline(c) ? "Set up again" : v.action === "reconnect" ? "Reconnect" : "Connect"} kind={v.action === "reconnect" ? "primary" : "secondary"} size="md"
                      busy={busy === c.id} disabled={v.disabled} onPress={() => void connect(c)} testID={`conn-connect-${c.id}`} />
                  ) : v.action === "request" ? (
                    requested.has(c.name.trim().toLowerCase().replace(/\s+/g, " "))
                      ? <Pill label="Requested" tone="ok" testID={`conn-requested-${c.id}`} />
                      : <Button title="Request" kind="secondary" size="md" busy={requesting === c.id} onPress={() => void requestApp(c)} testID={`conn-request-${c.id}`} />
                  ) : v.action === "disconnect" && c.access?.length ? (
                    <Button title="Permissions" kind="secondary" size="md" busy={busy === c.id} onPress={() => setPermsOpen(permsOpen === c.id ? null : c.id)} testID={`conn-permissions-${c.id}`} />
                  ) : v.action === "disconnect" && c.kind === "telegram_bot" && c.account ? (
                    <Button title="Open chat" kind="secondary" size="md" onPress={() => void Linking.openURL(`https://t.me/${c.account!.replace(/^@/, "")}`)} testID="conn-open-chat-telegram" />
                  ) : v.action === "disconnect" ? (
                    <Button title="Disconnect" kind="ghost" size="md" busy={busy === c.id} onPress={() => disconnect(c)} testID={`conn-disconnect-${c.id}`} />
                  ) : null}
                </View>
                {browserOffline(c) ? (
                  // S9: the pairing exists but the extension is not linked. Opening the browser re-links it; "Set up again" shows the steps.
                  <Text style={[type.small, { marginTop: space(3) }]} testID={`conn-offline-help-${c.id}`}>
                    {c.id === "safari"
                      ? "Open the Vixi AI app on that Mac with Safari switched on: it links again by itself."
                      : "Open Chrome on that computer and click the Vixi AI extension: it links again by itself. If the extension is gone, set it up again with the steps below."}
                  </Text>
                ) : null}
                {v.action === "grant" ? (
                  <Text style={[type.small, { marginTop: space(3) }]}>Reconnect to grant new permissions Vixi now uses (for example reading and searching your messages).</Text>
                ) : null}
                {permsOpen === c.id && c.state === "connected" ? (
                  <AccessPanel card={c} busy={busy === c.id} onAllow={(access) => void connect(c, { access })} onClose={() => setPermsOpen(null)} />
                ) : null}
                {/* Disconnect sits under Permissions / Open chat when those take the row's button. */}
                {v.action === "disconnect" && (c.access?.length || (c.kind === "telegram_bot" && c.account)) && (permsOpen === c.id || c.kind === "telegram_bot") ? (
                  <Button title="Disconnect" kind="ghost" size="md" style={{ marginTop: space(2), alignSelf: "flex-start" }} busy={busy === c.id} onPress={() => disconnect(c)} testID={`conn-disconnect-${c.id}`} />
                ) : null}
                {panel(c)}
              </Card>
              </Stagger>
            </Animated.View>
          );
        })}
      </ScrollView>
      {sheet}
    </View>
  );
}

const styles = themed(() => StyleSheet.create({
  card: { marginBottom: space(3) },
  // A Connect link landed here: the card lifts (no coloured border).
  focused: { backgroundColor: colors.float, borderColor: colors.borderStrong, ...(depth.e2 as object) },
  row: { flexDirection: "row", alignItems: "flex-start", gap: space(3) }, // trailing button top-aligned with the name
  skel: { minHeight: 76, borderRadius: radius.lg, padding: space(4), marginBottom: space(3), backgroundColor: colors.surface, borderWidth: borderW, borderColor: colors.border },
  name: { fontSize: size.read, lineHeight: 20, fontWeight: weight.medium, letterSpacing: -0.1, color: colors.text, fontFamily: font.text },
}));
