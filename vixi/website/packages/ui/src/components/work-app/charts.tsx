"use client";
// Small SVG charts (no library): line/area over days with a hover crosshair, columns, horizontal bars, sparkline.
// Marks: 2 px lines, 4 px rounded bar ends on the baseline, recessive grid, text in text tokens (never series color).
import { useEffect, useId, useRef, useState } from "react";
import { useLocale, useT } from "../i18n/provider";
import type { Locale } from "../../lib/i18n/config";

export interface Point { day: string; value: number }
const W = 640, H = 200, PAD = { l: 34, r: 8, t: 10, b: 22 };
const fmtDay = (d: string, locale: Locale) => new Date(`${d}T12:00:00Z`).toLocaleDateString(locale, { month: "short", day: "numeric" });
const niceMax = (v: number) => { if (v <= 0) return 1; const p = 10 ** Math.floor(Math.log10(v)); return Math.ceil(v / p) * p; };

/** One or two series over the same days, one axis. `second` draws in the accent with a legend. */
export function LineChart({ data, second, label, unit = "", height = H, area = true }: {
  data: Point[]; second?: { data: Point[]; label: string; firstLabel: string }; label: string; unit?: string; height?: number; area?: boolean;
}) {
  const t = useT("app.work.charts");
  const locale = useLocale();
  const [hover, setHover] = useState<number | null>(null);
  const id = useId();
  // Draw at the real width so axis text stays legible on phones (no scaled-down 10 px labels).
  const fig = useRef<HTMLElement>(null);
  const [W, setW] = useState(640);
  useEffect(() => {
    const el = fig.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(([e]) => { const w = Math.round(e!.contentRect.width); if (w > 0) setW(Math.max(260, w)); });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const n = data.length;
  if (!n) return <p className="text-fs-13 text-muted">{t("noData")}</p>;
  const max = niceMax(Math.max(...data.map((d) => d.value), ...(second?.data.map((d) => d.value) ?? [0])));
  const x = (i: number) => PAD.l + (i * (W - PAD.l - PAD.r)) / Math.max(1, n - 1);
  const y = (v: number) => PAD.t + (1 - v / max) * (height - PAD.t - PAD.b);
  const path = (pts: Point[]) => pts.map((d, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(d.value).toFixed(1)}`).join("");
  const ticks = [0, max / 2, max];
  const h = hover !== null ? data[hover] : null;
  return (
    <figure ref={fig} className="relative">
      {second && <div className="wk-legend mb-2"><span><i />{second.firstLabel}</span><span><i style={{ background: "var(--accent)" }} />{second.label}</span></div>}
      <svg viewBox={`0 0 ${W} ${height}`} className="wk-chart" role="img" aria-labelledby={`${id}-t`}
        onPointerMove={(e) => { const r = (e.currentTarget as SVGSVGElement).getBoundingClientRect(); const px = ((e.clientX - r.left) / r.width) * W; setHover(Math.max(0, Math.min(n - 1, Math.round(((px - PAD.l) / (W - PAD.l - PAD.r)) * (n - 1))))); }}
        onPointerLeave={() => setHover(null)}>
        <title id={`${id}-t`}>{label}</title>
        {ticks.map((tick) => <g key={tick}><line className="grid" x1={PAD.l} x2={W - PAD.r} y1={y(tick)} y2={y(tick)} /><text className="axis" x={PAD.l - 6} y={y(tick) + 3.5} textAnchor="end">{Math.round(tick).toLocaleString(locale)}</text></g>)}
        {[0, Math.floor((n - 1) / 2), n - 1].map((i) => <text key={i} className="axis" x={x(i)} y={height - 5} textAnchor={i === 0 ? "start" : i === n - 1 ? "end" : "middle"}>{fmtDay(data[i]!.day, locale)}</text>)}
        {area && <path className="area" d={`${path(data)}L${x(n - 1)},${y(0)}L${x(0)},${y(0)}Z`} />}
        <path className="line" d={path(data)} />
        {second && <path className="line-2" d={path(second.data)} />}
        {h && hover !== null && <>
          <line x1={x(hover)} x2={x(hover)} y1={PAD.t} y2={height - PAD.b} stroke="var(--border-strong)" strokeWidth={1} />
          <circle cx={x(hover)} cy={y(h.value)} r={4.5} fill="var(--fill)" stroke="var(--surface)" strokeWidth={2} />
          {second && <circle cx={x(hover)} cy={y(second.data[hover]?.value ?? 0)} r={4.5} fill="var(--accent)" stroke="var(--surface)" strokeWidth={2} />}
        </>}
      </svg>
      {h && hover !== null && (
        <div className="pointer-events-none absolute top-0 z-10 rounded-lg bg-[var(--float)] px-2.5 py-1.5 text-xs shadow-[var(--e-2)]"
          style={{ left: `${(x(hover) / W) * 100}%`, transform: `translateX(${hover > n / 2 ? "-105%" : "5%"})` }}>
          <p className="text-muted">{fmtDay(h.day, locale)}</p>
          <p className="tabular-nums font-medium">{second ? `${second.firstLabel}: ` : ""}{h.value.toLocaleString(locale)}{unit}</p>
          {second && <p className="tabular-nums font-medium">{second.label}: {(second.data[hover]?.value ?? 0).toLocaleString(locale)}{unit}</p>}
        </div>
      )}
    </figure>
  );
}

/** Columns per day (one series). */
export function Columns({ data, label, height = 120, format }: { data: Point[]; label: string; height?: number; format?: (v: number) => string }) {
  const locale = useLocale();
  const fmt = format ?? ((v: number) => v.toLocaleString(locale));
  const id = useId();
  const max = niceMax(Math.max(1, ...data.map((d) => d.value)));
  const bw = (W - 8) / Math.max(1, data.length);
  return (
    <svg viewBox={`0 0 ${W} ${height}`} className="wk-chart" role="img" aria-labelledby={`${id}-t`}>
      <title id={`${id}-t`}>{label}</title>
      <line className="grid" x1={0} x2={W} y1={height - 1} y2={height - 1} />
      {data.map((d, i) => {
        const h = Math.max(d.value ? 3 : 0, (d.value / max) * (height - 6));
        return (
          <g key={d.day}>
            <rect className="bar" x={4 + i * bw + 1} y={height - 1 - h} width={Math.max(2, bw - 2)} height={h} rx={Math.min(4, bw / 3)} />
            <rect x={4 + i * bw} y={0} width={bw} height={height} fill="transparent"><title>{`${fmtDay(d.day, locale)}: ${fmt(d.value)}`}</title></rect>
          </g>
        );
      })}
    </svg>
  );
}

/** Horizontal bars with labels and values (sorted by the caller). */
export function HBars({ rows, format, label }: { rows: Array<{ label: string; value: number; sub?: string }>; format?: (v: number) => string; label: string }) {
  const locale = useLocale();
  const fmtv = format ?? ((v: number) => v.toLocaleString(locale));
  const max = Math.max(1, ...rows.map((r) => r.value));
  return (
    <div role="list" aria-label={label}>
      {rows.map((r) => (
        <div key={r.label} role="listitem" className="wk-hbar" title={`${r.label}: ${fmtv(r.value)}`}>
          <span className="truncate">{r.label}</span>
          <span className="wk-hbar-track"><i style={{ width: `${(r.value / max) * 100}%` }} /></span>
          <span className="tabular-nums text-end text-muted">{fmtv(r.value)}{r.sub && <span className="text-faint-text"> {r.sub}</span>}</span>
        </div>
      ))}
    </div>
  );
}

export function Sparkline({ values, label, width = 120, height = 32 }: { values: number[]; label: string; width?: number; height?: number }) {
  const max = Math.max(1, ...values);
  const pts = values.map((v, i) => `${((i / Math.max(1, values.length - 1)) * (width - 4) + 2).toFixed(1)},${(height - 2 - (v / max) * (height - 4)).toFixed(1)}`).join(" ");
  return <svg viewBox={`0 0 ${width} ${height}`} width={width} height={height} role="img" aria-label={label}><polyline points={pts} fill="none" stroke="var(--fill)" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" /></svg>;
}
