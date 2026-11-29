// Vixi AI brand pieces for the app (docs/brand/BRAND.md, LOGO.md): the logo (same paths as the website's
// components/brand/logo.tsx), Vixi the mascot (whole uncropped body, gentle float), the soft prism glow from the
// landing demos (`dm-glow-soft`) and the animated wordmark used on sign-in. The logo is the colour logo: letters and
// the four squares in ink (white in dark theme), the 8-point star always red, as the web logo's tone "color".
import { useEffect } from "react";
import { StyleSheet, View, type ImageSourcePropType, type StyleProp, type ViewStyle } from "react-native";
import Animated, {
  cancelAnimation, Easing, FadeIn, FadeOut, interpolate, type SharedValue, useAnimatedStyle, useSharedValue,
  withDelay, withRepeat, withSequence, withSpring, withTiming,
} from "react-native-reanimated";
import Svg, { Defs, LinearGradient, Path, RadialGradient, Rect, Stop, Circle } from "react-native-svg";
import { REDUCED_MOTION, motion } from "@/lib/motion";
import { TAVIX_MARK_PATH, TAVIX_MARK_SIZE, TAVIX_RED, TAVIX_SQUARES_PATH, TAVIX_STAR_PATH, TAVIX_WORDMARK_WIDTH, TAVIX_X_OFFSET } from "@/components/logoPaths";
import type { OrbState } from "@/lib/turns";
import { colors, isDark } from "@/theme";
import { useScreenFocused } from "@/lib/screenFocus";

/* ---------- logo ---------- */

/** Wordmark VIXI on the website's 416-unit grid (src/components/logoPaths.ts, generated from docs/brand/tools/build_logo.py):
 *  V and I, the X symbol, then the final I. */
const LETTERS = [
  "M0 4L116 4L252 326.6L388 4L504 4L332 412L172 412Z",
  "M568 4L672 4L672 412L568 412Z",
  "M1216 4L1320 4L1320 412L1216 412Z",
];
const X_OFFSET = TAVIX_X_OFFSET;
const GRID = TAVIX_MARK_SIZE;
/** Wordmark width in units where the cap height is 100 (the sizing convention used below). */
const WORDMARK_W = (TAVIX_WORDMARK_WIDTH * 100) / GRID;

export type LogoTone = "color" | "mono";

/** The X symbol's shapes on the 416 grid: squares in `color`, the star red ("color") or everything in `color` ("mono",
 *  only where one colour is required). */
function SymbolShapes({ color, tone, transform }: { color: string; tone: LogoTone; transform?: string }) {
  if (tone === "mono") return <Path d={TAVIX_MARK_PATH} transform={transform} fill={color} fillRule="evenodd" />;
  return (
    <>
      <Path d={TAVIX_SQUARES_PATH} transform={transform} fill={color} />
      <Path d={TAVIX_STAR_PATH} transform={transform} fill={TAVIX_RED} />
    </>
  );
}

/** The Vixi AI X symbol. `size` = height in px. Squares ink on light, white on dark; the star red. */
export function TavixMark({ size = 24, color = colors.ink, tone = "color" }: { size?: number; color?: string; tone?: LogoTone }) {
  return (
    <Svg width={size} height={size} viewBox={`0 0 ${GRID} ${GRID}`} accessibilityLabel="Vixi AI">
      <SymbolShapes color={color} tone={tone} />
    </Svg>
  );
}

/** The full VIXI wordmark. `size` = height in px (min 12). Letters and squares in `color`, the star red. */
export function TavixLogo({ size = 18, color = colors.ink, tone = "color" }: { size?: number; color?: string; tone?: LogoTone }) {
  return (
    <Svg width={(size * WORDMARK_W) / 100} height={size} viewBox={`0 0 ${TAVIX_WORDMARK_WIDTH} ${GRID}`} accessibilityLabel="Vixi AI">
      {LETTERS.map((d) => <Path key={d} d={d} fill={color} fillRule="evenodd" />)}
      <SymbolShapes color={color} tone={tone} transform={`translate(${X_OFFSET} 0)`} />
    </Svg>
  );
}

const EASE = Easing.bezier(0.2, 0.8, 0.2, 1);

/**
 * The wordmark building itself: V, I, X, I rise in one after another, the X symbol turns into place, its prism window
 * catches the light once, and a prism hairline draws underneath. It settles on the colour logo (red star).
 */
export function TavixIntro({ size = 30, color = colors.ink, delay = 0, line = true }: { size?: number; color?: string; delay?: number; line?: boolean }) {
  const w = (size * WORDMARK_W) / 100;
  const s = size / GRID;
  const t = useSharedValue(REDUCED_MOTION ? 1 : 0);
  useEffect(() => {
    if (REDUCED_MOTION) return;
    t.value = withDelay(delay, withTiming(1, { duration: 1500, easing: Easing.linear }));
  }, []);
  return (
    <View style={{ width: w, height: size + (line ? 14 : 0) }} accessible focusable={false} accessibilityRole="image" accessibilityLabel="Vixi AI">
      {LETTERS.map((d, i) => <IntroLetter key={d} d={d} i={i} t={t} w={w} size={size} color={color} />)}
      <IntroX t={t} left={X_OFFSET * s} size={size} color={color} />
      {line ? <IntroLine t={t} width={w} top={size + 12} /> : null}
    </View>
  );
}

/** Progress (0..1) of a segment [a, b] of the 1.5 s intro timeline. */
function seg(v: number, a: number, b: number) {
  "worklet";
  return Math.min(1, Math.max(0, (v - a) / (b - a)));
}
function ease(x: number) {
  "worklet";
  return 1 - Math.pow(1 - x, 3);
}

function IntroLetter({ d, i, t, w, size, color }: { d: string; i: number; t: SharedValue<number>; w: number; size: number; color: string }) {
  const style = useAnimatedStyle(() => {
    const p = ease(seg(t.value, 0.04 + i * 0.07, 0.34 + i * 0.07));
    return { opacity: p, transform: [{ translateY: (1 - p) * size * 0.35 }] };
  });
  return (
    <Animated.View style={[StyleSheet.absoluteFill, { width: w, height: size }, style]}>
      <Svg width={w} height={size} viewBox={`0 0 ${TAVIX_WORDMARK_WIDTH} ${GRID}`}><Path d={d} fill={color} fillRule="evenodd" /></Svg>
    </Animated.View>
  );
}

function IntroX({ t, left, size, color }: { t: SharedValue<number>; left: number; size: number; color: string }) {
  const mark = useAnimatedStyle(() => {
    const p = seg(t.value, 0.3, 0.72);
    const e = 1 - Math.pow(1 - p, 4);
    return { opacity: Math.min(1, p * 2.2), transform: [{ rotate: `${(1 - e) * -90}deg` }, { scale: 0.55 + 0.45 * e }] };
  });
  // The prism window glints once (a spectrum diamond behind the cut-out), then the logo is plain again.
  const glint = useAnimatedStyle(() => {
    const p = seg(t.value, 0.66, 1);
    return { opacity: Math.sin(p * Math.PI) * 0.95 };
  });
  return (
    <View style={{ position: "absolute", left, top: 0, width: size, height: size }}>
      <Animated.View style={[StyleSheet.absoluteFill, glint]}>
        <Svg width={size} height={size} viewBox="0 0 100 100">
          <Defs>
            <LinearGradient id="glint" x1="0" y1="0" x2="1" y2="1">
              {colors.prism.map((c, i) => <Stop key={c} offset={i / 3} stopColor={c} />)}
            </LinearGradient>
          </Defs>
          <Path d="M50 36 64 50 50 64 36 50Z" fill="url(#glint)" />
        </Svg>
      </Animated.View>
      <Animated.View style={[{ width: size, height: size }, mark]}>
        <Svg width={size} height={size} viewBox={`0 0 ${GRID} ${GRID}`}><SymbolShapes color={color} tone="color" /></Svg>
      </Animated.View>
    </View>
  );
}

function IntroLine({ t, width, top }: { t: SharedValue<number>; width: number; top: number }) {
  const style = useAnimatedStyle(() => {
    const p = ease(seg(t.value, 0.55, 1));
    return { opacity: interpolate(p, [0, 0.2, 1], [0, 0.9, 0.75]), transform: [{ scaleX: p }] };
  });
  return (
    <Animated.View style={[{ position: "absolute", top, left: width * 0.2, width: width * 0.6, height: 2 }, style]}>
      <PrismBar width={width * 0.6} height={2} />
    </Animated.View>
  );
}

/** A 1–2 px prism hairline (the only place the spectrum is drawn as a line). */
export function PrismBar({ width, height = 2 }: { width: number; height?: number }) {
  return (
    <Svg width={width} height={height}>
      <Defs>
        <LinearGradient id="prismbar" x1="0" y1="0" x2="1" y2="0">
          {[
            <Stop key="a" offset="0" stopColor={colors.prism[0]} stopOpacity={0} />,
            ...colors.prism.map((c, i) => <Stop key={c} offset={0.12 + (i / 3) * 0.76} stopColor={c} />),
            <Stop key="z" offset="1" stopColor={colors.prism[3]} stopOpacity={0} />,
          ]}
        </LinearGradient>
      </Defs>
      <Rect width={width} height={height} rx={height / 2} fill="url(#prismbar)" />
    </Svg>
  );
}

/** An indeterminate prism progress track (the web app's `app-prism-track`). */
export function PrismTrack({ width = 120 }: { width?: number }) {
  const x = useSharedValue(0);
  const on = useScreenFocused();
  useEffect(() => {
    if (REDUCED_MOTION || !on) return;
    x.value = withRepeat(withTiming(1, { duration: 1400, easing: Easing.inOut(Easing.cubic) }), -1, false);
    return () => cancelAnimation(x);
  }, [on]);
  const style = useAnimatedStyle(() => ({ transform: [{ translateX: (x.value * 1.6 - 0.6) * width }] }));
  return (
    <View style={{ width, height: 2, borderRadius: 1, overflow: "hidden", backgroundColor: colors.line }}>
      <Animated.View style={[{ width: width * 0.6, height: 2 }, style]}><PrismBar width={width * 0.6} /></Animated.View>
    </View>
  );
}

/* ---------- Vixi ---------- */

export const MASCOT = {
  wave: require("../../assets/mascot/wave.webp"),
  hello2: require("../../assets/mascot/hello2.webp"),
  morning: require("../../assets/mascot/morning.webp"),
  music: require("../../assets/mascot/music.webp"),
  voice: require("../../assets/mascot/voice.webp"),
  idea: require("../../assets/mascot/idea.webp"),
  chat: require("../../assets/mascot/chat.webp"),
  approve: require("../../assets/mascot/approve.webp"),
  peek: require("../../assets/mascot/peek.webp"),
  build: require("../../assets/mascot/build.webp"),
  celebrate: require("../../assets/mascot/celebrate.webp"),
  sleep: require("../../assets/mascot/sleep.webp"),
} satisfies Record<string, ImageSourcePropType>;
export type Pose = keyof typeof MASCOT;

/** Dark-theme art: the same poses with light hands and feet, so they don't vanish on the dark background. */
export const MASCOT_DARK: Record<Pose, ImageSourcePropType> = {
  wave: require("../../assets/mascot-dark/wave.webp"),
  hello2: require("../../assets/mascot-dark/hello2.webp"),
  morning: require("../../assets/mascot-dark/morning.webp"),
  music: require("../../assets/mascot-dark/music.webp"),
  voice: require("../../assets/mascot-dark/voice.webp"),
  idea: require("../../assets/mascot-dark/idea.webp"),
  chat: require("../../assets/mascot-dark/chat.webp"),
  approve: require("../../assets/mascot-dark/approve.webp"),
  peek: require("../../assets/mascot-dark/peek.webp"),
  build: require("../../assets/mascot-dark/build.webp"),
  celebrate: require("../../assets/mascot-dark/celebrate.webp"),
  sleep: require("../../assets/mascot-dark/sleep.webp"),
};

/**
 * The pose's art for the current app theme. `isDark` is theme.ts's live binding; the root layout remounts the UI
 * when the appearance changes, so every Vixi re-reads it then.
 */
export const mascotFor = (pose: Pose): ImageSourcePropType => (isDark ? MASCOT_DARK : MASCOT)[pose];

/** Vixi, the whole prism body (never cropped or put in a circle). `float` = the 3.5 px / 6 s idle float. */
export function Vixi({ pose = "hello2", size = 96, float = false, style }: { pose?: Pose; size?: number; float?: boolean; style?: StyleProp<ViewStyle> }) {
  const y = useSharedValue(0);
  const on = useScreenFocused();
  useEffect(() => {
    if (!float || REDUCED_MOTION || !on) return;
    y.value = withRepeat(withTiming(1, { duration: 3000, easing: Easing.inOut(Easing.sin) }), -1, true);
    return () => cancelAnimation(y);
  }, [float, on]);
  const fl = useAnimatedStyle(() => ({ transform: [{ translateY: -3.5 * y.value }] }));
  return (
    <Animated.View style={[{ width: size, height: size }, fl, style]} accessibilityIgnoresInvertColors>
      <Animated.Image key={`${pose}:${isDark ? "d" : "l"}`} source={mascotFor(pose)} entering={motion(FadeIn.duration(260))} exiting={motion(FadeOut.duration(180))}
        style={[StyleSheet.absoluteFill, { width: size, height: size }]} resizeMode="contain" />
    </Animated.View>
  );
}

/** The calm halo behind Vixi: one soft iris-tinted haze (no rainbow blobs), like the web's `.prism-glow`. */
export function PrismGlow({ size, style }: { size: number; style?: StyleProp<ViewStyle> }) {
  return (
    <View pointerEvents="none" style={[{ width: size, height: size }, style]}>
      <Svg width={size} height={size} viewBox="0 0 100 100">
        <Defs>
          <RadialGradient id="vixi-haze" cx="50%" cy="50%" r="50%">
            <Stop offset="0" stopColor={colors.iris} stopOpacity={isDark ? 0.22 : 0.16} />
            <Stop offset="0.6" stopColor={colors.iris} stopOpacity={isDark ? 0.08 : 0.06} />
            <Stop offset="1" stopColor={colors.iris} stopOpacity={0} />
          </RadialGradient>
        </Defs>
        <Circle cx={50} cy={50} r={50} fill="url(#vixi-haze)" />
      </Svg>
    </View>
  );
}

/* ---------- Vixi's face on Home (replaces the old orb) ---------- */

const POSE_FOR: Record<OrbState, Pose> = {
  idle: "hello2", listening: "music", thinking: "idea", speaking: "chat", done: "approve", error: "peek",
};

/**
 * Vixi with a living prism glow. The glow breathes when idle, follows your voice level while listening, turns while
 * Vixi thinks, pulses with each spoken word, and Vixi's pose changes with the state. `pose` overrides the state's pose.
 */
export function TutiFace({ state, size = 150, level, beat = 0, pose, testID }: {
  state: OrbState; size?: number; level?: SharedValue<number>; beat?: number; pose?: Pose; testID?: string;
}) {
  const breathe = useSharedValue(0);
  const spin = useSharedValue(0);
  const pulse = useSharedValue(0);
  const shake = useSharedValue(0);
  const pop = useSharedValue(1);
  const zero = useSharedValue(0);
  const lvl = level ?? zero;

  const on = useScreenFocused();
  useEffect(() => {
    if (REDUCED_MOTION) return;
    cancelAnimation(breathe);
    if (!on) return; // covered by another screen: rest (the loop ran every frame for nobody)
    breathe.value = withRepeat(withTiming(1, { duration: state === "thinking" ? 2400 : state === "listening" ? 1800 : 4000, easing: Easing.inOut(Easing.sin) }), -1, true);
  }, [state, on]);
  useEffect(() => {
    if (REDUCED_MOTION) return;
    cancelAnimation(spin);
    spin.value = 0;
    // Calm: the glow only breathes, it no longer turns.
    if (state === "done") pop.value = withSequence(withTiming(1.07, { duration: 160, easing: EASE }), withSpring(1, { damping: 9 }));
    if (state === "error") {
      shake.value = withSequence(withTiming(-1, { duration: 50 }), withTiming(1, { duration: 70 }), withTiming(-0.6, { duration: 70 }), withTiming(0, { duration: 60 }));
    }
  }, [state]);

  useEffect(() => {
    if (!beat || REDUCED_MOTION) return;
    pulse.value = withSequence(withTiming(1, { duration: 90 }), withTiming(0, { duration: 260 }));
  }, [beat]);

  const glow = useAnimatedStyle(() => {
    const base = state === "thinking" ? 0.8 : state === "listening" ? 0.75 : 0.6;
    return {
      opacity: base + breathe.value * 0.3,
      transform: [
        { rotate: `${spin.value * 360}deg` },
        { scale: 1 + breathe.value * 0.04 + lvl.value * 0.2 + pulse.value * 0.05 },
      ],
    };
  });
  const body = useAnimatedStyle(() => ({
    transform: [{ translateX: shake.value * 8 }, { scale: pop.value * (1 + lvl.value * 0.04 + pulse.value * 0.02) }],
  }));

  return (
    <View style={{ width: size, height: size, alignItems: "center", justifyContent: "center" }} testID={testID} accessibilityLabel={`Vixi, ${state}`}>
      <Animated.View style={[StyleSheet.absoluteFill, glow]}>
        <PrismGlow size={size} />
      </Animated.View>
      <Animated.View style={body}>
        <Vixi pose={pose ?? POSE_FOR[state]} size={size * 0.78} float />
      </Animated.View>
    </View>
  );
}

