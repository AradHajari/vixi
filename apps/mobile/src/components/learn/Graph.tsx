// Interactive ```graph blocks in chat (contract §4): SVG from the shared render model (@hermes/client/edu buildGraph),
// pan + pinch (react-native-gesture-handler), sliders, tap for coordinates, reset, and a full-screen view.
// ```chart fences (and chart data in a ```graph fence) draw as data charts (Chart.tsx).
// Bad JSON or expressions fall back to the code block with an inline error; an unclosed fence shows a skeleton.
import { Ionicons } from "@expo/vector-icons";
import { buildGraph, nearestPoint, parseVisual, toWorld, formatNumber, type ChartOptions, type View as GView } from "@hermes/client/edu";
import type { GraphSpec } from "@hermes/protocol";
import { memo, useMemo, useRef, useState } from "react";
import { Modal, Platform, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View, type LayoutChangeEvent } from "react-native";
import { Gesture, GestureDetector, GestureHandlerRootView } from "react-native-gesture-handler";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Svg, { Circle, G, Line, Path, Rect, Text as SvgText } from "react-native-svg";
import { gestureView, sliderFraction, sliderLabel, sliderValue } from "@/lib/learn/graphUi";
import { lt } from "@/lib/learn/strings";
import { borderW, colors, radius, space, themed, type } from "@/theme";
import { tap } from "../ui";
import { Chart } from "./Chart";

/** The merged pie slice and the chart normaliser's notes in the device language. */
const CHART_TEXT: ChartOptions = {
  otherLabel: lt("chartOther"),
  say: ({ code, ...vars }) => lt(`chartWarn_${code}`, vars as Record<string, string | number>),
};

const mono = Platform.select({ ios: "Menlo", android: "monospace", default: "monospace" });

/** A ```graph or ```chart fence from a reply. `complete`: the closing fence arrived (else, while streaming, a skeleton). */
export const GraphBlock = memo(function GraphBlock({ body, lang = "graph", complete }: { body: string; lang?: string; complete: boolean }) {
  const parsed = useMemo(() => (complete ? parseVisual(lang, body, CHART_TEXT) : null), [body, lang, complete]);
  if (!parsed) {
    const chart = lang === "chart";
    return (
      <View style={g.skeleton} testID={chart ? "chart-skeleton" : "graph-skeleton"} accessibilityLabel={chart ? lt("chartDrawing") : lt("graphDrawing")}>
        <Ionicons name={chart ? "bar-chart-outline" : "analytics-outline"} size={22} color={colors.textFaint} />
        <Text style={type.small}>{chart ? lt("chartDrawing") : lt("graphDrawing")}</Text>
      </View>
    );
  }
  if (!parsed.ok) {
    return (
      <View testID="graph-error">
        <ScrollView horizontal style={g.code} contentContainerStyle={{ padding: space(3) }} showsHorizontalScrollIndicator={false}>
          <Text style={g.codeText} selectable>{body}</Text>
        </ScrollView>
        <Text style={g.errText}>{lt((parsed.kind ?? (lang === "chart" ? "chart" : "graph")) === "chart" ? "chartError" : "graphError", { error: parsed.error })}</Text>
      </View>
    );
  }
  if (parsed.kind === "chart") return <Chart spec={parsed.spec} warnings={parsed.warnings} />;
  return <InteractiveGraph spec={parsed.spec} />;
});

interface Hit { sx: number; sy: number; label: string; snapped: boolean }

function useGraphState(spec: GraphSpec) {
  const [sliders, setSliders] = useState<Record<string, number>>(() => Object.fromEntries((spec.sliders ?? []).map((s) => [s.name, s.value])));
  const [view, setView] = useState<GView | null>(null);
  const [hit, setHit] = useState<Hit | null>(null);
  return { sliders, setSliders, view, setView, hit, setHit };
}
type GraphState = ReturnType<typeof useGraphState>;

export function InteractiveGraph({ spec }: { spec: GraphSpec }) {
  const st = useGraphState(spec);
  const [full, setFull] = useState(false);
  return (
    <View style={g.card} testID="graph">
      <Toolbar title={spec.title} onReset={st.view ? () => { tap(); st.setView(null); st.setHit(null); } : undefined} onExpand={() => { tap(); setFull(true); }} />
      <Plot spec={spec} st={st} height={220} inline />
      <Sliders spec={spec} st={st} />
      <Modal visible={full} animationType="slide" onRequestClose={() => setFull(false)} presentationStyle="fullScreen">
        {/* A Modal is its own native root: gestures inside need their own handler root (Android). */}
        <GestureHandlerRootView style={{ flex: 1 }}><FullScreen spec={spec} st={st} onClose={() => setFull(false)} /></GestureHandlerRootView>
      </Modal>
    </View>
  );
}

function FullScreen({ spec, st, onClose }: { spec: GraphSpec; st: GraphState; onClose: () => void }) {
  const insets = useSafeAreaInsets();
  const { height } = useWindowDimensions();
  return (
    <View style={[g.full, { paddingTop: insets.top + 4, paddingBottom: insets.bottom + space(3) }]} testID="graph-full">
      <View style={g.fullBar}>
        <Pressable onPress={onClose} hitSlop={12} accessibilityLabel={lt("graphClose")} testID="graph-close"><Ionicons name="close" size={24} color={colors.text} /></Pressable>
        <Text style={[type.heading, { flex: 1, marginLeft: space(2) }]} numberOfLines={1}>{spec.title ?? lt("graphTitle")}</Text>
        {st.view ? <Pressable onPress={() => { tap(); st.setView(null); st.setHit(null); }} hitSlop={8} accessibilityLabel={lt("graphReset")}><Ionicons name="scan-outline" size={22} color={colors.textDim} /></Pressable> : null}
      </View>
      <View style={{ paddingHorizontal: space(3) }}>
        <Plot spec={spec} st={st} height={Math.max(260, Math.round(height * 0.55))} />
        <Text style={[type.small, { marginTop: space(2), textAlign: "center" }]}>Drag to move · pinch to zoom · tap a curve for coordinates</Text>
        <Sliders spec={spec} st={st} />
      </View>
    </View>
  );
}

function Toolbar({ title, onReset, onExpand }: { title?: string; onReset?: () => void; onExpand: () => void }) {
  return (
    <View style={g.bar}>
      <Ionicons name="analytics-outline" size={16} color={colors.textDim} />
      <Text style={[type.small, { flex: 1, color: colors.text, fontWeight: "600" }]} numberOfLines={1}>{title ?? lt("graphTitle")}</Text>
      {onReset ? <Pressable onPress={onReset} hitSlop={8} accessibilityLabel={lt("graphReset")} testID="graph-reset" style={g.barBtn}><Ionicons name="scan-outline" size={18} color={colors.textDim} /></Pressable> : null}
      <Pressable onPress={onExpand} hitSlop={8} accessibilityLabel={lt("fullScreen")} testID="graph-expand" style={g.barBtn}><Ionicons name="expand-outline" size={18} color={colors.textDim} /></Pressable>
    </View>
  );
}

function Plot({ spec, st, height, inline }: { spec: GraphSpec; st: GraphState; height: number; inline?: boolean }) {
  const [width, setWidth] = useState(0);
  const onLayout = (e: LayoutChangeEvent) => setWidth(Math.round(e.nativeEvent.layout.width));
  const model = useMemo(() => (width ? buildGraph(spec, { width, height, sliders: st.sliders, view: st.view ?? undefined }) : null), [spec, width, height, st.sliders, st.view]);
  const modelRef = useRef(model);
  modelRef.current = model;
  // Gesture accumulation from the view at gesture start (no drift over a long drag).
  const gs = useRef({ start: null as GView | null, dx: 0, dy: 0, scale: 1, fx: 0, fy: 0, active: 0 });
  const apply = () => {
    const m = modelRef.current, s = gs.current;
    if (!m || !s.start) return;
    st.setView(gestureView(s.start, m.width, m.height, s));
  };
  const begin = () => { const s = gs.current; if (s.active++ === 0 && modelRef.current) Object.assign(s, { start: modelRef.current.view, dx: 0, dy: 0, scale: 1 }); st.setHit(null); };
  const end = () => { const s = gs.current; s.active = Math.max(0, s.active - 1); if (!s.active) s.start = null; };
  const pan = Gesture.Pan().runOnJS(true).maxPointers(2)
    .onStart(begin).onUpdate((e) => { gs.current.dx = e.translationX; gs.current.dy = e.translationY; apply(); }).onFinalize(end);
  if (inline) pan.activeOffsetX([-12, 12]).failOffsetY([-14, 14]);
  const pinch = Gesture.Pinch().runOnJS(true)
    .onStart((e) => { begin(); gs.current.fx = e.focalX; gs.current.fy = e.focalY; })
    .onUpdate((e) => { gs.current.scale = e.scale; apply(); }).onFinalize(end);
  const tapG = Gesture.Tap().runOnJS(true).maxDistance(8).onEnd((e) => {
    const m = modelRef.current;
    if (!m) return;
    const near = nearestPoint(m, e.x, e.y, 22);
    if (near) st.setHit({ sx: near.sx, sy: near.sy, label: near.label, snapped: true });
    else { const w = toWorld(m.view, m.width, m.height, e.x, e.y); st.setHit({ sx: e.x, sy: e.y, label: `(${formatNumber(w.x)}, ${formatNumber(w.y)})`, snapped: false }); }
  });
  const gesture = Gesture.Exclusive(Gesture.Simultaneous(pan, pinch), tapG);

  return (
    <View onLayout={onLayout} style={{ height, borderRadius: radius.md, overflow: "hidden", backgroundColor: colors.surface }}>
      {model ? (
        <GestureDetector gesture={gesture}>
          <View collapsable={false} accessible accessibilityLabel={`${lt("graphTitle")}: ${spec.title ?? spec.items.map((i) => ("expr" in i ? i.expr : i.kind)).join(", ")}`} testID="graph-canvas">
            <Svg width={model.width} height={model.height}>
              <Rect x={0} y={0} width={model.width} height={model.height} fill={colors.surface} />
              {model.grid ? <Path d={model.gridPath} stroke={colors.border} strokeWidth={1} /> : null}
              {model.axes ? (
                <G>
                  <Line x1={0} y1={model.axisX} x2={model.width} y2={model.axisX} stroke={colors.borderStrong} strokeWidth={model.axisXInView ? 1.25 : 0} />
                  <Line x1={model.axisY} y1={0} x2={model.axisY} y2={model.height} stroke={colors.borderStrong} strokeWidth={model.axisYInView ? 1.25 : 0} />
                  {model.xTicks.values.map((v, i) => v === 0 ? null : (
                    <SvgText key={`x${i}`} x={model.xTicks.screen[i]} y={Math.min(model.height - 4, Math.max(12, model.axisX + 13))} fontSize={12} fill={colors.textDim} textAnchor="middle">{model.xTicks.labels[i]!.replace(/^-/, "−")}</SvgText>
                  ))}
                  {model.yTicks.values.map((v, i) => v === 0 ? null : (
                    <SvgText key={`y${i}`} x={Math.min(model.width - 4, Math.max(4, model.axisY + 5))} y={model.yTicks.screen[i]! + 3.5} fontSize={12} fill={colors.textDim} textAnchor={model.axisY + 5 > model.width - 30 ? "end" : "start"}>{model.yTicks.labels[i]!.replace(/^-/, "−")}</SvgText>
                  ))}
                </G>
              ) : null}
              {model.items.map((it, i) => (
                <G key={i}>
                  {it.fill && it.kind === "ineq" ? <Path d={it.fill} fill={it.color} fillOpacity={0.14} /> : null}
                  {it.paths.map((d, j) => <Path key={j} d={d} stroke={it.color} strokeWidth={2.5} fill="none" strokeLinecap="round" strokeLinejoin="round" strokeDasharray={it.dashed ? "6 5" : undefined} />)}
                  {it.fill && it.kind === "vector" ? <Path d={it.fill} fill={it.color} /> : null}
                  {it.kind === "point" ? it.points?.map((p, j) => (
                    <G key={`p${j}`}>
                      <Circle cx={p.sx} cy={p.sy} r={4.5} fill={it.color} />
                      {it.label ? <SvgText x={p.sx + 7} y={p.sy - 7} fontSize={12} fill={colors.text}>{it.label}</SvgText> : null}
                    </G>
                  )) : null}
                </G>
              ))}
              {st.hit ? (
                <G>
                  <Circle cx={st.hit.sx} cy={st.hit.sy} r={st.hit.snapped ? 5 : 3} fill={st.hit.snapped ? colors.text : colors.textDim} stroke={colors.surface} strokeWidth={2} />
                </G>
              ) : null}
            </Svg>
          </View>
        </GestureDetector>
      ) : null}
      {model?.items.some((i) => i.error) ? (
        <Text style={g.itemErr} numberOfLines={2}>{model.items.find((i) => i.error)!.error}</Text>
      ) : null}
      {st.hit ? (
        <View style={g.coords} pointerEvents="none"><Text style={g.coordsText} testID="graph-coords">{st.hit.label}</Text></View>
      ) : null}
      {model ? <Legend items={model.items} /> : null}
    </View>
  );
}

function Legend({ items }: { items: Array<{ label?: string; color: string }> }) {
  const labelled = items.filter((i) => i.label);
  if (!labelled.length) return null;
  return (
    <View style={g.legend} pointerEvents="none">
      {labelled.slice(0, 4).map((it, i) => (
        <View key={i} style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
          <View style={{ width: 10, height: 3, borderRadius: 2, backgroundColor: it.color }} />
          <Text style={{ color: colors.textDim, fontSize: 12 }} numberOfLines={1}>{it.label}</Text>
        </View>
      ))}
    </View>
  );
}

function Sliders({ spec, st }: { spec: GraphSpec; st: GraphState }) {
  if (!spec.sliders?.length) return null;
  return (
    <View style={{ marginTop: space(2), gap: space(1) }}>
      {spec.sliders.map((s) => (
        <Slider key={s.name} name={s.name} min={s.min} max={s.max} step={s.step} value={st.sliders[s.name] ?? s.value}
          onChange={(v) => st.setSliders((cur) => (cur[s.name] === v ? cur : { ...cur, [s.name]: v }))} />
      ))}
    </View>
  );
}

/** A slider track with a draggable thumb (tap anywhere on the track to jump). */
export function Slider({ name, min, max, step, value, onChange }: { name: string; min: number; max: number; step?: number; value: number; onChange: (v: number) => void }) {
  const [w, setW] = useState(0);
  const wRef = useRef(0);
  wRef.current = w;
  const set = (x: number) => { if (wRef.current) onChange(sliderValue(x / wRef.current, min, max, step)); };
  const drag = Gesture.Pan().runOnJS(true).activeOffsetX([-4, 4]).failOffsetY([-12, 12])
    .onBegin((e) => set(e.x)).onUpdate((e) => set(e.x));
  const press = Gesture.Tap().runOnJS(true).onEnd((e) => set(e.x));
  const f = sliderFraction(value, min, max);
  const bump = (dir: 1 | -1) => { tap(); onChange(sliderValue(sliderFraction(value + dir * (step ?? (max - min) / 20), min, max), min, max, step)); };
  return (
    <View style={g.slider} testID={`graph-slider-${name}`}>
      <Text style={g.sliderName}>{name}</Text>
      <GestureDetector gesture={Gesture.Exclusive(drag, press)}>
        <View style={g.track} onLayout={(e) => setW(e.nativeEvent.layout.width)} collapsable={false}
          accessible accessibilityRole="adjustable" accessibilityLabel={lt("slider", { name })} accessibilityValue={{ text: sliderLabel(value, step) }}
          accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
          onAccessibilityAction={(e) => bump(e.nativeEvent.actionName === "increment" ? 1 : -1)}>
          <View style={g.rail} />
          <View style={[g.fill, { width: `${f * 100}%` }]} />
          <View style={[g.thumb, { left: Math.max(0, f * w - 11) }]} />
        </View>
      </GestureDetector>
      <Text style={g.sliderValue} testID={`graph-slider-${name}-value`}>{sliderLabel(value, step)}</Text>
    </View>
  );
}

const g = themed(() => StyleSheet.create({
  card: { marginBottom: space(3), padding: space(2), borderRadius: radius.lg, backgroundColor: colors.surface, borderWidth: borderW, borderColor: colors.border },
  bar: { flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: space(1), paddingBottom: space(2) },
  barBtn: { width: 32, height: 32, borderRadius: radius.sm, alignItems: "center", justifyContent: "center" },
  skeleton: { height: 160, borderRadius: radius.lg, backgroundColor: colors.surface, borderWidth: borderW, borderColor: colors.border, alignItems: "center", justifyContent: "center", gap: 6, marginBottom: space(3) },
  code: { backgroundColor: colors.term, borderRadius: radius.sm, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border },
  codeText: { fontFamily: mono, fontSize: 12, lineHeight: 18, color: colors.termText },
  errText: { ...type.small, color: colors.dangerText, marginTop: space(1), marginBottom: space(3) },
  itemErr: { position: "absolute", top: 6, left: 8, right: 8, fontSize: 12, color: colors.dangerText },
  coords: { position: "absolute", left: 8, bottom: 8, paddingHorizontal: 8, paddingVertical: 4, borderRadius: 8, backgroundColor: colors.hover, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border },
  coordsText: { color: colors.text, fontSize: 12, fontFamily: mono },
  legend: { position: "absolute", right: 8, top: 6, gap: 2, alignItems: "flex-end", maxWidth: "60%" },
  slider: { flexDirection: "row", alignItems: "center", gap: space(3), paddingHorizontal: space(1), height: 40 },
  sliderName: { color: colors.text, fontSize: 15, fontStyle: "italic", fontWeight: "600", width: 22, fontFamily: Platform.select({ ios: "Times New Roman", android: "serif", default: "serif" }) },
  track: { flex: 1, height: 40, justifyContent: "center" },
  rail: { height: 4, borderRadius: 2, backgroundColor: colors.hover },
  fill: { position: "absolute", left: 0, height: 4, borderRadius: 2, backgroundColor: colors.accent },
  thumb: { position: "absolute", width: 22, height: 22, borderRadius: radius.full, backgroundColor: colors.bg, borderWidth: 2, borderColor: colors.accent },
  sliderValue: { color: colors.textDim, fontSize: 13, fontFamily: mono, minWidth: 40, textAlign: "right" },
  full: { flex: 1, backgroundColor: colors.bg },
  fullBar: { flexDirection: "row", alignItems: "center", paddingHorizontal: space(3), paddingBottom: space(3) },
}));
