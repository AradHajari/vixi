// "2 running in background": a quiet chip above the composer while commands this chat started keep running on the
// computer (dev servers, long builds). Tap to see the commands. Read when the chat opens, whenever its run state changes
// (processes start and end inside a turn; the session.activity event moves run_state), every 20 s while one runs, else a
// slow 2 min safety net; only while the chat is on screen and the app is in front. Errors keep the last list.
import { Ionicons } from "@expo/vector-icons";
import type { BackgroundProcess } from "@hermes/client";
import { useFocusEffect } from "expo-router";
import { useCallback, useState } from "react";
import { AppState, StyleSheet, Text } from "react-native";
import Animated, { FadeIn, FadeOut } from "react-native-reanimated";
import { hermes } from "@/lib/hermes";
import { useStore } from "@/lib/store";
import { DURATION, motion } from "@/lib/motion";
import { tr, trn } from "@/i18n";
import { colors, font, height, radius, size, space, themed } from "@/theme";
import { CHROME_MAX_SCALE, Dot, hitSlopFor, Press, styles as ui } from "../ui";
import { fade } from "./anim";

const POLL_MS = 120_000;
const POLL_RUNNING_MS = 20_000;

/** The instance's background processes started by this chat. */
function useBackgroundProcesses(sessionId: string | null): BackgroundProcess[] {
  const [all, setAll] = useState<BackgroundProcess[]>([]);
  const runState = useStore((s) => {
    const row = sessionId ? s.sessions?.find((x) => x.id === sessionId) : undefined;
    return (row as { run_state?: string } | undefined)?.run_state ?? null;
  });
  const busy = !!sessionId && all.some((p) => p.sessionId === sessionId);
  useFocusEffect(useCallback(() => {
    if (!sessionId) return;
    let alive = true;
    let timer: ReturnType<typeof setInterval> | null = null;
    const load = () => { hermes.backgroundProcesses().then((l) => { if (alive) setAll(l); }, () => undefined); };
    const start = () => { if (timer) return; load(); timer = setInterval(load, busy ? POLL_RUNNING_MS : POLL_MS); };
    const stop = () => { if (timer) clearInterval(timer); timer = null; };
    if (AppState.currentState === "active") start();
    const sub = AppState.addEventListener("change", (s) => (s === "active" ? start() : stop()));
    return () => { alive = false; stop(); sub.remove(); };
  }, [sessionId, runState, busy]));
  return sessionId ? all.filter((p) => p.sessionId === sessionId) : [];
}

export function BackgroundChip({ sessionId }: { sessionId: string | null }) {
  const list = useBackgroundProcesses(sessionId);
  const [open, setOpen] = useState(false);
  if (!list.length) return null;
  return (
    <Animated.View entering={motion(FadeIn.duration(DURATION.base))} exiting={motion(FadeOut.duration(DURATION.fast))} style={styles.wrap} testID="background-chip">
      {/* The Chip look, drawn here because the chip carries a hint for screen readers. */}
      <Press onPress={() => setOpen((o) => !o)} hitSlop={hitSlopFor(height.chip)} style={[ui.chip, styles.chip]} expanded={open} accessibilityHint={tr("Shows what is running in the background")}>
        <Dot tone="accent" size={6} />
        <Text style={[ui.chipText, { color: colors.textDim }]} numberOfLines={1} maxFontSizeMultiplier={CHROME_MAX_SCALE}>{trn(list.length, "one:{n} running in background|other:{n} running in background")}</Text>
        <Ionicons name={open ? "chevron-up" : "chevron-down"} size={12} color={colors.textDim} style={{ opacity: 0.6 }} accessible={false} />
      </Press>
      {open ? (
        <Animated.View entering={fade(DURATION.base)} style={styles.list} testID="background-list">
          {list.map((p) => <Text key={p.id} style={styles.cmd} numberOfLines={1} selectable>{p.command}</Text>)}
        </Animated.View>
      ) : null}
    </Animated.View>
  );
}

const styles = themed(() => StyleSheet.create({
  wrap: { marginHorizontal: space(3), marginBottom: space(2), alignItems: "flex-start", gap: space(2) },
  chip: { backgroundColor: colors.hover },
  list: { alignSelf: "stretch", gap: space(1), padding: space(3), borderRadius: radius.md, backgroundColor: colors.hover },
  cmd: { fontFamily: font.mono, fontSize: size.caption, lineHeight: 16, color: colors.text },
}));
