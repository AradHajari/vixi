// `commit_graph`: one lane per branch (react-native-svg), oldest commit at the top, straight lines inside a lane and
// curves only where a branch forks or merges. The merge commit that doesn't exist yet is hollow, its edges dashed,
// and it shimmers (opacity only; still under reduced motion). Collapsed cards show the latest commits.
import type { UiCommit } from "@hermes/protocol";
import { useEffect, useMemo } from "react";
import { PixelRatio, StyleSheet, Text, View } from "react-native";
import Animated, { cancelAnimation, Easing, useAnimatedStyle, useSharedValue, withRepeat, withTiming } from "react-native-reanimated";
import Svg, { Circle, Path } from "react-native-svg";
import { REDUCED_MOTION } from "@/lib/motion";
import { colors, font, size, space, themed, weight } from "@/theme";
import { CHROME_MAX_SCALE, speak } from "../../ui";
import { COMPACT_ITEMS, commitLayout, type GraphDot } from "./logic";
import { branchColor, useCard } from "./scope";
import { lt } from "./strings";
import { useScreenFocused } from "@/lib/screenFocus";

const laneColor = branchColor;

export function CommitGraph({ branches, commits }: { branches: { name: string }[]; commits: UiCommit[] }) {
  const { compact } = useCard();
  const keep = COMPACT_ITEMS + 2;
  const shown = compact && commits.length > keep ? commits.slice(-keep) : commits;
  const cut = commits.length - shown.length;
  // Rows grow with Dynamic Type (up to the chrome cap) so the messages never clip.
  const rowH = Math.round(28 * Math.min(Math.max(PixelRatio.getFontScale(), 1), CHROME_MAX_SCALE));
  const g = useMemo(() => commitLayout(shown, { rowH, laneW: 14, pad: 9 }), [shown, rowH]);
  const ids = useMemo(() => new Set(shown.map((c) => c.id)), [shown]);
  // Commits whose parent is above the fold get a stub from the top so their lane doesn't float.
  const stubs = shown.map((c, i) => ((c.parents ?? []).some((p) => !ids.has(p)) ? { lane: c.branch, d: `M${g.dots[i]!.x} 0V${g.dots[i]!.y}` } : null)).filter(Boolean) as { lane: number; d: string }[];
  const solid = g.edges.filter((e) => !e.dashed);
  const dashed = g.edges.filter((e) => e.dashed);
  const pendingDots = g.dots.filter((d) => d.pending);
  return (
    <View style={{ gap: space(2) }}>
      <View style={s.legend}>
        {branches.map((b, i) => (
          <View key={i} style={s.legendItem}>
            <View style={[s.legendDot, { backgroundColor: laneColor(i) }]} />
            <Text style={s.legendText} numberOfLines={1} maxFontSizeMultiplier={CHROME_MAX_SCALE}>{b.name}</Text>
          </View>
        ))}
      </View>
      {cut ? <Text style={s.cut}>{lt("more", { n: cut })}</Text> : null}
      <View style={{ position: "relative" }}>
        <Svg width={g.width} height={g.height} style={StyleSheet.absoluteFill} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
          {stubs.map((st, i) => <Path key={`s${i}`} d={st.d} stroke={laneColor(st.lane)} strokeWidth={2} strokeOpacity={0.5} fill="none" />)}
          {solid.map((e, i) => <Path key={i} d={e.d} stroke={laneColor(e.lane)} strokeWidth={2} fill="none" strokeLinecap="round" />)}
          {g.dots.filter((d) => !d.pending).map((d) => <Circle key={d.id} cx={d.x} cy={d.y} r={4.5} fill={laneColor(d.lane)} stroke={colors.surface} strokeWidth={1.5} />)}
        </Svg>
        {dashed.length || pendingDots.length ? <Pending width={g.width} height={g.height} edges={dashed} dots={pendingDots} /> : null}
        {shown.map((c, i) => (
          <View key={c.id} style={[s.row, { height: rowH, paddingLeft: g.width + space(2) }]} accessible
            accessibilityLabel={speak(c.message, branches[c.branch]?.name, c.pending ? lt("pendingMerge") : c.id)}>
            <Text style={[s.msg, c.pending && s.msgPending]} numberOfLines={1} maxFontSizeMultiplier={CHROME_MAX_SCALE}>{c.message}</Text>
            <Text style={s.sha} numberOfLines={1} maxFontSizeMultiplier={CHROME_MAX_SCALE}>{c.pending ? "" : c.id.slice(0, 7)}</Text>
          </View>
        ))}
      </View>
    </View>
  );
}

function Pending({ width, height, edges, dots }: { width: number; height: number; edges: { d: string; lane: number }[]; dots: GraphDot[] }) {
  const o = useSharedValue(1);
  const on = useScreenFocused();
  useEffect(() => {
    if (REDUCED_MOTION || !on) return;
    o.value = withRepeat(withTiming(0.35, { duration: 900, easing: Easing.inOut(Easing.quad) }), -1, true);
    return () => cancelAnimation(o);
  }, [o, on]);
  const st = useAnimatedStyle(() => ({ opacity: o.value }));
  return (
    <Animated.View style={[StyleSheet.absoluteFill, st]} pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <Svg width={width} height={height}>
        {edges.map((e, i) => <Path key={i} d={e.d} stroke={laneColor(e.lane)} strokeWidth={2} strokeDasharray="3 3" fill="none" strokeLinecap="round" />)}
        {dots.map((d) => <Circle key={d.id} cx={d.x} cy={d.y} r={4.5} fill={colors.surface} stroke={laneColor(d.lane)} strokeWidth={2} strokeDasharray="2 2" />)}
      </Svg>
    </Animated.View>
  );
}

const s = themed(() => StyleSheet.create({
  legend: { flexDirection: "row", flexWrap: "wrap", gap: space(3) },
  legendItem: { flexDirection: "row", alignItems: "center", gap: 6, maxWidth: "48%" },
  legendDot: { width: 8, height: 8, borderRadius: 4 },
  legendText: { fontSize: size.caption, fontWeight: weight.medium, color: colors.text, fontFamily: font.mono },
  cut: { fontSize: size.caption, color: colors.textDim, fontFamily: font.text },
  row: { flexDirection: "row", alignItems: "center", gap: space(2) },
  msg: { flex: 1, fontSize: size.ui, color: colors.text, fontFamily: font.text },
  msgPending: { color: colors.textDim, fontStyle: "italic" },
  sha: { fontSize: size.caption, color: colors.textFaint, fontFamily: font.mono },
}));
