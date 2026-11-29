// First run: "Setting up Vixi…" while the instance provisions (HANDOFF B5). Presence drives it; polling backs it up.
// At capacity the account is in line (instance.queue): an honest "You're in line" with the position and ETA instead.
import { Redirect, useRouter } from "expo-router";
import { useEffect, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import Animated, { FadeIn, useAnimatedStyle, useSharedValue, withTiming } from "react-native-reanimated";
import { Vixi } from "@/components/brand";
import { Button, CheckMark, IconTile, Stagger } from "@/components/ui";
import { hermes } from "@/lib/hermes";
import { queueLine } from "@/lib/instance";
import { askPushWhileQueued } from "@/lib/push";
import { refreshAll, refreshMe, setState, useStore } from "@/lib/store";
import { borderW, colors, radius, space, type, themed } from "@/theme";
import { DURATION, easeOut, motion, REDUCED_MOTION } from "@/lib/motion";
import { CONTINUE_AFTER_MS } from "@/lib/onboarding";

const STEPS = ["Reserving your space", "Starting Vixi", "Connecting securely"];

export default function Creating() {
  const router = useRouter();
  const signedIn = useStore((s) => s.signedIn);
  const status = useStore((s) => s.instance?.status ?? "provisioning");
  const name = useStore((s) => s.user?.name);
  const queue = useStore((s) => s.instance?.queue ?? null);
  const queued = !!queue && status !== "running";
  const [elapsed, setElapsed] = useState(0);
  const [notifyOn, setNotifyOn] = useState(false);

  // Wake answers 202 with the state (in line) or 200 (starting): either way the store gets it, no error to swallow.
  const wake = () => hermes.wake().then((s) => setState({ instance: s }), () => undefined);
  useEffect(() => {
    void wake();
    const t0 = Date.now();
    const tick = setInterval(() => setElapsed(Date.now() - t0), 500);
    const poll = setInterval(() => void refreshMe(), 2500);
    return () => { clearInterval(tick); clearInterval(poll); };
  }, []);
  // In line: a wake every 30 s keeps the place (people who leave are dropped after 10 min); ask for notifications once.
  useEffect(() => {
    if (!queued) return;
    void askPushWhileQueued().then(setNotifyOn);
    const t = setInterval(() => void wake(), 30_000);
    return () => clearInterval(t);
  }, [queued]);

  useEffect(() => {
    if (status === "running") {
      const t = setTimeout(() => { void refreshAll(); router.replace("/"); }, 900); // long enough for the "ready" crossfade before the fade into Home
      return () => clearTimeout(t);
    }
  }, [status]);

  const step = status === "running" ? 3 : status === "waking" ? 2 : elapsed > 6000 ? 1 : 0;
  const slow = elapsed > 90_000 && status !== "running" && !queued;
  const line = queued && queue ? queueLine(queue) : null;
  // One calm progress line (accent): it eases to each finished step; transform only.
  const progress = useSharedValue(0.08);
  useEffect(() => { const to = Math.max(0.08, (step + (step < STEPS.length ? 0.5 : 0)) / STEPS.length); progress.value = REDUCED_MOTION ? to : withTiming(to, { duration: DURATION.hero, easing: easeOut }); }, [step, progress]);
  const barStyle = useAnimatedStyle(() => ({ transform: [{ scaleX: progress.value }] }));
  if (!signedIn) return <Redirect href="/sign-in" />;

  const mascot = status === "running" ? "celebrate" : status === "error" ? "sleep" : queued ? "peek" : "build";

  return (
    <View style={styles.wrap} testID="creating-screen">
      <View style={styles.col}>
        <Animated.View entering={motion(FadeIn.duration(DURATION.slow).easing(easeOut))} style={{ alignItems: "center" }}>
          <Vixi pose={mascot} size={120} float={status !== "error"} />
          <Animated.Text key={status === "running" ? "ready" : queued ? "queued" : "setting"} entering={motion(FadeIn.duration(DURATION.slow).easing(easeOut))} style={[type.title2, { marginTop: space(6), textAlign: "center" }]} testID="creating-title" accessibilityRole="header" maxFontSizeMultiplier={1.3}>
            {status === "running" ? `Vixi is ready${name ? `, ${name.split(" ")[0]}` : ""}` : queued ? "You're in line" : "Setting up Vixi…"}
          </Animated.Text>
          <Text style={[type.body, { color: colors.textDim, marginTop: space(2), textAlign: "center" }]}>
            {queued ? "Vixi AI is busy right now. Your Vixi will be created as soon as a spot opens up." : "This takes about 30 seconds the first time."}
          </Text>
        </Animated.View>
        {line ? (
          <View style={styles.card} testID="creating-queue" accessibilityLiveRegion="polite">
            <View style={styles.step}>
              <IconTile icon="people-outline" size={32} />
              <Text style={[type.body, { flex: 1 }]}>{line.position}</Text>
              <Text style={[type.small, { fontVariant: ["tabular-nums"] }]}>{line.eta}</Text>
            </View>
            {notifyOn ? <Text style={[type.small, { marginTop: space(2) }]}>We'll send you a notification when it's ready.</Text> : null}
          </View>
        ) : (
          <View style={styles.card} accessibilityRole="progressbar" accessibilityValue={{ min: 0, max: STEPS.length, now: step }}>
            <View style={styles.track}><Animated.View style={[styles.bar, barStyle]} /></View>
            {STEPS.map((s, i) => (
              <Stagger key={s} i={i} style={styles.step}>
                <View style={styles.mark}>
                  {i < step ? <CheckMark size={18} /> : <View style={[styles.dot, i === step && { backgroundColor: colors.accent }]} />}
                </View>
                <Text style={[type.body, { color: i <= step ? colors.text : colors.textFaint }]}>{s}</Text>
              </Stagger>
            ))}
          </View>
        )}
        {/* The footer keeps its height, so nothing above jumps when a button arrives. */}
        <View style={styles.foot}>
          {status === "error" || slow ? (
            <>
              <Text style={[type.small, { textAlign: "center", marginBottom: space(3) }]}>{status === "error" ? "Something went wrong starting Vixi." : "This is taking longer than usual."}</Text>
              <Button title="Try again" kind="secondary" onPress={() => void wake().then(refreshMe)} />
            </>
          ) : null}
          {(elapsed > CONTINUE_AFTER_MS || queued) && status !== "running" ? (
            <Animated.View entering={motion(FadeIn.duration(DURATION.base).easing(easeOut))} style={{ marginTop: space(2) }}>
              <Button title={queued ? (notifyOn ? "Continue. We'll notify you when it's ready" : "Continue. Vixi starts as soon as a spot opens up") : "Continue. Vixi finishes setting up in the background"} kind="ghost" testID="creating-continue" onPress={() => router.replace("/")} />
            </Animated.View>
          ) : null}
        </View>
      </View>
    </View>
  );
}

const styles = themed(() => StyleSheet.create({
  wrap: { flex: 1, backgroundColor: colors.bg, alignItems: "center", justifyContent: "center", padding: space(6) },
  col: { width: "100%", maxWidth: 400 },
  card: { marginTop: space(8), backgroundColor: colors.surface, borderRadius: radius.lg, borderWidth: borderW, borderColor: colors.border, paddingHorizontal: space(4), paddingVertical: space(3) },
  track: { height: 3, borderRadius: radius.full, backgroundColor: colors.hover, overflow: "hidden", marginTop: space(1), marginBottom: space(2) },
  bar: { height: 3, width: "100%", borderRadius: radius.full, backgroundColor: colors.accent, transformOrigin: "left" },
  step: { flexDirection: "row", alignItems: "center", gap: space(3), minHeight: 44 },
  mark: { width: 20, height: 20, alignItems: "center", justifyContent: "center" },
  dot: { width: 8, height: 8, borderRadius: 4, backgroundColor: colors.borderStrong },
  foot: { minHeight: 112, marginTop: space(4), justifyContent: "flex-start" },
}));
