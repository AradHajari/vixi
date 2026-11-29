// The status line above Vixi's answer (docs/design/SYSTEM.md): while it works, ONE live line with the current step in
// muted text and a soft light passing over the words (the web's `.vx-sheen`); when it finishes, one quiet neutral line
// ("Done · 12 s") with a check that draws once. Nothing here is green: only failures are coloured, by the thread.
// The label crossfades when it changes.
import { Ionicons } from "@expo/vector-icons";
import { useEffect, useState } from "react";
import { StyleSheet, Text, View, type LayoutChangeEvent } from "react-native";
import Animated, { cancelAnimation, Easing, FadeIn, FadeOut, useAnimatedStyle, useSharedValue, withRepeat, withTiming } from "react-native-reanimated";
import { REDUCED_MOTION, motion } from "@/lib/motion";
import { colors, font, themed } from "@/theme";
import { CheckMark } from "../ui";
import { useScreenFocused } from "@/lib/screenFocus";

/** Width of the coloured band; each half carries one prism colour. */
const BAND = 64;

export function Shimmer({ text, testID }: { text: string; testID?: string }) {
  const [w, setW] = useState(0);
  const x = useSharedValue(0);
  const on = useScreenFocused();
  useEffect(() => {
    if (REDUCED_MOTION || !w || !on) return;
    x.value = 0;
    x.value = withRepeat(withTiming(1, { duration: 2200, easing: Easing.linear }), -1, false);
    return () => cancelAnimation(x);
  }, [w, x, on]);
  const travel = w + BAND * 2;
  // The window slides across; the copies inside slide back by the same amount, so their letters stay on the base text.
  const win = useAnimatedStyle(() => ({ transform: [{ translateX: -BAND + x.value * travel }] }));
  const a = useAnimatedStyle(() => ({ transform: [{ translateX: BAND - x.value * travel }] }));
  const b = useAnimatedStyle(() => ({ transform: [{ translateX: BAND / 2 - x.value * travel }] }));
  const onLayout = (e: LayoutChangeEvent) => { const nw = Math.ceil(e.nativeEvent.layout.width); setW((o) => (Math.abs(o - nw) > 1 ? nw : o)); };
  return (
    <View style={styles.wrap} testID={testID} accessibilityLiveRegion="polite" accessibilityLabel={text}>
      <Animated.Text key={text} entering={motion(FadeIn.duration(220))} exiting={motion(FadeOut.duration(160))} style={styles.text} numberOfLines={1} onLayout={onLayout}>{text}</Animated.Text>
      {!REDUCED_MOTION && w ? (
        <Animated.View pointerEvents="none" style={[styles.band, win]} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
          <View style={[styles.half, { left: 0 }]}>
            <Animated.Text style={[styles.text, styles.copy, { width: w, color: colors.text, opacity: 0.55 }, a]} numberOfLines={1}>{text}</Animated.Text>
          </View>
          <View style={[styles.half, { left: BAND / 2 }]}>
            <Animated.Text style={[styles.text, styles.copy, { width: w, color: colors.text }, b]} numberOfLines={1}>{text}</Animated.Text>
          </View>
        </Animated.View>
      ) : null}
    </View>
  );
}

/** The finished-turn line: a quiet neutral "Done" with a drawn check (`muted` = Stopped / Didn't finish, no check). */
export function DoneLine({ label, tone = "success", detail }: { label: string; tone?: "success" | "muted"; detail?: string | null }) {
  return (
    <View style={styles.done}>
      {tone === "success" ? <CheckMark size={14} color={colors.textDim} stroke={2.4} /> : <Ionicons name="stop-circle-outline" size={14} color={colors.textDim} />}
      <Text style={styles.text} numberOfLines={1}>
        {label}{detail ? <Text style={{ color: colors.textFaint, fontWeight: "400" }}>{` · ${detail}`}</Text> : null}
      </Text>
    </View>
  );
}

const styles = themed(() => StyleSheet.create({
  wrap: { alignSelf: "flex-start", overflow: "hidden", minHeight: 20, justifyContent: "center", maxWidth: "100%" },
  text: { fontSize: 13, lineHeight: 18, color: colors.textDim, fontFamily: font.text, fontWeight: "500" },
  band: { position: "absolute", top: 0, bottom: 0, left: 0, width: BAND, flexDirection: "row" },
  half: { position: "absolute", top: 0, bottom: 0, width: BAND / 2, overflow: "hidden", justifyContent: "center" },
  copy: { position: "absolute", left: 0 },
  done: { flexDirection: "row", alignItems: "center", gap: 6 },
}));
