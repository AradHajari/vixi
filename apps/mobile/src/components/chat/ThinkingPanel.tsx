// All of a turn's thinking in one quiet line at the top (the same pattern as the folded steps): "Thinking…" while the
// model thinks (open, live), "Thought" once it stops (folded); a tap overrides either. The body is muted text behind a
// left hairline, with a maximum height; it follows the newest words unless the user scrolls up.
import { thoughtPreview } from "@hermes/client";
import { type ComponentRef, memo, useEffect, useRef, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text } from "react-native";
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from "react-native-reanimated";
import { DURATION, easeOut, REDUCED_MOTION } from "@/lib/motion";
import { borderW, colors, font, height, size, space, themed, weight } from "@/theme";
import { Glyph } from "../Glyph";
import { tap } from "../ui";
import { fade } from "./anim";

export const ThinkingPanel = memo(function ThinkingPanel({ text, live }: { text: string; live: boolean }) {
  const [chosen, setChosen] = useState<boolean | null>(null);
  const open = chosen ?? live;
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  const follow = useRef(true);
  const first = thoughtPreview(text, 140);
  const turn = useSharedValue(open ? 1 : 0);
  useEffect(() => { turn.value = REDUCED_MOTION ? (open ? 1 : 0) : withTiming(open ? 1 : 0, { duration: DURATION.base, easing: easeOut }); }, [open, turn]);
  const chev = useAnimatedStyle(() => ({ transform: [{ rotate: `${turn.value * 90}deg` }] }));
  return (
    <Animated.View style={styles.wrap} testID="thought">
      <Pressable onPress={() => { tap(); setChosen(!open); }} style={({ pressed }) => [styles.head, pressed && { opacity: 0.6 }]} accessibilityRole="button" accessibilityState={{ expanded: open }} accessibilityLabel={open ? "Hide thinking" : "Show thinking"} hitSlop={8}>
        <Text style={styles.label} maxFontSizeMultiplier={1.4}>{live ? "Thinking…" : "Thought"}</Text>
        <Animated.View style={chev}><Glyph name="chevron" size={12} color={colors.textFaint} stroke={2.2} /></Animated.View>
        {!open && first ? <Text style={styles.peek} numberOfLines={1}>{first}</Text> : null}
      </Pressable>
      {open ? (
        <Animated.View entering={fade(DURATION.base)}>
          <ScrollView
            ref={scroll} style={styles.body} nestedScrollEnabled testID="thought-body"
            onContentSizeChange={() => { if (follow.current) scroll.current?.scrollToEnd({ animated: false }); }}
            onScroll={(e) => { const n = e.nativeEvent; follow.current = n.contentSize.height - n.layoutMeasurement.height - n.contentOffset.y < 24; }}
            scrollEventThrottle={32}
          >
            <Text style={styles.text}>{text}</Text>
          </ScrollView>
        </Animated.View>
      ) : null}
    </Animated.View>
  );
});

const styles = themed(() => StyleSheet.create({
  wrap: { marginBottom: space(2) },
  head: { flexDirection: "row", alignItems: "center", gap: space(1), minHeight: height.sm },
  label: { color: colors.textDim, fontFamily: font.text, fontSize: size.label, lineHeight: 18, fontWeight: weight.medium },
  peek: { flex: 1, marginLeft: space(1), color: colors.textFaint, fontFamily: font.text, fontSize: size.label, lineHeight: 18 },
  body: { maxHeight: 200, marginTop: space(1), marginBottom: space(1), paddingLeft: space(3), borderLeftWidth: borderW, borderLeftColor: colors.border },
  text: { color: colors.textDim, fontFamily: font.text, fontSize: size.ui, lineHeight: 20 },
}));
