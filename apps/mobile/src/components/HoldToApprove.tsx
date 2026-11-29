// The approving control: a 1 s physical hold, then biometrics (SPEC §3, §8). Voice can never trigger it. Drawn as the
// ink primary button (docs/design/SYSTEM.md): the hold sweeps a lighter (dark theme: darker) shade across it, left to right.
import { Ionicons } from "@expo/vector-icons";
import { haptics } from "@/lib/haptics";
import { useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import Animated, { cancelAnimation, Easing, ReduceMotion, runOnJS, useAnimatedStyle, useSharedValue, withSpring, withTiming } from "react-native-reanimated";
import { REDUCED_MOTION, SPRING } from "@/lib/motion";
import { confirmWithBiometrics } from "@/lib/biometric";
import { colors, font, height, isDark, radius, size, space, themed, weight } from "@/theme";
import { CheckMark, CHROME_MAX_SCALE } from "./ui";

export const HOLD_MS = 1000;

/**
 * `biometric` = run the OS biometric check here before `onApproved`. Pass `biometric={false}` with `verifiesInside`
 * when `onApproved` itself unlocks a biometric-bound key (payments): the button then says "Confirm it's you…" while
 * it runs, and shows the fingerprint icon.
 */
export function HoldToApprove({ label = "Hold to approve", prompt, biometric = true, verifiesInside = false, onApproved, testID, disabled, compact = false, phaseLabels }: {
  label?: string; prompt: string; biometric?: boolean; verifiesInside?: boolean; onApproved: () => Promise<void> | void; testID?: string; disabled?: boolean;
  /** 36 px tall like `Button size="md"`, for a card footer beside a secondary button (the hit area stays 44). */
  compact?: boolean;
  /** Words for the busy / done phases when the action is not an approval (live cards: "Waiting for Vixi…", "Done"). */
  phaseLabels?: { busy?: string; done?: string };
}) {
  const p = useSharedValue(0);
  const [phase, setPhase] = useState<"idle" | "holding" | "auth" | "busy" | "done">("idle");
  const [msg, setMsg] = useState<string | null>(null);

  const completed = async () => {
    if (biometric) {
      haptics.commit(); // the hold is done; Face ID is next
      setPhase("auth");
      const r = await confirmWithBiometrics(prompt);
      if (!r.ok) {
        haptics.warn();
        setMsg(r.message);
        setPhase("idle");
        p.value = withTiming(0, { duration: 250 });
        return;
      }
    }
    setPhase("busy");
    try {
      await onApproved();
      haptics.success();
      setPhase("done");
    } catch (e) {
      haptics.warn();
      setMsg(e instanceof Error ? e.message : "Approval failed");
      setPhase("idle");
      p.value = withTiming(0, { duration: 250 });
    }
  };

  const fill = useAnimatedStyle(() => ({ width: `${p.value * 100}%` }));
  // The button gives a little under your thumb while you hold (an iOS-like spring), and springs back on release.
  const squeeze = useSharedValue(1);
  const press = useAnimatedStyle(() => ({ transform: [{ scale: squeeze.value }] }));
  const busy = phase === "auth" || phase === "busy" || phase === "done";
  return (
    <View>
      <Animated.View style={press}>
      <Pressable
        testID={testID}
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityHint="Press and hold for one second, then confirm it's you. With VoiceOver, double-tap and hold."
        accessibilityState={{ disabled: !!(disabled || busy), busy }}
        disabled={disabled || busy}
        hitSlop={compact ? { top: 4, bottom: 4 } : undefined}
        onPressIn={() => {
          if (!REDUCED_MOTION) squeeze.value = withSpring(0.975, SPRING.press);
          setMsg(null);
          setPhase("holding");
          haptics.send();
          p.value = withTiming(1, { duration: HOLD_MS, easing: Easing.linear, reduceMotion: ReduceMotion.Never }, (fin) => { if (fin) runOnJS(completed)(); });
        }}
        onPressOut={() => {
          if (!REDUCED_MOTION) squeeze.value = withSpring(1, SPRING.press);
          if (p.value < 1) {
            cancelAnimation(p);
            p.value = withTiming(0, { duration: 200 });
            setPhase((ph) => (ph === "holding" ? "idle" : ph));
          }
        }}
        style={[styles.wrap, compact && styles.compact, (disabled || busy) && { opacity: phase === "done" ? 1 : 0.7 }]}
      >
        <Animated.View style={[styles.fill, fill]} />
        <View style={styles.content}>
          {phase === "done" ? <CheckMark size={18} color={colors.fillFg} /> : <Ionicons name={biometric || verifiesInside ? "finger-print" : "hand-left"} size={18} color={colors.fillFg} />}
          <Text style={[styles.text, compact && { fontSize: size.ui }]} numberOfLines={2} maxFontSizeMultiplier={CHROME_MAX_SCALE}>
            {phase === "done" ? (phaseLabels?.done ?? "Approved") : phase === "auth" || (phase === "busy" && verifiesInside) ? "Confirm it's you…" : phase === "busy" ? (phaseLabels?.busy ?? "Approving…") : phase === "holding" ? "Keep holding…" : label}
          </Text>
        </View>
      </Pressable>
      </Animated.View>
      {msg ? <Text style={styles.msg} testID={testID ? `${testID}-msg` : undefined}>{msg}</Text> : null}
    </View>
  );
}

const styles = themed(() => StyleSheet.create({
  wrap: { minHeight: height.lg, borderRadius: radius.field, backgroundColor: colors.fill, overflow: "hidden", justifyContent: "center" },
  compact: { minHeight: height.md, borderRadius: radius.md },
  // The sweep: a lighter veil over ink in light, a darker one over the soft fill in dark.
  fill: { position: "absolute", left: 0, top: 0, bottom: 0, backgroundColor: isDark ? "rgba(0,0,0,0.14)" : "rgba(255,255,255,0.22)" },
  content: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: space(2), paddingHorizontal: space(4), paddingVertical: 6 },
  text: { color: colors.fillFg, fontWeight: weight.semibold, fontSize: size.read, letterSpacing: -0.1, fontFamily: font.text, flexShrink: 1, textAlign: "center" },
  msg: { color: colors.warnText, fontSize: size.label, lineHeight: 18, marginTop: space(2), textAlign: "center", fontFamily: font.text },
}));
