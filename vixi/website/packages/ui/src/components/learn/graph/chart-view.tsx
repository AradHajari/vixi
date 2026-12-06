"use client";
// A data chart in a reply (```chart, or chart data in a ```graph fence / live-card graph node): bar, barh, line, area,
// pie (donut), scatter or histogram drawn from buildChart in @hermes/client/edu. Same card chrome as graphs; hover, touch drag or
// arrow keys show a tooltip, a legend for several series or slices, and "Show data" opens the numbers as a table.
import { useEffect, useMemo, useRef, useState, type KeyboardEvent as RKeyboardEvent, type PointerEvent as RPointerEvent, useContext } from "react";
import { CompactVisual } from "./compact";
import type { ChartSpec } from "@hermes/protocol";
import { buildChart, chartCsv, chartHit, chartLegend, chartNumberFormat, chartTable, chartUnitFormat, chartValueCount, tooltipRows, tooltipText, type ChartHit } from "@hermes/client/edu";
import { cx } from "../../ui";
import { useLocale, useT } from "../../i18n/provider";
import { Menu } from "../ui/menu";
import { ctrlBtn, VisualFrame, useCopyImage, useDownloads, useFlash, useFullScreen, useThemeColors, useWidth } from "./frame";
import { LearnGlyph } from "../ui/glyphs";
import { chartHeight, cssColor } from "./logic";

const FONT = "ui-sans-serif, system-ui, sans-serif";
// Bars grow from the baseline (the system has no "grow" keyframe); everything else arrives with the system fade.
const ANIM = `@keyframes vixi-chart-grow-y{from{transform:scaleY(0)}}@keyframes vixi-chart-grow-x{from{transform:scaleX(0)}}
@media (prefers-reduced-motion: reduce){.vixi-chart-anim{animation:none!important}}@media print{.vixi-chart-anim{animation:none!important}}`;

/** The spec with the hidden series (or pie slices) emptied: the scale refits to what is left, colours keep their series. */
export function maskChart(spec: ChartSpec, hidden: ReadonlySet<number>): ChartSpec {
  if (!hidden.size) return spec;
  if (spec.type === "pie") return { ...spec, series: spec.series.map((s) => ({ ...s, values: s.values?.map((v, i) => (hidden.has(i) ? 0 : v)) })) };
  return { ...spec, series: spec.series.map((s, i) => (hidden.has(i) ? (spec.type === "scatter" ? { ...s, x: [], y: [] } : { ...s, values: s.values?.map(() => null) }) : s)) };
}

export function ChartView({ spec: full0, warnings = [] }: { spec: ChartSpec; warnings?: string[] }) {
  // Legend items toggle series on and off (at least one stays on).
  const [hidden, setHidden] = useState<ReadonlySet<number>>(new Set());
  const spec = useMemo(() => maskChart(full0, hidden), [full0, hidden]);
  const t = useT("app.learn.graph");
  const locale = useLocale();
  const colors = useThemeColors();
  const nf = useMemo(() => chartNumberFormat(locale), [locale]);
  const box = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const { full, setFull, vh } = useFullScreen();
  const compact = useContext(CompactVisual);
  const width = useWidth(box, 560, full);
  const height = chartHeight(width, full, vh, spec.type, compact);
  const [status, flash] = useFlash();
  const [active, setActive] = useState<ChartHit | null>(null);
  const [pointer, setPointer] = useState<{ x: number; y: number } | null>(null);
  const [showData, setShowData] = useState(false);
  const [entered, setEntered] = useState(false);
  useEffect(() => { const id = setTimeout(() => setEntered(true), 400); return () => clearTimeout(id); }, []);

  const title = spec.title ?? t("chart");
  const fmt = useMemo(() => chartUnitFormat(spec.unit, nf.full), [spec.unit, nf]);
  const text = useMemo(() => ({ seriesName: (n: number) => t("series", { n }), countName: t("more.count"), plain: nf.full }), [t, nf]);
  const model = useMemo(() => buildChart(spec, { width, height, format: nf.full, compact: nf.compact }), [spec, width, height, nf]);
  const legend = useMemo(() => chartLegend(full0, text), [full0, text]);
  const table = useMemo(() => chartTable(full0, fmt, text), [full0, fmt, text]);
  const tip = active ? tooltipRows(spec, active, fmt, text) : null;
  const typeName = { bar: t("types.bar"), barh: t("types.barh"), line: t("types.line"), area: t("types.area"), pie: t("types.pie"), scatter: t("types.scatter"), histogram: t("more.histogram") }[spec.type];
  const imgOpts = { width, height, title: spec.title ?? "chart", bg: colors.bg, flash };
  const copyImage = useCopyImage(svgRef, imgOpts);
  const downloads = useDownloads(svgRef, imgOpts);
  const exportItems = [
    { key: "png", label: t("more.png"), glyph: "download", onSelect: () => void downloads.png() },
    { key: "svg", label: t("more.svg"), glyph: "download", onSelect: downloads.svg },
    { key: "csv", label: t("more.csv"), glyph: "download", onSelect: () => downloads.csv(chartCsv(full0, nf.full, text)) },
  ];

  /** Palette colour of series (or pie slice) i; a model-given colour wins when it is a real CSS colour. */
  const color = (i: number, seriesIndex = i) => cssColor(spec.type === "pie" ? undefined : spec.series[seriesIndex]?.color) ?? colors.palette[i % colors.palette.length]!;
  const shade = (i: number) => (i >= colors.palette.length ? 0.6 : 1);

  const local = (e: { clientX: number; clientY: number }) => {
    const r = svgRef.current!.getBoundingClientRect();
    return { x: ((e.clientX - r.left) / r.width) * width, y: ((e.clientY - r.top) / r.height) * height };
  };
  const onPointer = (e: RPointerEvent<SVGSVGElement>) => {
    const p = local(e);
    const hit = chartHit(model, p.x, p.y);
    setActive(hit);
    setPointer(hit ? p : null);
  };
  const steps = spec.type === "pie" ? model.slices.map((s) => s.index) : spec.type === "scatter" ? [] : model.bands.map((b) => b.index);
  const onKey = (e: RKeyboardEvent<SVGSVGElement>) => {
    if (e.key === "Escape") { setActive(null); return; }
    const prev = model.horizontal ? "ArrowUp" : "ArrowLeft", next = model.horizontal ? "ArrowDown" : "ArrowRight";
    if (spec.type === "scatter" || (e.key !== prev && e.key !== next) || !steps.length) return;
    e.preventDefault();
    const at = active ? steps.indexOf(active.index) : -1;
    const i = e.key === next ? Math.min(steps.length - 1, at + 1) : Math.max(0, at < 0 ? steps.length - 1 : at - 1);
    setActive({ index: steps[i]! });
    setPointer(null);
  };

  // Where the tooltip floats: by the pointer, or at the band / slice for keyboard focus.
  const anchor = (() => {
    if (!active) return null;
    if (pointer) return pointer;
    if (model.pie) {
      const s = model.slices.find((x) => x.index === active.index);
      const a = s ? (s.a0 + s.a1) / 2 : 0, r = model.pie.r1;
      return { x: model.pie.cx + r * Math.sin(a), y: model.pie.cy - r * Math.cos(a) };
    }
    const b = model.bands.find((x) => x.index === active.index);
    if (!b) return null;
    return model.horizontal ? { x: model.plot.x + model.plot.w / 2, y: b.center } : { x: b.center, y: model.plot.y + 16 };
  })();

  const dim = (index: number) => (active && active.index !== index ? 0.55 : 1);
  const activeBand = active && !model.pie && spec.type !== "scatter" ? model.bands.find((b) => b.index === active.index) : null;
  const anim = (kind: "y" | "x" | "fade", origin?: string) => (entered ? undefined : {
    animation: `${kind === "fade" ? "vx-fade" : `vixi-chart-grow-${kind}`} var(--t-3) var(--ease-out) both`,
    transformBox: "fill-box" as const, transformOrigin: origin,
  });
  const labelStyle = { unicodeBidi: "isolate" as const };
  const { plot } = model;

  return (
    <VisualFrame
      title={title} status={status} full={full} setFull={setFull} onCopy={() => void copyImage()} hint={t("chartHint")} testId="chart"
      actions={(
        <Menu label={t("more.download")} items={exportItems} buttonClassName={ctrlBtn} buttonLabel={t("more.download")} testid="chart-export">
          <LearnGlyph name="download" />
        </Menu>
      )}
      footer={(
        <>
          {legend.length > 0 && (
            <div className="border-t border-border px-4 py-3">
              <ul className="flex flex-wrap gap-x-4 gap-y-1.5 text-xs text-muted" aria-label={t("legend")} data-testid="graph-legend">
                {legend.map((l) => (
                  <li key={l.index} className="flex items-center">
                    <button
                      type="button" className="flex items-center gap-1.5 rounded-md px-1 py-0.5 transition-opacity hover:text-text focus-visible:shadow-[var(--focus-ring)] focus-visible:outline-none" aria-pressed={!hidden.has(l.index)} style={{ opacity: hidden.has(l.index) ? 0.45 : 1 }}
                      title={t("more.toggleSeries", { name: l.label })} data-testid="legend-toggle"
                      onClick={() => setHidden((h) => { const n = new Set(h); if (n.has(l.index)) n.delete(l.index); else if (legend.length - n.size > 1) n.add(l.index); return n; })}>
                    {spec.type === "line" || spec.type === "area"
                      ? <span aria-hidden className="inline-block h-[3px] w-4 rounded-full" style={{ background: color(l.color) }} />
                      : <span aria-hidden className="inline-block size-2.5 rounded-sm" style={{ background: color(l.color), opacity: spec.type === "pie" ? shade(l.color) : 1 }} />}
                    <span>{l.label}</span>
                    {l.share !== undefined && <span className="tabular-nums text-faint-text">{new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: l.share < 0.1 ? 1 : 0 }).format(l.share)}</span>}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
          <div className="border-t border-border px-2 py-1.5">
            <button type="button" className="btn btn-ghost btn-sm no-print" aria-expanded={showData} onClick={() => setShowData((v) => !v)} data-testid="chart-show-data">
              {showData ? t("hideData") : t("showData")}
              <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden className={cx("size-3 opacity-60 transition-transform duration-[var(--t-2)]", showData && "rotate-180")}><path d="M4 6l4 4 4-4" /></svg>
            </button>
            {showData && (
              <div className="vx-rise max-h-72 overflow-auto px-2 pb-1.5 pt-1">
                <table className="w-full text-fs-13" aria-label={t("dataTable")} data-testid="chart-table">
                  <thead>
                    <tr className="text-xs text-faint-text">{table.columns.map((c, i) => <th key={i} scope="col" className={cx("px-2 py-1.5 font-medium", i ? "text-end" : "text-start")}>{c}</th>)}</tr>
                  </thead>
                  <tbody>
                    {table.rows.map((r, i) => (
                      <tr key={i} className="border-t border-border">
                        {r.map((c, j) => (j === 0 && spec.type !== "scatter"
                          ? <th key={j} scope="row" className="px-2 py-1.5 text-start font-normal">{c}</th>
                          : <td key={j} className="px-2 py-1.5 text-end tabular-nums">{c}</td>))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
          {warnings.length > 0 && (
            <ul className="grid gap-1 border-t border-border px-4 py-2.5 text-xs text-muted">
              {warnings.map((w) => <li key={w}>{w}</li>)}
            </ul>
          )}
        </>
      )}
    >
      <div ref={box} className={cx("relative w-full border-t border-border", full && "min-h-0 flex-1")}>
        <style>{ANIM}</style>
        <svg
          ref={svgRef} width={width} height={height} viewBox={`0 0 ${width} ${height}`} role="img" tabIndex={0} direction="ltr"
          aria-label={t("chartLabel", { title, type: typeName, count: chartValueCount(spec) })}
          className="block touch-pan-y select-none outline-none focus-visible:shadow-[inset_var(--focus-ring)]"
          onPointerMove={onPointer} onPointerDown={onPointer}
          onPointerLeave={(e) => { if (e.pointerType === "mouse") { setActive(null); setPointer(null); } }}
          onKeyDown={onKey} onBlur={() => setActive(null)}
        >
          {activeBand && (
            model.horizontal
              ? <rect x={plot.x} y={activeBand.x0} width={plot.w} height={activeBand.x1 - activeBand.x0} fill={colors.grid} opacity={0.35} rx={6} />
              : <rect x={activeBand.x0} y={plot.y} width={activeBand.x1 - activeBand.x0} height={plot.h} fill={colors.grid} opacity={0.35} rx={6} />
          )}
          {/* gridlines + value labels */}
          {model.valueTicks.map((tk, i) => (
            <g key={`v${i}`}>
              {model.horizontal
                ? <path d={`M${tk.pos} ${plot.y}V${plot.y + plot.h}`} stroke={colors.grid} strokeWidth={1} opacity={0.75} />
                : <path d={`M${plot.x} ${tk.pos}H${plot.x + plot.w}`} stroke={colors.grid} strokeWidth={1} opacity={0.75} />}
              {model.horizontal
                ? <text x={tk.pos} y={plot.y + plot.h + 16} fill={colors.faint} fontSize={11} textAnchor="middle" fontFamily={FONT}>{tk.label}</text>
                : <text x={plot.x - 8} y={tk.pos + 4} fill={colors.faint} fontSize={11} textAnchor="end" fontFamily={FONT}>{tk.label}</text>}
            </g>
          ))}
          {model.xTicks.map((tk, i) => (
            <g key={`x${i}`}>
              <path d={`M${tk.pos} ${plot.y}V${plot.y + plot.h}`} stroke={colors.grid} strokeWidth={1} opacity={0.4} />
              <text x={tk.pos} y={plot.y + plot.h + 16} fill={colors.faint} fontSize={11} textAnchor="middle" fontFamily={FONT}>{tk.label}</text>
            </g>
          ))}
          {model.zero !== null && !model.pie && (
            model.horizontal
              ? <path d={`M${model.zero} ${plot.y}V${plot.y + plot.h}`} stroke={colors.axis} strokeWidth={1} />
              : <path d={`M${plot.x} ${model.zero}H${plot.x + plot.w}`} stroke={colors.axis} strokeWidth={1} />
          )}
          {/* marks */}
          {model.areas.map((a) => <path key={`a${a.series}`} d={a.d} fill={color(a.series)} opacity={0.18} stroke="none" className="vixi-chart-anim" style={anim("fade")} />)}
          {model.bars.map((b) => {
            const neg = (spec.series[b.series]?.values?.[b.index] ?? 0) < 0;
            const origin = model.horizontal ? (neg ? "right" : "left") : (neg ? "top" : "bottom");
            return <path key={`b${b.series}-${b.index}`} d={b.d} fill={color(b.series)} opacity={dim(b.index)} className="vixi-chart-anim" style={anim(model.horizontal ? "x" : "y", origin)} data-testid="chart-bar" />;
          })}
          {model.lines.map((l) => <path key={`l${l.series}`} d={l.d} fill="none" stroke={color(l.series)} strokeWidth={2.4} strokeLinecap="round" strokeLinejoin="round" className="vixi-chart-anim" style={anim("fade")} />)}
          {model.dots.map((d) => {
            const on = active && (spec.type === "scatter" ? active.index === d.index && active.series === d.series : active.index === d.index);
            return <circle key={`d${d.series}-${d.index}`} cx={d.cx} cy={d.cy} r={on ? 5 : spec.type === "scatter" ? 3.5 : 3} fill={color(d.series)} stroke={colors.bg} strokeWidth={on ? 2 : 1} className="vixi-chart-anim" style={anim("fade")} />;
          })}
          {active && !model.dots.length && spec.type !== "scatter" && model.points.filter((p) => p.index === active.index).map((p) => (
            <circle key={`h${p.series}`} cx={p.cx} cy={p.cy} r={4.5} fill={color(p.series)} stroke={colors.bg} strokeWidth={2} />
          ))}
          {model.slices.map((s) => <path key={`s${s.index}`} d={s.d} fill={color(s.index)} fillOpacity={shade(s.index)} opacity={dim(s.index)} className="vixi-chart-anim" style={anim("fade")} data-testid="chart-slice" />)}
          {model.pie && (
            <g pointerEvents="none">
              <text x={model.pie.cx} y={model.pie.cy + (spec.y_label ? 2 : 7)} fill={colors.text} fontSize={Math.max(14, Math.min(22, model.pie.r0 / 3))} fontWeight={600} textAnchor="middle" fontFamily={FONT}>{chartUnitFormat(spec.unit, nf.compact)(model.pie.total)}</text>
              {spec.y_label && <text x={model.pie.cx} y={model.pie.cy + 18} fill={colors.muted} fontSize={11} textAnchor="middle" fontFamily={FONT} style={labelStyle}>{spec.y_label}</text>}
            </g>
          )}
          {/* category labels + axis titles */}
          {model.categoryLabels.map((c) => (
            <text key={`c${c.index}`} x={c.x} y={c.y} fill={colors.faint} fontSize={11} textAnchor={c.anchor} fontFamily={FONT} style={labelStyle}
              transform={c.rotate ? `rotate(${c.rotate} ${c.x} ${c.y})` : undefined}>{c.text}</text>
          ))}
          {!model.pie && spec.x_label && <text x={plot.x + plot.w / 2} y={height - 4} fill={colors.muted} fontSize={11} textAnchor="middle" fontFamily={FONT} style={labelStyle}>{spec.x_label}</text>}
          {!model.pie && spec.y_label && <text x={12} y={plot.y + plot.h / 2} fill={colors.muted} fontSize={11} textAnchor="middle" fontFamily={FONT} style={labelStyle} transform={`rotate(-90 12 ${plot.y + plot.h / 2})`}>{spec.y_label}</text>}
        </svg>
        {tip && anchor && (
          <div
            className="pointer-events-none absolute z-10 min-w-28 max-w-64 rounded-lg bg-[var(--float)] px-2.5 py-2 text-xs text-text shadow-[var(--e-2)]"
            style={{ top: Math.max(4, Math.min(height - 64, anchor.y - 24)), ...(anchor.x > width / 2 ? { right: width - anchor.x + 14 } : { left: anchor.x + 14 }) }}
            data-testid="chart-tooltip"
          >
            <p className="mb-1 font-medium">{tip.title}</p>
            {tip.rows.map((r) => (
              <p key={`${r.series}-${r.name}`} className="flex items-center gap-1.5">
                <span aria-hidden className="inline-block size-2 shrink-0 rounded-full" style={{ background: color(r.color, r.series) }} />
                {r.name && <span className="min-w-0 flex-1 truncate text-muted">{r.name}</span>}
                <span className="ms-auto tabular-nums">{r.text}</span>
              </p>
            ))}
            {tip.total && <p className="mt-1 flex border-t border-border pt-1"><span className="flex-1 text-muted">{t("total")}</span><span className="tabular-nums">{tip.total}</span></p>}
          </div>
        )}
        <p className="sr-only" aria-live="polite">{tip ? tooltipText(tip, t("total")) : ""}</p>
      </div>
      {spec.caption && <p className="border-t border-border px-4 py-2 text-xs text-muted" style={labelStyle} data-testid="chart-caption">{spec.caption}</p>}
    </VisualFrame>
  );
}
