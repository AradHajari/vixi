"use client";
// A ```graph or ```chart fence in a reply: skeleton while it streams, the interactive graph or data chart once it
// closes, and the code plus a friendly error when the spec is invalid (never a crash). A ```graph fence that holds
// chart data draws as a chart (parseVisual).
import { Component, useContext, useMemo, useRef, type ReactNode } from "react";
import { parseVisual, type ChartWarning, type VisualParse } from "@hermes/client/edu";
import { Skeleton } from "../../ui";
import { useT } from "../../i18n/provider";
import { LearnGlyph } from "../ui/glyphs";
import { ChartView } from "./chart-view";
import { CompactVisual } from "./compact";
import { VisualHead, useWidth } from "./frame";
import { chartHeight } from "./logic";
import { GraphView } from "./graph-view";

export function GraphBlock({ body, lang = "graph", complete, parsed }: { body: string; lang?: string; complete: boolean; parsed?: VisualParse | null }) {
  const t = useT("app.learn.graph");
  // Charts are re-parsed here so the merged pie slice ("Other") and the normaliser's notes are in the user's language.
  const r = useMemo(() => {
    if (!complete) return null;
    if (parsed && !(parsed.ok && parsed.kind === "chart")) return parsed;
    return parseVisual(lang, body, { otherLabel: t("other"), say: ({ code, ...vars }: ChartWarning) => t(`warn.${code}`, vars) });
  }, [complete, parsed, lang, body, t]);
  if (!r) return lang === "chart" ? <ChartSkeleton type={streamingType(body)} body={body} /> : <GraphSkeleton />;
  if (!r.ok) return <GraphError body={body} error={r.error} kind={r.kind ?? (lang === "chart" ? "chart" : "graph")} />;
  return (
    <GraphBoundary body={body}>
      {r.kind === "chart" ? <ChartView spec={r.spec} warnings={r.warnings} /> : <GraphView spec={r.spec} warnings={r.warnings} />}
    </GraphBoundary>
  );
}

const SkeletonHead = () => <VisualHead title={<Skeleton className="h-3.5 w-36" />} />;

export function GraphSkeleton() {
  const t = useT("app.learn.graph");
  return (
    <div className="card my-3 overflow-hidden" data-testid="graph-skeleton" aria-busy="true" aria-label={t("drawing")}>
      <SkeletonHead />
      <div className="skel relative h-56 !rounded-none">
        <svg viewBox="0 0 400 200" preserveAspectRatio="none" className="absolute inset-0 size-full" aria-hidden>
          <path d="M0 100H400M200 0V200" stroke="var(--border)" fill="none" vectorEffect="non-scaling-stroke" />
          <path d="M0 140C60 40 120 40 200 100S340 160 400 60" stroke="var(--border-strong)" strokeWidth="2" fill="none" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
        </svg>
      </div>
    </div>
  );
}

const SKELETON_BARS = [0.55, 0.8, 0.4, 0.95, 0.65];

/** The `"type"` of a chart fence that is still streaming (the pie box is a different height). */
const streamingType = (body: string) => /"type"\s*:\s*"(\w+)"/.exec(body)?.[1]?.toLowerCase();

/** Same height as the finished chart (its box, plus the Show data row), so nothing jumps when the fence closes. */
export function ChartSkeleton({ type, body = "" }: { type?: string; body?: string }) {
  const t = useT("app.learn.graph");
  const box = useRef<HTMLDivElement>(null);
  const compact = useContext(CompactVisual);
  const width = useWidth(box, 560);
  const pie = type === "pie" || type === "donut" || type === "doughnut";
  const height = chartHeight(width, false, 800, pie ? "pie" : "bar", compact);
  return (
    <div className="my-3" data-testid="chart-skeleton" aria-busy="true" aria-label={t("drawingChart")}>
      <div className="card overflow-hidden">
        <SkeletonHead />
        {/* The measured box has no padding (as the real chart's), so the height equals the finished chart's. */}
        <div ref={box} className="w-full border-t border-border" style={{ height: height + 1 }}>
          <div className="flex size-full items-end justify-around gap-3 px-8 pb-6 pt-8">
            {SKELETON_BARS.map((h, i) => (
              <span key={i} className="skel w-full max-w-12 !rounded-b-none" style={{ height: `${h * 100}%` }} />
            ))}
          </div>
        </div>
        {/* The legend row (pies and several series) and the caption, when the streamed part already shows them. */}
        {(pie || (body.match(/"name"\s*:/g)?.length ?? 0) > 1) && <div aria-hidden className="border-t border-border" style={{ height: 41 }} />}
        {/"caption"\s*:/.test(body) && <div aria-hidden className="border-t border-border" style={{ height: 33 }} />}
        <div className="border-t border-border px-2 py-1.5" aria-hidden>
          <span className="btn btn-ghost btn-sm invisible">{t("showData")}</span>
        </div>
      </div>
      <p className="invisible mt-1.5 px-1 text-xs max-sm:hidden" aria-hidden>{t("chartHint")}</p>
    </div>
  );
}

export function GraphError({ body, error, kind = "graph" }: { body: string; error: string | null; kind?: "graph" | "chart" }) {
  const t = useT("app.learn.graph");
  const msg = error ?? t("unexpected");
  return (
    <div className="my-3" data-testid="graph-error">
      <p role="alert" dir="auto" className="flex items-start gap-1.5 px-1 text-fs-13 text-danger-text"><LearnGlyph name="info" className="mt-0.5 size-3.5 shrink-0" />{kind === "chart" ? t("drawChartError", { error: msg }) : t("drawError", { error: msg })}</p>
      <details className="group mt-2">
        <summary className="cursor-pointer select-none px-1 text-xs text-muted marker:text-faint-text hover:text-text">{t("more.showSpec")}</summary>
        <pre className="mt-2 max-h-64 overflow-auto rounded-xl border border-border bg-[var(--code-bg)] px-3.5 py-3 font-mono text-xs leading-relaxed" dir="ltr"><code>{body}</code></pre>
      </details>
    </div>
  );
}

/** Any render-time throw inside the graph or chart falls back to the code block. */
class GraphBoundary extends Component<{ body: string; children: ReactNode }, { error: string | null }> {
  state = { error: null as string | null };
  static getDerivedStateFromError(e: unknown) { return { error: e instanceof Error ? e.message : "" }; }
  render() { return this.state.error !== null ? <GraphError body={this.props.body} error={this.state.error || null} /> : this.props.children; }
}
