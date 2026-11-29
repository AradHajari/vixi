// A light, non-blocking confirmation ("Link copied · expires …"): a small pill near the bottom that fades out on its
// own. `toast(msg)` from anywhere; `<ToastHost />` is mounted once in the root layout. Screen readers hear it too.
import { Ionicons } from "@expo/vector-icons";
import { useEffect, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import Animated, { FadeOut, Keyframe } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { DURATION, easeIn, easeOut, motion } from "@/lib/motion";
import { colors, font, radius, shadow, size, space, themed, weight } from "@/theme";
import { announce, type IconName } from "./ui";

type Item = { id: number; text: string; icon: IconName };
let seq = 0;
const listeners = new Set<(t: Item) => void>();

export function toast(text: string, icon: IconName = "checkmark-circle") {
  announce(text);
  const item = { id: ++seq, text, icon };
  listeners.forEach((l) => l(item));
}

/** Arrives with an 8 px rise and a fade (`--ease-out`); leaves with a shorter fade. */
const RISE = new Keyframe({
  0: { opacity: 0, transform: [{ translateY: 8 }] },
  100: { opacity: 1, transform: [{ translateY: 0 }], easing: easeOut },
});

export function ToastHost() {
  const insets = useSafeAreaInsets();
  const [item, setItem] = useState<Item | null>(null);
  useEffect(() => {
    const l = (t: Item) => setItem(t);
    listeners.add(l);
    return () => { listeners.delete(l); };
  }, []);
  useEffect(() => {
    if (!item) return;
    const t = setTimeout(() => setItem((cur) => (cur?.id === item.id ? null : cur)), 2400);
    return () => clearTimeout(t);
  }, [item]);
  if (!item) return null;
  return (
    <Animated.View
      key={item.id}
      pointerEvents="none"
      entering={motion(RISE.duration(DURATION.base))}
      exiting={motion(FadeOut.duration(DURATION.fast).easing(easeIn))}
      style={[s.wrap, { bottom: insets.bottom + space(20) }]}
      accessibilityLiveRegion="polite"
      testID="toast"
    >
      <View style={s.pill}>
        <Ionicons name={item.icon} size={16} color={colors.fillFg} />
        <Text style={s.text} numberOfLines={2}>{item.text}</Text>
      </View>
    </Animated.View>
  );
}

const s = themed(() => StyleSheet.create({
  wrap: { position: "absolute", left: space(4), right: space(4), alignItems: "center" },
  pill: { flexDirection: "row", alignItems: "center", gap: space(2), maxWidth: 420, minHeight: 40, paddingVertical: 10, paddingHorizontal: space(4), borderRadius: radius.full, backgroundColor: colors.fill, ...(shadow.float as object) },
  text: { flexShrink: 1, fontSize: size.ui, lineHeight: 20, fontWeight: weight.medium, color: colors.fillFg, fontFamily: font.text },
}));
