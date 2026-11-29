// Permission mode (radio list) and "Always confirm money moves" (recommended with Don't ask).
import { useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { CheckMark, Toggle } from "@/components/ui";
import { colors, font, size, space, themed, weight } from "@/theme";
import type { ShopifyApprovalMode, ShopifyStore } from "@hermes/protocol";
import { confirmHighRiskView, errorText, modeRows } from "@/lib/shopify";
import { putStore, shopify } from "@/lib/shopifyStore";
import { Card, Chip, ErrorText, haptic, T } from "../work/ui";

export function ModeCard({ store }: { store: ShopifyStore }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const hr = confirmHighRiskView(store);
  const patch = async (key: string, body: { approvalMode?: ShopifyApprovalMode; confirmHighRisk?: boolean }) => {
    setBusy(key); setErr(null);
    try { putStore(await shopify.patchStore(store.id, body)); haptic.tap(); } catch (e) { setErr(errorText(e, "Couldn't save that.")); } finally { setBusy(null); }
  };
  return (
    <Card testID="shopify-mode" style={{ paddingVertical: space(1) }}>
      <View accessibilityRole="radiogroup" accessibilityLabel="When Vixi changes your store">
        {modeRows(store.approvalMode).map((m, i) => (
          <Pressable key={m.value} testID={`shopify-mode-${m.value}`} accessibilityRole="radio" accessibilityLabel={`${m.label}. ${m.description}`}
            accessibilityState={{ checked: m.selected, disabled: !!busy }} disabled={!!busy} onPress={() => { if (!m.selected) void patch(m.value, { approvalMode: m.value }); }}
            style={[s.row, i > 0 && s.sep, busy === m.value && { opacity: 0.6 }]}>
            <View style={{ flex: 1 }}>
              <Text style={s.label}>{m.label}</Text>
              <T kind="small">{m.description}</T>
            </View>
            <View style={{ width: 18 }}>{m.selected ? <CheckMark size={18} color={colors.text} /> : null}</View>
          </Pressable>
        ))}
      </View>
      <View style={[s.row, s.sep]}>
        <View style={{ flex: 1 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: space(2), flexWrap: "wrap" }}>
            <Text style={s.label} nativeID="shopify-money-label">Always confirm money moves</Text>
            {hr.recommended ? <Chip label="Recommended" tone="dim" /> : null}
          </View>
          <T kind="small" testID="shopify-money-hint">{hr.hint}</T>
        </View>
        <Toggle testID="shopify-money-switch" value={hr.value} disabled={store.approvalMode !== "full_auto" || busy === "money"} onValueChange={(v) => void patch("money", { confirmHighRisk: v })} label="Always confirm money moves" />
      </View>
      <ErrorText testID="shopify-mode-error">{err}</ErrorText>
    </Card>
  );
}

const s = themed(() => StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", gap: space(3), paddingVertical: space(3), minHeight: 52 },
  sep: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
  label: { color: colors.text, fontSize: size.read, lineHeight: 20, fontWeight: weight.medium, fontFamily: font.text, marginBottom: 1 },
}));
