// Data charts in chat (```chart, or chart data in a ```graph fence): the shared buildChart model (@hermes/client/edu)
// drawn with react-native-svg in the graph card style. Scrub with a finger (or tap) for a tooltip with a light haptic
// per bar; a horizontal scrub never steals the chat's vertical scroll. Legend, "Show data" table and full screen.
import { Ionicons } from "@expo/vector-icons";
import { buildChart, chartColor, chartCsv, chartHit, chartLegend, chartNumberFormat, chartTable, chartUnitFormat, chartValueCount, tooltipRows, tooltipText, type ChartHit, type ChartModel } from "@hermes/client/edu";
import type { ChartSpec } from "@hermes/protocol";
import { useMemo, useRef, useState } from "react";
import { Modal, Pressable, Share, StyleSheet, Text, useWindowDimensions, View, type LayoutChangeEvent } from "react-native";
import { Gesture, GestureDetector, GestureHandlerRootView } from "react-native-gesture-handler";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Svg, { Circle, G, Path, Rect, Text as SvgText } from "react-native-svg";
import { deviceLocale, lt } from "@/lib/learn/strings";
import { borderW, colors, radius, space, themed, type } from "@/theme";
import { tap } from "../ui";

// countName: a histogram's count column and tooltip row. plain: scatter x values never take the unit.
const seriesText = (plain: (v: number) => string) => ({ seriesName: (n: number) => lt("chartSeries", { n }), countName: lt("chartCount"), plain });

function useChart(spec: ChartSpec) {
  const nf = useMemo(() => chartNumberFormat(deviceLocale()), []);
  const color = (i: number, seriesIndex = i) => {
    const c = spec.type === "pie" ? undefined : spec.series[seriesIndex]?.color;
    // Series colours: the accent first, then the prism colours.
    const series = [colors.accent, ...colors.prism];
    return chartColor(c) ?? series[i % series.length]!;
  };
  const shade = (i: number) => (i >= 5 ? 0.6 : 1);
  // The spec's unit ("$M", "%", "ms") on value ticks, tooltips, the table and the pie centre (a histogram's counts never get it).
  const fmt = useMemo(() => chartUnitFormat(spec.unit, nf.full), [spec.unit, nf]);
  const compact = useMemo(() => chartUnitFormat(spec.unit, nf.compact), [spec.unit, nf]);
  const text = useMemo(() => seriesText(nf.full), [nf]);
  return { nf, color, shade, fmt, compact, text };
}
type ChartKit = ReturnType<typeof useChart>;

export function Chart({ spec, warnings = [] }: { spec: ChartSpec; warnings?: string[] }) {
  const kit = useChart(spec);
  const [full, setFull] = useState(false);
  const [showData, setShowData] = useState(false);
  const typeName = lt(`chartType_${spec.type}`);
  const share = () => { tap(); void Share.share({ title: spec.title ?? lt("chart"), message: chartCsv(spec, kit.nf.full, kit.text) }).catch(() => undefined); };
  const title = spec.title ?? lt("chart");
  return (
    <View style={c.card} testID="chart">
      <View style={c.bar}>
        <Ionicons name={spec.type === "pie" ? "pie-chart-outline" : "bar-chart-outline"} size={16} color={colors.textDim} />
        <Text style={[type.small, { flex: 1, color: colors.text, fontWeight: "600" }]} numberOfLines={1}>{title}</Text>
        <Pressable onPress={share} hitSlop={8} accessibilityLabel={lt("chartShare")} testID="chart-share" style={c.barBtn}><Ionicons name="share-outline" size={18} color={colors.textDim} /></Pressable>
        <Pressable onPress={() => { tap(); setFull(true); }} hitSlop={8} accessibilityLabel={lt("fullScreen")} testID="chart-expand" style={c.barBtn}><Ionicons name="expand-outline" size={18} color={colors.textDim} /></Pressable>
      </View>
      <View accessible accessibilityRole="image" accessibilityLabel={lt("chartLabel", { title, type: typeName, count: chartValueCount(spec) })}>
        <Plot spec={spec} kit={kit} height={spec.type === "pie" ? 200 : 220} />
      </View>
      <Legend spec={spec} kit={kit} />
      <Pressable onPress={() => { tap(); setShowData((v) => !v); }} hitSlop={6} accessibilityRole="button" accessibilityState={{ expanded: showData }} testID="chart-show-data" style={{ paddingTop: space(2), paddingHorizontal: space(1) }}>
        <Text style={[type.small, { color: colors.textDim }]}>{showData ? lt("chartHideData") : lt("chartShowData")}</Text>
      </Pressable>
      {showData ? <DataTable spec={spec} kit={kit} /> : null}
      {spec.caption ? <Text style={[type.small, { color: colors.textDim, paddingTop: space(2), paddingHorizontal: space(1) }]} testID="chart-caption">{spec.caption}</Text> : null}
      {warnings.length ? <View style={{ marginTop: space(2), paddingHorizontal: space(1) }}>{warnings.map((w) => <Text key={w} style={[type.small, { color: colors.warnText }]}>{w}</Text>)}</View> : null}
      <Modal visible={full} animationType="slide" onRequestClose={() => setFull(false)} presentationStyle="fullScreen">
        {/* A Modal is its own native root: gestures inside need their own handler root (Android). */}
        <GestureHandlerRootView style={{ flex: 1 }}><FullScreen spec={spec} kit={kit} title={title} onClose={() => setFull(false)} /></GestureHandlerRootView>
      </Modal>
    </View>
  );
}

function FullScreen({ spec, kit, title, onClose }: { spec: ChartSpec; kit: ChartKit; title: string; onClose: () => void }) {
  const insets = useSafeAreaInsets();
  const { height } = useWindowDimensions();
  return (
    <View style={[c.full, { paddingTop: insets.top + 4, paddingBottom: insets.bottom + space(3) }]} testID="chart-full">
      <View style={c.fullBar}>
        <Pressable onPress={onClose} hitSlop={12} accessibilityLabel={lt("graphClose")} testID="chart-close"><Ionicons name="close" size={24} color={colors.text} /></Pressable>
        <Text style={[type.heading, { flex: 1, marginLeft: space(2) }]} numberOfLines={1}>{title}</Text>
      </View>
      <View style={{ paddingHorizontal: space(3) }}>
        <Plot spec={spec} kit={kit} height={Math.max(260, Math.round(height * 0.55))} />
        <Legend spec={spec} kit={kit} />
      </View>
    </View>
  );
}

function Plot({ spec, kit, height }: { spec: ChartSpec; kit: ChartKit; height: number }) {
  const [width, setWidth] = useState(0);
  const onLayout = (e: LayoutChangeEvent) => setWidth(Math.round(e.nativeEvent.layout.width));
  const { nf, color, shade, fmt, compact } = kit;
  const model = useMemo(() => (width ? buildChart(spec, { width, height, format: nf.full, compact: nf.compact }) : null), [spec, width, height, nf]);
  const [hit, setHit] = useState<{ h: ChartHit; x: number; y: number } | null>(null);
  const modelRef = useRef<ChartModel | null>(model);
  modelRef.current = model;
  const last = useRef<string | null>(null);
  const scrub = (x: number, y: number, clearOnMiss: boolean) => {
    const m = modelRef.current;
    if (!m) return;
    const h = chartHit(m, x, y);
    const key = h ? `${h.index}:${h.series ?? ""}` : null;
    if (key && key !== last.current) tap();
    last.current = key;
    if (h) setHit({ h, x, y });
    else if (clearOnMiss) setHit(null);
  };
  // Scrub: only horizontal movement activates, so vertical swipes keep scrolling the chat.
  const pan = Gesture.Pan().runOnJS(true).minDistance(0).activeOffsetX([-8, 8]).failOffsetY([-12, 12])
    .onStart((e) => scrub(e.x, e.y, false)).onUpdate((e) => scrub(e.x, e.y, false));
  const press = Gesture.Tap().runOnJS(true).maxDistance(8).onEnd((e) => scrub(e.x, e.y, true));
  const gesture = Gesture.Race(pan, press);

  const tip = model && hit ? tooltipRows(spec, hit.h, fmt, kit.text) : null;
  const dim = (i: number) => (hit && hit.h.index !== i ? 0.55 : 1);
  const band = model && hit && !model.pie && spec.type !== "scatter" ? model.bands.find((b) => b.index === hit.h.index) : null;
  const p = model?.plot;
  return (
    <View onLayout={onLayout} style={{ height, borderRadius: radius.md, overflow: "hidden", backgroundColor: colors.surface }}>
      {model && p ? (
        <GestureDetector gesture={gesture}>
          <View collapsable={false} testID="chart-canvas">
            <Svg width={model.width} height={model.height}>
              <Rect x={0} y={0} width={model.width} height={model.height} fill={colors.surface} />
              {band ? (model.horizontal
                ? <Rect x={p.x} y={band.x0} width={p.w} height={band.x1 - band.x0} rx={6} fill={colors.border} opacity={0.5} />
                : <Rect x={band.x0} y={p.y} width={band.x1 - band.x0} height={p.h} rx={6} fill={colors.border} opacity={0.5} />) : null}
              {model.valueTicks.map((tk, i) => (
                <G key={`v${i}`}>
                  <Path d={model.horizontal ? `M${tk.pos} ${p.y}V${p.y + p.h}` : `M${p.x} ${tk.pos}H${p.x + p.w}`} stroke={colors.border} strokeWidth={1} />
                  {model.horizontal
                    ? <SvgText x={tk.pos} y={p.y + p.h + 15} fontSize={12} fill={colors.textDim} textAnchor="middle">{tk.label}</SvgText>
                    : <SvgText x={p.x - 6} y={tk.pos + 3.5} fontSize={12} fill={colors.textDim} textAnchor="end">{tk.label}</SvgText>}
                </G>
              ))}
              {model.xTicks.map((tk, i) => <SvgText key={`x${i}`} x={tk.pos} y={p.y + p.h + 15} fontSize={12} fill={colors.textDim} textAnchor="middle">{tk.label}</SvgText>)}
              {model.zero !== null && !model.pie ? <Path d={model.horizontal ? `M${model.zero} ${p.y}V${p.y + p.h}` : `M${p.x} ${model.zero}H${p.x + p.w}`} stroke={colors.borderStrong} strokeWidth={1} /> : null}
              {model.areas.map((a) => <Path key={`a${a.series}`} d={a.d} fill={color(a.series)} fillOpacity={0.18} />)}
              {model.bars.map((b) => <Path key={`b${b.series}-${b.index}`} d={b.d} fill={color(b.series)} opacity={dim(b.index)} />)}
              {model.lines.map((l) => <Path key={`l${l.series}`} d={l.d} stroke={color(l.series)} strokeWidth={2.5} fill="none" strokeLinecap="round" strokeLinejoin="round" />)}
              {model.dots.map((d) => {
                const on = hit && hit.h.index === d.index && (spec.type !== "scatter" || hit.h.series === d.series);
                return <Circle key={`d${d.series}-${d.index}`} cx={d.cx} cy={d.cy} r={on ? 5 : spec.type === "scatter" ? 3.5 : 3} fill={color(d.series)} stroke={colors.surface} strokeWidth={on ? 2 : 1} />;
              })}
              {model.slices.map((s) => <Path key={`s${s.index}`} d={s.d} fill={color(s.index)} fillOpacity={shade(s.index)} opacity={dim(s.index)} />)}
              {model.pie ? (
                <G>
                  <SvgText x={model.pie.cx} y={model.pie.cy + (spec.y_label ? 2 : 7)} fontSize={Math.max(14, Math.min(22, model.pie.r0 / 3))} fontWeight="600" fill={colors.text} textAnchor="middle">{compact(model.pie.total)}</SvgText>
                  {spec.y_label ? <SvgText x={model.pie.cx} y={model.pie.cy + 18} fontSize={12} fill={colors.textDim} textAnchor="middle">{spec.y_label}</SvgText> : null}
                </G>
              ) : null}
              {model.categoryLabels.map((l) => (
                <SvgText key={`c${l.index}`} x={l.x} y={l.y} fontSize={12} fill={colors.textDim} textAnchor={l.anchor} rotation={l.rotate || undefined} origin={l.rotate ? `${l.x}, ${l.y}` : undefined}>{l.text}</SvgText>
              ))}
              {!model.pie && spec.x_label ? <SvgText x={p.x + p.w / 2} y={model.height - 4} fontSize={12} fill={colors.textDim} textAnchor="middle">{spec.x_label}</SvgText> : null}
              {!model.pie && spec.y_label ? <SvgText x={11} y={p.y + p.h / 2} fontSize={12} fill={colors.textDim} textAnchor="middle" rotation={-90} origin={`11, ${p.y + p.h / 2}`}>{spec.y_label}</SvgText> : null}
            </Svg>
          </View>
        </GestureDetector>
      ) : null}
      {tip && hit && model ? (
        <View pointerEvents="none" accessibilityLiveRegion="polite" accessibilityLabel={tooltipText(tip, lt("chartTotal"))} testID="chart-tooltip"
          style={[c.tip, { top: Math.max(4, Math.min(model.height - 70, hit.y - 72)), ...(hit.x > model.width / 2 ? { right: Math.max(4, model.width - hit.x + 10) } : { left: Math.max(4, hit.x + 10) }) }]}>
          <Text style={c.tipTitle} numberOfLines={1}>{tip.title}</Text>
          {tip.rows.map((r) => (
            <View key={`${r.series}-${r.name}`} style={c.tipRow}>
              <View style={[c.dot, { backgroundColor: color(r.color, r.series) }]} />
              {r.name ? <Text style={c.tipName} numberOfLines={1}>{r.name}</Text> : null}
              <Text style={c.tipValue}>{r.text}</Text>
            </View>
          ))}
          {tip.total ? <View style={[c.tipRow, c.tipTotal]}><Text style={c.tipName}>{lt("chartTotal")}</Text><Text style={c.tipValue}>{tip.total}</Text></View> : null}
        </View>
      ) : null}
    </View>
  );
}

function Legend({ spec, kit }: { spec: ChartSpec; kit: ChartKit }) {
  const items = useMemo(() => chartLegend(spec, kit.text), [spec, kit.text]);
  if (!items.length) return null;
  const pct = (share: number) => {
    try { return new Intl.NumberFormat(deviceLocale(), { style: "percent", maximumFractionDigits: share < 0.1 ? 1 : 0 }).format(share); } catch { return `${Math.round(share * 100)}%`; }
  };
  const lineish = spec.type === "line" || spec.type === "area";
  return (
    <View style={c.legend}>
      {items.map((l) => (
        <View key={l.index} style={c.legendItem}>
          <View style={lineish ? [c.swLine, { backgroundColor: kit.color(l.color) }] : [c.swSquare, { backgroundColor: kit.color(l.color), opacity: spec.type === "pie" ? kit.shade(l.color) : 1 }]} />
          <Text style={[type.small, { color: colors.textDim }]} numberOfLines={1}>{l.label}</Text>
          {l.share !== undefined ? <Text style={[type.small, { color: colors.textFaint }]}>{pct(l.share)}</Text> : null}
        </View>
      ))}
    </View>
  );
}

function DataTable({ spec, kit }: { spec: ChartSpec; kit: ChartKit }) {
  const table = useMemo(() => chartTable(spec, kit.fmt, kit.text), [spec, kit.fmt, kit.text]);
  return (
    <View style={c.table} accessibilityLabel={lt("chartData")} testID="chart-table">
      <View style={c.tr}>{table.columns.map((h, i) => <Text key={i} style={[c.th, i ? c.num : null]} numberOfLines={1}>{h}</Text>)}</View>
      {table.rows.map((r, i) => (
        <View key={i} style={[c.tr, c.trBorder]} accessible accessibilityLabel={r.filter(Boolean).join(", ")}>
          {r.map((v, j) => <Text key={j} style={[c.td, j ? c.num : null]} numberOfLines={1}>{v}</Text>)}
        </View>
      ))}
    </View>
  );
}

const c = themed(() => StyleSheet.create({
  card: { marginBottom: space(3), padding: space(2), borderRadius: radius.lg, backgroundColor: colors.surface, borderWidth: borderW, borderColor: colors.border },
  bar: { flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: space(1), paddingBottom: space(2) },
  barBtn: { width: 32, height: 32, borderRadius: radius.sm, alignItems: "center", justifyContent: "center" },
  tip: { position: "absolute", minWidth: 110, maxWidth: 240, paddingHorizontal: 10, paddingVertical: 8, borderRadius: 10, backgroundColor: colors.bg, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border, gap: 2 },
  tipTitle: { color: colors.text, fontSize: 12, fontWeight: "600", marginBottom: 2 },
  tipRow: { flexDirection: "row", alignItems: "center", gap: 6 },
  tipTotal: { marginTop: 2, paddingTop: 3, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
  tipName: { flex: 1, color: colors.textDim, fontSize: 12 },
  tipValue: { marginLeft: "auto", color: colors.text, fontSize: 12, fontVariant: ["tabular-nums"] },
  dot: { width: 8, height: 8, borderRadius: 4 },
  legend: { flexDirection: "row", flexWrap: "wrap", columnGap: space(3), rowGap: space(1), paddingTop: space(2), paddingHorizontal: space(1) },
  legendItem: { flexDirection: "row", alignItems: "center", gap: 5, maxWidth: "100%" },
  swLine: { width: 14, height: 3, borderRadius: 2 },
  swSquare: { width: 10, height: 10, borderRadius: 3 },
  table: { marginTop: space(2), marginHorizontal: space(1) },
  tr: { flexDirection: "row", paddingVertical: 5, gap: space(2) },
  trBorder: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
  th: { ...type.small, flex: 1, color: colors.textDim, fontWeight: "600" },
  td: { ...type.small, flex: 1, color: colors.text },
  num: { textAlign: "right", fontVariant: ["tabular-nums"] },
  full: { flex: 1, backgroundColor: colors.bg },
  fullBar: { flexDirection: "row", alignItems: "center", paddingHorizontal: space(3), paddingBottom: space(3) },
}));
