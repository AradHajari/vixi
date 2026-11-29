// Vixi's pointer over a browser frame. Presentation only: it eases toward the positions the instance observed and
// pulses on observed clicks; it never sends input. `size` is the frame's on-screen box, so positions match the page.
import type { BrowserPointer } from "@hermes/client";
import { pointerFraction } from "@hermes/client";
import { useEffect, useRef } from "react";
import { StyleSheet, Text } from "react-native";
import Animated, { Easing, useAnimatedStyle, useSharedValue, withSequence, withTiming } from "react-native-reanimated";
import Svg, { Path } from "react-native-svg";
import { REDUCED_MOTION } from "@/lib/motion";
import { colors, font, radius, size as fs, themed, weight } from "@/theme";

const SILHOUETTE = "M3.6 3.1c-1.1-.4-2.1.6-1.7 1.7l6.5 19c.4 1.1 1.9 1.1 2.3 0l3.1-8.2 8.2-3.1c1.1-.4 1.1-1.9 0-2.3L3.6 3.1Z";
const MOVE_MS = 140;

export function BrowserCursor({ pointer, events, action, size }: {
  pointer: BrowserPointer | null; events: BrowserPointer[]; action: string; size: { width: number; height: number };
}) {
  const x = useSharedValue(size.width / 2);
  const y = useSharedValue(size.height / 2);
  const ripple = useSharedValue(0);
  const seen = useRef(new Set<number>());

  useEffect(() => {
    const go = (p: Pick<BrowserPointer, "x" | "y" | "w" | "h">) => {
      const f = pointerFraction(p);
      const ease = { duration: REDUCED_MOTION ? 0 : MOVE_MS, easing: Easing.out(Easing.cubic) };
      x.value = withTiming(f.x * size.width, ease);
      y.value = withTiming(f.y * size.height, ease);
    };
    if (pointer) go(pointer);
    for (const e of events) {
      if (e.kind !== "down" || seen.current.has(e.seq)) continue;
      seen.current.add(e.seq);
      if (seen.current.size > 128) seen.current.delete(seen.current.values().next().value!);
      go(e);
      if (!REDUCED_MOTION) ripple.value = withSequence(withTiming(1, { duration: 0 }), withTiming(0, { duration: 360, easing: Easing.out(Easing.cubic) }));
    }
  }, [pointer, events, size.width, size.height, x, y, ripple]);

  const place = useAnimatedStyle(() => ({ transform: [{ translateX: x.value - 3 }, { translateY: y.value - 3 }] }));
  const ring = useAnimatedStyle(() => ({ opacity: ripple.value * 0.65, transform: [{ scale: 0.55 + (1 - ripple.value) * 1.1 }] }));
  // Keep the label on screen: it flips to the left of the pointer near the right edge.
  const flip = pointer ? pointerFraction(pointer).x > 0.6 : false;

  return (
    <Animated.View pointerEvents="none" style={[styles.root, place]} testID="browser-cursor" accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <Animated.View style={[styles.ripple, ring]} />
      <Svg width={24} height={30} viewBox="0 0 24 30" fill="none">
        <Path d={SILHOUETTE} fill={colors.accent} stroke={colors.accent} strokeWidth={4} opacity={0.5} />
        <Path d={SILHOUETTE} fill="#101318" stroke="white" strokeWidth={1.8} strokeLinejoin="round" />
      </Svg>
      <Text style={[styles.label, flip && styles.labelLeft]} numberOfLines={1}>Vixi{action ? ` · ${action}` : ""}</Text>
    </Animated.View>
  );
}

const styles = themed(() => StyleSheet.create({
  root: { position: "absolute", left: 0, top: 0, zIndex: 10 },
  ripple: { position: "absolute", left: -8, top: -8, width: 28, height: 28, borderRadius: 14, backgroundColor: colors.accent },
  // Ink label in both themes (it sits on a web page, not on the app's surface).
  label: { position: "absolute", top: 22, left: 14, paddingHorizontal: 8, paddingVertical: 2, borderRadius: radius.full, overflow: "hidden", backgroundColor: "#0B0B10", color: "#FFFFFF", fontSize: fs.caption, lineHeight: 16, fontWeight: weight.medium, fontFamily: font.text },
  labelLeft: { left: undefined, right: 10 },
}));
