"use client";
// Interactive ```graph block (education contract §4): SVG from buildGraph, drag to pan, wheel/pinch/buttons to zoom,
// sliders, hover crosshair with coordinates, legend, reset, full screen and "Copy image".
import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as RPointerEvent, useContext } from "react";
import { CompactVisual } from "./compact";
import type { GraphSpec } from "@hermes/protocol";
import { buildGraph, formatCoord, nearestPoint, pan, resetView, toWorld, zoom, type View } from "@hermes/client/edu";
import { cx } from "../../ui";
import { useT } from "../../i18n/provider";
import { LearnGlyph } from "../ui/glyphs";
import { Menu } from "../ui/menu";
import { HoverLabel, VisualFrame, ctrlBtn, useCopyImage, useDownloads, useFlash, useFullScreen, useThemeColors, useWidth } from "./frame";
import { clampView, formatSlider, graphHeight, legendItems, pinchFactor, sliderDefaults, themedColor, wheelFactor } from "./logic";

export function GraphView({ spec, warnings = [] }: { spec: GraphSpec; warnings?: string[] }) {
  const t = useT("app.learn.graph");
  const colors = useThemeColors();
  const box = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const { full, setFull, vh } = useFullScreen();
  const compact = useContext(CompactVisual);
  const width = useWidth(box, 560, full);
  const height = graphHeight(width, full, vh, compact);
  const [sliders, setSliders] = useState<Record<string, number>>(() => sliderDefaults(spec));
  const [view, setView] = useState<View | null>(null);
  const [hover, setHover] = useState<{ sx: number; sy: number; label: string; snapped: boolean } | null>(null);
  const [armed, setArmed] = useState(false);
  const [hidden, setHidden] = useState<ReadonlySet<number>>(new Set());
  const [status, flash] = useFlash();
  const title = spec.title ?? t("title");


  const baseView = useMemo(() => resetView(spec, width, height, sliders), [spec, width, height]); // eslint-disable-line react-hooks/exhaustive-deps
  const cur = view ?? baseView;
  const model = useMemo(() => buildGraph(spec, { width, height, sliders, view: cur }), [spec, width, height, sliders, cur]);
  const legend = useMemo(() => legendItems(spec), [spec]);
  const color = (i: number) => themedColor(spec.items[i]?.color, model.items[i]?.color ?? "#888", i, colors.palette);
  const itemErrors = model.items.map((it, i) => (it.error ? t("itemError", { label: it.label ?? t("item", { n: i + 1 }), error: it.error }) : null)).filter(Boolean) as string[];

  const setV = useCallback((f: (v: View) => View) => setView((v) => clampView(f(v ?? baseView)) ?? v ?? baseView), [baseView]);
  const zoomAt = (factor: number, sx = width / 2, sy = height / 2) => setV((v) => zoom(v, factor, sx, sy, width, height));

  // Pointers: one = pan, two = pinch zoom.
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const local = (e: { clientX: number; clientY: number }) => {
    const r = svgRef.current!.getBoundingClientRect();
    return { x: ((e.clientX - r.left) / r.width) * width, y: ((e.clientY - r.top) / r.height) * height };
  };
  const onPointerDown = (e: RPointerEvent<SVGSVGElement>) => {
    setArmed(true);
    (e.target as Element).setPointerCapture?.(e.pointerId);
    pointers.current.set(e.pointerId, local(e));
  };
  const onPointerMove = (e: RPointerEvent<SVGSVGElement>) => {
    const p = local(e);
    const ps = pointers.current;
    const prev = ps.get(e.pointerId);
    if (prev && ps.size === 1) {
      setV((v) => pan(v, p.x - prev.x, p.y - prev.y, width, height));
      ps.set(e.pointerId, p);
      setHover(null);
      return;
    }
    if (prev && ps.size === 2) {
      const other = [...ps.entries()].find(([id]) => id !== e.pointerId)![1];
      const d0 = Math.hypot(prev.x - other.x, prev.y - other.y), d1 = Math.hypot(p.x - other.x, p.y - other.y);
      zoomAt(pinchFactor(d0, d1), (p.x + other.x) / 2, (p.y + other.y) / 2);
      ps.set(e.pointerId, p);
      return;
    }
    if (e.pointerType === "mouse") {
      const hit = nearestPoint(model, p.x, p.y, 18);
      if (hit) setHover({ sx: hit.sx, sy: hit.sy, label: hit.label, snapped: true });
      else {
        const w = toWorld(cur, width, height, p.x, p.y);
        setHover({ sx: p.x, sy: p.y, label: `(${formatCoord(w.x, cur.x[1] - cur.x[0])}, ${formatCoord(w.y, cur.y[1] - cur.y[0])})`, snapped: false });
      }
    }
  };
  const onPointerUp = (e: RPointerEvent<SVGSVGElement>) => { pointers.current.delete(e.pointerId); };

  // Wheel zoom without hijacking page scroll: always in full screen, inline only after a click or with Ctrl/⌘
  // (trackpad pinch arrives as ctrl+wheel).
  const wheelState = useRef({ armed, full, width, height, setV });
  wheelState.current = { armed, full, width, height, setV };
  useEffect(() => {
    const el = svgRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      const s = wheelState.current;
      if (!(s.full || s.armed || e.ctrlKey || e.metaKey)) return;
      e.preventDefault();
      const r = el.getBoundingClientRect();
      const sx = ((e.clientX - r.left) / r.width) * s.width, sy = ((e.clientY - r.top) / r.height) * s.height;
      s.setV((v) => zoom(v, wheelFactor(e.deltaY, e.deltaMode), sx, sy, s.width, s.height));
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [full]);

  const imgOpts = { width, height, title: spec.title ?? "graph", bg: colors.bg, flash };
  const copyImage = useCopyImage(svgRef, imgOpts);
  const downloads = useDownloads(svgRef, imgOpts);

  const fontSize = 11;
  const xLabelY = Math.min(height - 4, Math.max(fontSize + 2, model.axisX + fontSize + 4));
  const yLabelX = model.axisY + 5 > width - 30 ? model.axisY - 5 : model.axisY + 5;
  const yAnchor = model.axisY + 5 > width - 30 ? "end" : "start";

  return (
    <VisualFrame
      title={title} status={status} full={full} setFull={setFull} onCopy={() => void copyImage()} hint={t("hint")}
      actions={(
        <>
          <Menu label={t("more.download")} items={[{ key: "png", label: t("more.png"), glyph: "download", onSelect: () => void downloads.png() }, { key: "svg", label: t("more.svg"), glyph: "download", onSelect: downloads.svg }]} buttonClassName={ctrlBtn} buttonLabel={t("more.download")} testid="graph-export">
            <LearnGlyph name="download" />
          </Menu>
          <button type="button" className={ctrlBtn} aria-label={t("zoomIn")} title={t("zoomIn")} onClick={() => zoomAt(1.4)}><LearnGlyph name="plus" /></button>
          <button type="button" className={ctrlBtn} aria-label={t("zoomOut")} title={t("zoomOut")} onClick={() => zoomAt(1 / 1.4)}><LearnGlyph name="minus" /></button>
          <button type="button" className={ctrlBtn} aria-label={t("resetView")} title={t("resetView")} data-testid="graph-reset" onClick={() => { setView(null); setSliders(sliderDefaults(spec)); }}><LearnGlyph name="retry" /></button>
        </>
      )}
      footer={(
        <>
          {(legend.length > 0 || (spec.sliders?.length ?? 0) > 0) && (
            <div className="grid gap-2 border-t border-border px-4 py-3">
              {legend.length > 0 && (
                <ul className="flex flex-wrap gap-x-4 gap-y-1.5 text-xs text-muted" aria-label={t("legend")} data-testid="graph-legend">
                  {legend.map((l) => (
                    <li key={l.index} className="flex items-center">
                      <button
                        type="button" className="flex items-center gap-1.5 rounded-md px-1 py-0.5 transition-opacity hover:text-text focus-visible:shadow-[var(--focus-ring)] focus-visible:outline-none" aria-pressed={!hidden.has(l.index)} style={{ opacity: hidden.has(l.index) ? 0.45 : 1 }}
                        title={t("more.toggleSeries", { name: l.label })} data-testid="legend-toggle"
                        onClick={() => setHidden((h) => { const n = new Set(h); if (n.has(l.index)) n.delete(l.index); else n.add(l.index); return n; })}>
                        <span aria-hidden className="inline-block h-[3px] w-4 rounded-full" style={{ background: color(l.index), opacity: spec.items[l.index]?.kind === "fn" && (spec.items[l.index] as { dashed?: boolean }).dashed ? 0.6 : 1 }} />
                        {l.label}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              {spec.sliders?.map((s) => (
                <label key={s.name} className="flex min-h-8 items-center gap-3">
                  <span className="w-[72px] shrink-0 font-mono text-fs-13 tabular-nums text-muted"><span className="text-text">{s.name}</span> = {formatSlider(sliders[s.name] ?? s.value, s.step ?? 0.1)}</span>
                  <input
                    type="range" min={s.min} max={s.max} step={s.step ?? 0.1} value={sliders[s.name] ?? s.value} data-testid={`graph-slider-${s.name}`}
                    aria-label={t("slider", { name: s.name })} className="h-6 min-w-0 flex-1 accent-[var(--accent)]"
                    onChange={(e) => { const v = Number(e.target.value); setSliders((cur2) => ({ ...cur2, [s.name]: v })); }}
                  />
                  <span className="w-16 shrink-0 text-end text-xs tabular-nums text-faint-text max-sm:hidden">{s.min} … {s.max}</span>
                </label>
              ))}
            </div>
          )}
          {(itemErrors.length > 0 || warnings.length > 0) && (
            <ul className="grid gap-1 border-t border-border px-4 py-2.5 text-xs text-muted">
              {[...itemErrors, ...warnings].map((w) => <li key={w} className="flex items-start gap-1.5"><LearnGlyph name="info" className="mt-px size-3.5 shrink-0 text-warn" />{w}</li>)}
            </ul>
          )}
        </>
      )}
    >
      <div ref={box} className={cx("relative w-full border-t border-border", full && "min-h-0 flex-1")}>
        <svg
          ref={svgRef} width={width} height={height} viewBox={`0 0 ${width} ${height}`} role="img"
          aria-label={legend.length ? t("svgLabel", { title, legend: legend.map((l) => l.label).join(", ") }) : title}
          className="block touch-none select-none" style={{ cursor: pointers.current.size ? "grabbing" : "crosshair" }}
          onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp}
          onPointerLeave={() => { setHover(null); setArmed(false); }}
          onDoubleClick={(e) => { const p = local(e); zoomAt(1.6, p.x, p.y); }}
        >
          {model.grid && <path d={model.gridPath} stroke={colors.grid} strokeWidth={1} fill="none" opacity={0.75} />}
          {model.axes && (
            <g>
              <path d={`M0 ${model.axisX}H${width}M${model.axisY} 0V${height}`} stroke={colors.axis} strokeWidth={model.axisXInView || model.axisYInView ? 1.3 : 0} fill="none" />
              {model.xTicks.values.map((v, i) => v === 0 ? null : (
                <text key={`x${i}`} x={model.xTicks.screen[i]} y={xLabelY} fill={colors.faint} fontSize={fontSize} textAnchor="middle" fontFamily="ui-sans-serif, system-ui, sans-serif">{model.xTicks.labels[i]}</text>
              ))}
              {model.yTicks.values.map((v, i) => v === 0 ? null : (
                <text key={`y${i}`} x={yLabelX} y={Math.min(height - 3, Math.max(fontSize, (model.yTicks.screen[i] ?? 0) + 4))} fill={colors.faint} fontSize={fontSize} textAnchor={yAnchor} fontFamily="ui-sans-serif, system-ui, sans-serif">{model.yTicks.labels[i]}</text>
              ))}
            </g>
          )}
          {model.items.map((it, i) => {
            const c = color(i);
            if (hidden.has(i)) return null;
            return (
              <g key={i} data-item={i} data-kind={it.kind}>
                {it.kind === "ineq" && it.fill && <path d={it.fill} fill={c} opacity={0.16} stroke="none" />}
                {it.paths.map((d, j) => (
                  <path key={j} d={d} data-testid="graph-path" stroke={c} strokeWidth={2.4} fill="none" strokeLinecap="round" strokeLinejoin="round" strokeDasharray={it.dashed ? "6 5" : undefined} />
                ))}
                {it.kind === "vector" && it.fill && <path d={it.fill} fill={c} stroke="none" />}
                {it.kind === "point" && it.points?.map((p, j) => (
                  <g key={j}>
                    <circle cx={p.sx} cy={p.sy} r={4.5} fill={c} stroke={colors.bg} strokeWidth={1.5} />
                    {it.label && <text x={p.sx + 8} y={p.sy - 8} fill={colors.text} fontSize={12} fontFamily="ui-sans-serif, system-ui, sans-serif">{it.label}</text>}
                  </g>
                ))}
              </g>
            );
          })}
          {hover && (
            <g pointerEvents="none" data-testid="graph-hover">
              <path d={`M${hover.sx} 0V${height}M0 ${hover.sy}H${width}`} stroke={colors.muted} strokeWidth={1} strokeDasharray="3 4" opacity={0.7} />
              {hover.snapped && <circle cx={hover.sx} cy={hover.sy} r={4} fill={colors.bg} stroke={colors.text} strokeWidth={1.6} />}
              <HoverLabel x={hover.sx} y={hover.sy} w={width} label={hover.label} colors={colors} />
            </g>
          )}
        </svg>
      </div>
    </VisualFrame>
  );
}
