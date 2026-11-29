// "What can I ask?": categorized prompts that start a chat. Categories whose permission is missing stay visible but disabled, with the reason.
import { Ionicons } from "@expo/vector-icons";
import { useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import type { ShopifyStore } from "@hermes/protocol";
import { ionIcon, launcherView } from "@/lib/shopify";
import Animated, { FadeIn } from "react-native-reanimated";
import { Glyph } from "@/components/Glyph";
import { Stagger } from "@/components/ui";
import { DURATION, easeOut, motion } from "@/lib/motion";
import { colors, space, themed, type } from "@/theme";
import { Card, CardHead, haptic } from "../work/ui";
import { IconBadge } from "./bits";

export function Launcher({ store, onPick }: { store: ShopifyStore | null; onPick: (prompt: string) => void }) {
  const cats = launcherView(store);
  const [open, setOpen] = useState<string | null>(cats[0]?.id ?? null);
  return (
    <View testID="shopify-launcher" style={{ gap: space(3) }}>
      {cats.map((c, n) => {
        const expanded = open === c.id && c.enabled;
        return (
          <Stagger key={c.id} i={n}>
            <Card style={{ padding: 0, opacity: c.enabled ? 1 : 0.6 }} testID={`shopify-cat-${c.id}`}>
              <Pressable accessibilityRole="button" accessibilityLabel={`${c.label}${c.enabled ? "" : ". Unavailable. " + c.reason}`}
                accessibilityState={{ expanded, disabled: !c.enabled }} disabled={!c.enabled} testID={`shopify-cat-toggle-${c.id}`}
                onPress={() => { haptic.tap(); setOpen(expanded ? null : c.id); }} style={s.head}>
                <CardHead leading={<IconBadge icon={ionIcon(c.icon) as never} />} title={c.label} subtitle={c.reason ? c.reason : `${c.prompts.length} ideas`}
                  right={<Ionicons name={!c.enabled ? "lock-closed-outline" : expanded ? "chevron-up" : "chevron-down"} size={16} color={colors.textFaint} />} />
              </Pressable>
              {expanded ? (
                <Animated.View entering={motion(FadeIn.duration(DURATION.base).easing(easeOut))} style={s.prompts}>
                  {c.prompts.map((p, i) => (
                    <Pressable key={p} testID={`shopify-prompt-${c.id}-${i}`} accessibilityRole="button" accessibilityLabel={`Ask: ${p}`} onPress={() => { haptic.tap(); onPick(p); }}
                      style={({ pressed }) => [s.prompt, i > 0 && s.sep, pressed && { backgroundColor: colors.hover }]}>
                      <Text style={[type.body, { flex: 1 }]}>{p}</Text>
                      <Glyph name="arrow" size={16} color={colors.textFaint} />
                    </Pressable>
                  ))}
                </Animated.View>
              ) : null}
            </Card>
          </Stagger>
        );
      })}
    </View>
  );
}

const s = themed(() => StyleSheet.create({
  head: { paddingHorizontal: space(4), paddingVertical: space(3), minHeight: 56, justifyContent: "center" },
  prompts: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border, paddingVertical: space(1) },
  prompt: { flexDirection: "row", alignItems: "center", gap: space(3), paddingHorizontal: space(4), paddingVertical: space(3), minHeight: 44 },
  sep: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
}));
