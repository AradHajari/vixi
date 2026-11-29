// Store health: state (icon + text), last check, Check now, permissions by domain, Reconnect.
import { Ionicons } from "@expo/vector-icons";
import { useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import Animated, { FadeIn } from "react-native-reanimated";
import { Glyph } from "@/components/Glyph";
import { Dot } from "@/components/ui";
import { DURATION, easeOut, motion } from "@/lib/motion";
import { colors, space, themed, type, weight } from "@/theme";
import type { ShopifyStore } from "@hermes/protocol";
import { errorText, healthView } from "@/lib/shopify";
import { putStore, shopify } from "@/lib/shopifyStore";
import { Btn, Card, CardHead, ErrorText, T } from "../work/ui";
import { Hint, StatusLine, useNow } from "./bits";

export function HealthCard({ store, onReconnect }: { store: ShopifyStore; onReconnect: () => void }) {
  const now = useNow(true, 30_000);
  const v = healthView(store, now);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const check = async () => {
    setBusy(true); setErr(null);
    try { putStore(await shopify.checkStore(store.id)); } catch (e) { setErr(errorText(e, "Couldn't check the connection.")); } finally { setBusy(false); }
  };
  const bad = v.domains.filter((d) => !d.ok);
  return (
    <Card testID="shopify-health">
      <CardHead icon="pulse-outline" title="Connection" subtitle={`${v.checked}${store.plan ? ` · ${store.plan}` : ""}${store.currency ? ` · ${store.currency}` : ""}`} subtitleTestID="shopify-health-checked"
        right={<StatusLine tone={v.tone} icon={v.icon} text={v.label} testID="shopify-health-state" live />} />
      <T kind="small" style={{ marginTop: space(3), color: colors.text }} testID="shopify-health-detail">{v.detail}</T>
      <ErrorText testID="shopify-health-error">{err}</ErrorText>
      <View style={s.perm}>
        <Pressable onPress={() => setOpen((o) => !o)} accessibilityRole="button" accessibilityState={{ expanded: open }} testID="shopify-permissions-toggle" style={s.permHead}
          accessibilityLabel={open ? "Hide permissions" : `Permissions (${v.domains.length - bad.length} of ${v.domains.length} areas)`}>
          <Text style={[type.ui, { flex: 1, fontWeight: weight.medium }]}>{open ? "Hide permissions" : `Permissions (${v.domains.length - bad.length} of ${v.domains.length} areas)`}</Text>
          <Ionicons name={open ? "chevron-up" : "chevron-down"} size={16} color={colors.textFaint} />
        </Pressable>
        {open ? (
          <Animated.View testID="shopify-permissions" entering={motion(FadeIn.duration(DURATION.base).easing(easeOut))}>
            {v.unknownScopes ? <Hint>Permissions unknown until the next check.</Hint> : null}
            {v.domains.map((d) => (
              <View key={d.id} style={s.dom} accessible accessibilityLabel={`${d.label}: ${d.ok ? "allowed" : "not allowed"}`} testID={`shopify-domain-${d.id}`}>
                <View style={{ width: 16, alignItems: "center" }}>{d.ok ? <Glyph name="check" size={16} color={colors.success} stroke={2.2} /> : <Dot tone="warn" />}</View>
                <Text style={[type.ui, { flex: 1 }]}>{d.label}</Text>
                <Text style={[type.small, !d.ok && { color: colors.warnText }]}>{d.ok ? "Allowed" : "Not allowed"}</Text>
              </View>
            ))}
          </Animated.View>
        ) : null}
      </View>
      <View style={s.actions}>
        <Btn title="Check now" kind="secondary" small busy={busy} onPress={() => void check()} testID="shopify-check-now" />
        {v.reconnect ? <Btn title="Reconnect" kind="primary" small onPress={onReconnect} testID="shopify-reconnect" /> : null}
      </View>
    </Card>
  );
}

const s = themed(() => StyleSheet.create({
  actions: { flexDirection: "row", justifyContent: "flex-end", flexWrap: "wrap", gap: space(2), marginTop: space(3) },
  perm: { marginTop: space(3), borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
  permHead: { flexDirection: "row", alignItems: "center", gap: space(2), minHeight: 44 },
  dom: { flexDirection: "row", alignItems: "center", gap: space(2), minHeight: 36 },
}));
