// Settings → Payments → "Payment preference" (docs/PAYMENTS.md "Payment routes"): the order Vixi offers ways to pay;
// the first available one is preselected on every payment card. Saved as Settings.paymentRoutes.
import { Ionicons } from "@expo/vector-icons";
import type { RouteKind } from "@hermes/client";
import { ROUTE_NAMES } from "@hermes/protocol";
import { StyleSheet, Text, View } from "react-native";
import Animated, { LinearTransition } from "react-native-reanimated";
import { DURATION, motion } from "@/lib/motion";
import { moveRoute } from "@/lib/payments";
import { colors, font, height, size, space, type, themed, weight } from "@/theme";
import { Card, IconButton, IconTile, SectionTitle } from "./ui";

const ICON: Record<RouteKind, keyof typeof Ionicons.glyphMap> = {
  network_token: "card-outline", merchant_api: "airplane-outline", merchant_account: "storefront-outline",
};

export function RoutePreference({ order, onChange }: { order: RouteKind[]; onChange: (next: RouteKind[]) => void }) {
  return (
    <View testID="route-preference">
      <SectionTitle>Payment preference</SectionTitle>
      <Card style={{ paddingVertical: 0 }}>
        {order.map((k, i) => {
          const n = ROUTE_NAMES[k];
          return (
            <Animated.View key={k} layout={motion(LinearTransition.duration(DURATION.base))} style={[styles.row, i > 0 && styles.divider]} testID={`route-pref-${i}`}
              accessible={false}>
              <Text style={styles.rank} maxFontSizeMultiplier={1.4}>{i + 1}</Text>
              <IconTile icon={ICON[k]} />
              <View style={{ flex: 1, minWidth: 0 }} accessible accessibilityLabel={`${i + 1}. ${n.title}. ${n.description}`}>
                <Text style={styles.title} testID={`route-pref-title-${k}`}>{n.title}</Text>
                <Text style={[type.small, { marginTop: 1 }]}>{n.description}</Text>
              </View>
              <View style={{ flexDirection: "row" }}>
                <IconButton icon="chevron-up" size={32} color={colors.text} onPress={() => onChange(moveRoute(order, k, -1))} disabled={i === 0}
                  label={`Move ${n.title} up`} testID={`route-up-${k}`} />
                <IconButton icon="chevron-down" size={32} color={colors.text} onPress={() => onChange(moveRoute(order, k, 1))} disabled={i === order.length - 1}
                  label={`Move ${n.title} down`} testID={`route-down-${k}`} />
              </View>
            </Animated.View>
          );
        })}
      </Card>
      <Text style={[type.small, { marginTop: space(2), paddingHorizontal: 4 }]}>When a merchant offers more than one way to pay, Vixi picks the first one that works. You can still switch on each payment.</Text>
    </View>
  );
}

const styles = themed(() => StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", gap: space(3), paddingVertical: 10, minHeight: height.row },
  divider: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
  rank: { width: 12, textAlign: "center", fontSize: size.label, fontWeight: weight.medium, color: colors.textFaint, fontFamily: font.text, fontVariant: ["tabular-nums"] },
  title: { fontSize: size.read, lineHeight: 20, fontWeight: weight.medium, letterSpacing: -0.1, color: colors.text, fontFamily: font.text },
}));
