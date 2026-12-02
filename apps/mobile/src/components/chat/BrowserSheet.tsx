// The browser's history as a bottom sheet (the live view is the docked pane, components/BrowserDock): which
// browser, the URL, the screenshot for the selected step, an animated cursor gliding to the click point (x/y from a
// 1280×800 viewport) or to the element's label, a typing bubble, and the action timeline (tap a step, or replay).
import { Ionicons } from "@expo/vector-icons";
import { browserFrames, browserLabel, describeTool, formatDuration, hostOf, maskIfSecret, type BrowserFrame, type ToolCall } from "@hermes/client";
import { useResolvedShots } from "../../lib/fileSource";
import { useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import Animated, { FadeIn, FadeOut, useAnimatedStyle, useSharedValue, withDelay, withSequence, withTiming } from "react-native-reanimated";
import Svg, { Path } from "react-native-svg";
import { DURATION, REDUCED_MOTION, motion } from "@/lib/motion";
import { borderW, colors, font, height, radius, size, space, themed, weight } from "@/theme";
import { CHROME_MAX_SCALE, ease, hitSlopFor, IconButton, IconTile, Press, Sheet, tap, styles as ui } from "../ui";
import { Shot } from "./Shot";
import { PageSkeleton } from "./ToolGroup";
import { toolIcon } from "./toolIcons";
import { sheetShowsPage } from "@/lib/browserPane";

const VW = 1280, VH = 800;
const GLIDE = 520;

export function BrowserSheet({ open, onClose, calls, focusId, live }: { open: boolean; onClose: () => void; calls: ToolCall[]; focusId?: string | null; live: boolean }) {
  const frames = useResolvedShots(useMemo(() => browserFrames(calls), [calls]), live);
  const [sel, setSel] = useState<number | null>(null);
  const [playing, setPlaying] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Opening from a tool card focuses that step; otherwise follow the newest step (live mode).
  useEffect(() => {
    if (!open) { setPlaying(false); return; }
    const i = focusId ? frames.findIndex((f) => f.callId === focusId) : -1;
    setSel(i >= 0 ? i : null);
  }, [open, focusId]);
  useEffect(() => {
    if (!playing) { if (timer.current) clearTimeout(timer.current); return; }
    const cur = sel ?? 0;
    if (cur >= frames.length - 1) { setPlaying(false); return; }
    timer.current = setTimeout(() => setSel(cur + 1), 1250);
    return () => { if (timer.current) clearTimeout(timer.current); };
  }, [playing, sel, frames.length]);

  const idx = sel ?? frames.length - 1;
  const frame = frames[idx];
  const following = sel === null;
  // Pictures only come from the live stream, which the sheet does not read: without any, show the steps and say so.
  const pictures = frames.filter((f) => f.image).length;
  const waiting = live && frame?.status === "running";
  const showPage = sheetShowsPage(pictures, waiting);
  // The sheet's one primary action (replay the steps), with where you are and "Latest" beside it. Drawn with the
  // Button look because the spoken labels differ from the titles.
  const footer = frame ? (
    <View style={styles.controls}>
      <Text style={styles.stepCount} maxFontSizeMultiplier={CHROME_MAX_SCALE}>Step {idx + 1} of {frames.length}</Text>
      <View style={{ flex: 1 }} />
      {pictures >= 2 && !following ? (
        <Press onPress={() => { setPlaying(false); setSel(null); }} hitSlop={hitSlopFor(height.md)} style={[ui.btn, ui.btnMd, { backgroundColor: colors.hover }]} accessibilityLabel="Go to latest" testID="browser-latest">
          <Text style={[ui.btnText, styles.ctrlText, { color: colors.text }]} maxFontSizeMultiplier={CHROME_MAX_SCALE}>Latest</Text>
        </Press>
      ) : null}
      {pictures >= 2 ? (
        <Press onPress={() => { if (playing) setPlaying(false); else { setSel(0); setPlaying(true); } }} hitSlop={hitSlopFor(height.md)} style={[ui.btn, ui.btnMd, ui.row, { backgroundColor: colors.fill }]} accessibilityLabel={playing ? "Pause replay" : "Replay"} testID="browser-replay">
          <Ionicons name={playing ? "pause" : "play"} size={14} color={colors.fillFg} style={{ marginRight: 6 }} />
          <Text style={[ui.btnText, styles.ctrlText, { color: colors.fillFg }]} maxFontSizeMultiplier={CHROME_MAX_SCALE}>{playing ? "Pause" : "Replay"}</Text>
        </Press>
      ) : null}
    </View>
  ) : undefined;
  return (
    <Sheet open={open} onClose={onClose} testID="browser-sheet" maxHeight="92%" padded={false} scroll={false} title={frame ? browserLabel(frame.action) : "Browser"} footer={footer}>
      {frame ? (
        <View>
          <View style={styles.head}>
            <IconTile icon={frame.action.where === "user" ? "laptop-outline" : "cloud-outline"} size={24} color={colors.textDim} />
            <Text style={styles.headSub} numberOfLines={1}>{frame.title ?? hostOf(frame.url) ?? "New tab"}</Text>
            <IconButton icon="close" label="Close browser view" onPress={onClose} size={32} testID="browser-close" />
          </View>
          {showPage ? (
          <View style={styles.frame}>
            <View style={styles.urlRow}>
              <View style={styles.url}>
                <Ionicons name="lock-closed" size={12} color={colors.textFaint} />
                <Text style={styles.urlText} numberOfLines={1}>
                  {hostOf(frame.url) ?? "about:blank"}<Text style={{ color: colors.textDim }}>{pathOf(frame.url)}</Text>
                </Text>
              </View>
            </View>
            <Viewport frame={frame} />
          </View>
          ) : <Text style={styles.closedNote} testID="browser-no-pictures">Vixi’s browser has closed. Pictures from this run weren’t kept.</Text>}
          <ScrollView keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" style={{ maxHeight: 260 }} contentContainerStyle={{ paddingHorizontal: space(3), paddingTop: space(2) }}>
            {frames.map((f, i) => <ActionRow key={f.callId} i={i} f={f} on={i === idx} past={i < idx} call={calls.find((c) => c.id === f.callId)} onPress={() => { tap(); setPlaying(false); setSel(i); }} />)}
          </ScrollView>
        </View>
      ) : (
        <View style={{ padding: space(8), alignItems: "center" }}><Text style={styles.headSub}>Vixi hasn’t used a browser in this chat yet.</Text></View>
      )}
    </Sheet>
  );
}

function pathOf(url?: string) {
  if (!url) return "";
  try { const u = new URL(url); const p = u.pathname + u.search; return p === "/" ? "" : p; } catch { return ""; }
}

function ActionRow({ i, f, on, past, call, onPress }: { i: number; f: BrowserFrame; on: boolean; past: boolean; call?: ToolCall; onPress: () => void }) {
  const d = describeTool(call?.name ?? "browser_other", call?.args, call?.preview);
  const target = f.target && (f.action.kind === "click" || f.action.kind === "select") ? f.target : d.target;
  const ms = call?.startedAt && call?.endedAt ? call.endedAt - call.startedAt : null;
  return (
    <Pressable onPress={onPress} testID={`browser-step-${i}`} style={({ pressed }) => [styles.act, (on || pressed) && styles.actOn]} accessibilityRole="button" accessibilityState={{ selected: on }} accessibilityLabel={`${d.done} ${target ?? ""}`}>
      <IconTile icon={toolIcon(d.icon)} size={24} color={on ? colors.text : colors.textDim} />
      <Text style={[styles.actText, on && styles.actTextOn, !on && !past && { color: colors.textDim }]} numberOfLines={1}>
        {f.status === "running" ? d.running : d.done}{target ? <Text style={styles.actTarget}>{` ${target}`}</Text> : null}
      </Text>
      {f.status === "running" ? <ActivityIndicator size="small" color={colors.textDim} style={{ transform: [{ scale: 0.65 }] }} />
        : ms ? <Text style={styles.actDur}>{formatDuration(ms)}</Text> : null}
    </Pressable>
  );
}

/** Screenshot + the cursor / label pill / typing bubble for one step. */
function Viewport({ frame }: { frame: BrowserFrame }) {
  const [w, setW] = useState(0);
  const h = (w * VH) / VW;
  const a = frame.action;
  const hasXY = a.x !== undefined && a.y !== undefined;
  const pointer = a.kind === "click" || a.kind === "type" || a.kind === "select" || a.kind === "press";
  // Target: exact x/y when known, otherwise the label pill's spot (upper middle).
  const tx = hasXY ? (a.x! / VW) * w : w * 0.5;
  const ty = hasXY ? (a.y! / VH) * h : h * 0.42;
  const cx = useSharedValue(w * 0.62);
  const cy = useSharedValue(h * 0.7);
  const ripple = useSharedValue(0);
  useEffect(() => {
    if (!w || !pointer) return;
    if (REDUCED_MOTION) { cx.value = tx; cy.value = ty; return; }
    cx.value = withTiming(tx, { duration: GLIDE, easing: ease });
    cy.value = withTiming(ty, { duration: GLIDE, easing: ease });
    ripple.value = 0;
    if (a.kind === "click" || a.kind === "select") ripple.value = withDelay(GLIDE, withSequence(withTiming(1, { duration: 400 }), withTiming(0, { duration: 0 })));
  }, [frame.callId, w]);
  const cursor = useAnimatedStyle(() => ({ transform: [{ translateX: cx.value - 3 }, { translateY: cy.value - 2.5 }] }));
  const ring = useAnimatedStyle(() => ({ opacity: ripple.value ? 1 - ripple.value : 0, transform: [{ translateX: cx.value - 18 }, { translateY: cy.value - 18 }, { scale: 0.3 + ripple.value * 0.9 }] }));
  const typed = a.kind === "type" && a.text !== undefined ? maskIfSecret(a.text) : a.kind === "press" ? a.key : undefined;
  return (
    <View style={styles.viewport} onLayout={(e) => setW(e.nativeEvent.layout.width)} testID="browser-viewport">
      {frame.image ? (
        <Animated.View key={frame.image.slice(-40)} entering={motion(FadeIn.duration(DURATION.slow))} exiting={motion(FadeOut.duration(DURATION.base))} style={StyleSheet.absoluteFill}>
          <Shot uri={frame.image} style={StyleSheet.absoluteFill} />
        </Animated.View>
      ) : <PageSkeleton />}
      {frame.status === "running" && (a.kind === "open" || a.kind === "navigate") ? <LoadBar /> : null}
      {pointer && !hasXY && frame.target ? (
        <Animated.View key={`t${frame.callId}`} entering={motion(FadeIn.duration(DURATION.base))} style={[styles.center, { top: ty - 36 }]} pointerEvents="none">
          <View style={styles.targetPill}><Text style={styles.targetText} numberOfLines={1}>{frame.target}</Text></View>
        </Animated.View>
      ) : null}
      {pointer && w ? (
        <>
          <Animated.View pointerEvents="none" style={[styles.ripple, ring]} />
          <Animated.View pointerEvents="none" style={[styles.cursor, cursor]}>
            <Svg width={22} height={24} viewBox="0 0 22 24">
              <Path d="M3 2.5 L3 19.5 L7.4 15.4 L10.4 21.6 L13.4 20.3 L10.4 14.2 L16.4 14.2 Z" fill="#0B0B10" stroke="#FFFFFF" strokeWidth={1.6} strokeLinejoin="round" />
            </Svg>
          </Animated.View>
        </>
      ) : null}
      {typed ? (
        <Animated.View key={`k${frame.callId}`} entering={motion(FadeIn.delay(GLIDE).duration(DURATION.base))} style={[styles.center, { bottom: 12 }]} pointerEvents="none">
          <View style={styles.typing}>
            <Ionicons name="keypad-outline" size={12} color={colors.fillFg} />
            <Text style={styles.typingText} numberOfLines={1}>{typed}</Text>
          </View>
        </Animated.View>
      ) : null}
      {a.kind === "scroll" ? (
        <Animated.View key={`s${frame.callId}`} entering={motion(FadeIn.duration(DURATION.base))} style={styles.scrollHint}>
          <Ionicons name={a.direction === "up" ? "arrow-up" : "arrow-down"} size={14} color={colors.fillFg} />
        </Animated.View>
      ) : null}
    </View>
  );
}

function LoadBar() {
  const p = useSharedValue(0);
  useEffect(() => { p.value = withTiming(0.85, { duration: 2400, easing: ease }); }, []);
  const st = useAnimatedStyle(() => ({ transform: [{ scaleX: p.value }] }));
  return <Animated.View style={[styles.load, st]} />;
}

const styles = themed(() => StyleSheet.create({
  head: { flexDirection: "row", alignItems: "center", gap: space(2), paddingLeft: space(5), paddingRight: space(3), marginTop: -space(2), paddingBottom: space(2) },
  headSub: { flex: 1, fontSize: size.label, lineHeight: 18, color: colors.textDim, fontFamily: font.text },
  closedNote: { marginHorizontal: space(5), paddingVertical: space(3), fontSize: size.ui, lineHeight: 20, color: colors.textDim, fontFamily: font.text },
  // The page: a radius-12 hairline frame, a quiet address row, the picture.
  frame: { marginHorizontal: space(4), borderRadius: radius.field, overflow: "hidden", borderWidth: borderW, borderColor: colors.hairline, backgroundColor: colors.surface2 },
  urlRow: { flexDirection: "row", alignItems: "center", minHeight: height.lg, paddingHorizontal: space(2) },
  url: { flex: 1, flexDirection: "row", alignItems: "center", gap: 6, height: height.sm, borderRadius: radius.sm, paddingHorizontal: 10, backgroundColor: colors.hover },
  urlText: { flex: 1, fontSize: size.label, color: colors.text, fontFamily: font.text },
  viewport: { width: "100%", aspectRatio: VW / VH, backgroundColor: colors.bg, overflow: "hidden" },
  load: { position: "absolute", top: 0, left: 0, right: 0, height: 2, backgroundColor: colors.accent, transformOrigin: "left" },
  cursor: { position: "absolute", left: 0, top: 0 },
  ripple: { position: "absolute", left: 0, top: 0, width: 36, height: 36, borderRadius: 18, borderWidth: 2, borderColor: colors.accent, backgroundColor: colors.accentSoft },
  center: { position: "absolute", left: 0, right: 0, alignItems: "center" },
  targetPill: { maxWidth: "80%", paddingHorizontal: 10, height: height.sm, borderRadius: radius.full, justifyContent: "center", backgroundColor: colors.fill },
  targetText: { fontSize: size.caption, color: colors.fillFg, fontWeight: weight.medium, fontFamily: font.text },
  typing: { flexDirection: "row", alignItems: "center", gap: 6, maxWidth: "80%", height: height.sm, paddingHorizontal: space(3), borderRadius: radius.full, backgroundColor: colors.fill },
  typingText: { fontSize: size.label, color: colors.fillFg, fontFamily: font.text, fontWeight: weight.medium },
  scrollHint: { position: "absolute", right: 10, top: "42%", width: height.sm, height: height.sm, borderRadius: radius.full, backgroundColor: colors.fill, alignItems: "center", justifyContent: "center" },
  controls: { flexDirection: "row", alignItems: "center", gap: space(2) },
  stepCount: { fontSize: size.label, color: colors.textDim, fontFamily: font.text, fontVariant: ["tabular-nums"] },
  ctrlText: { fontSize: size.ui },
  // Steps: 44 high, a 24 px tile, the picked one on the soft fill.
  act: { flexDirection: "row", alignItems: "center", gap: space(3), minHeight: height.lg, paddingHorizontal: space(2), borderRadius: radius.sm },
  actOn: { backgroundColor: colors.hover },
  actText: { flex: 1, fontSize: size.ui, lineHeight: 20, color: colors.text, fontFamily: font.text },
  actTextOn: { fontWeight: weight.medium },
  actTarget: { color: colors.textDim, fontWeight: weight.regular },
  actDur: { fontSize: size.caption, color: colors.textDim, fontFamily: font.text, fontVariant: ["tabular-nums"] },
}));
