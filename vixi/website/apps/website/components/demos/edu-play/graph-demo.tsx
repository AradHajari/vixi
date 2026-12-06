"use client";
/**
 * Graph in chat: you ask how a parameter changes a curve, Vixi answers from your textbook (with the page) and puts a
 * live graph in the thread. The sliders really redraw the curve (logic.ts plots it locally). Before you touch them,
 * slider a eases from 1 to 2 once, so a visitor sees that it moves.
 * Copy: demos.eduPlay.graph.
 */
import { useId, useState } from "react";
import { useT } from "@vixi/ui/components/i18n/provider";
import { cx } from "../kit";
import { ease } from "../timeline";
import { evalFn, keyPoints, plot, toPx, type GraphFn } from "./logic";
import { Ask, Cite, PlayWindow, Says, TryHint, usePlayIntro } from "./play-kit";

const V = { xMin: -6.6, xMax: 6.6, yMin: -4, yMax: 4, width: 600, height: 300 };
const T = { ask: 300, say: 1300, graph: 3600, nudge0: 4300, nudge1: 5600, end: 6000 };
const RANGE = { sin: { a: [0.5, 3.5], b: [0.5, 3] }, poly: { a: [-1, 4], b: [1, 1] } } as const;

const fmt = (n: number) => (Math.round(n * 10) / 10).toFixed(1);

function Slider({ name, value, min, max, onChange, testId }: { name: string; value: number; min: number; max: number; onChange: (v: number) => void; testId: string }) {
  const id = useId();
  const fill = ((value - min) / (max - min)) * 100;
  return (
    <div className="flex items-center gap-3">
      <label htmlFor={id} className="w-4 shrink-0 text-[13px] font-semibold italic">{name}</label>
      <input
        id={id} type="range" min={min} max={max} step={0.1} value={value} data-testid={testId}
        onChange={(e) => onChange(Number(e.target.value))}
        className="ep-range" style={{ ["--fill" as string]: `${fill}%` }}
        aria-valuetext={fmt(value)}
      />
      <span className="w-9 shrink-0 text-end text-[12.5px] tabular-nums text-(--d-muted)">{fmt(value)}</span>
    </div>
  );
}

export function GraphDemo({ className }: { className?: string }) {
  const s = useT("demos.eduPlay.graph");
  const { ref, tl } = usePlayIntro(T.end);
  const t = tl.t;
  const [fn, setFn] = useState<GraphFn>("sin");
  const [user, setUser] = useState<{ a?: number; b?: number }>({});
  const touched = user.a !== undefined || user.b !== undefined || fn !== "sin";
  const a = user.a ?? (fn === "sin" ? 1 + ease(t, T.nudge0, T.nudge1) : 1);
  const b = user.b ?? 1;
  const path = plot(fn, a, b, V);
  const pts = keyPoints(fn, a, b).filter((p) => p.x >= V.xMin && p.x <= V.xMax);
  const [ox, oy] = toPx(V, 0, 0);
  const switchFn = (f: GraphFn) => { setFn(f); setUser(f === "sin" ? { a: 2, b: 1 } : { a: 2 }); };
  const formula = fn === "sin" ? `y = ${fmt(a)} · sin(${fmt(b)}x)` : `y = ¼x³ − ${fmt(a)}x`;

  return (
    <PlayWindow id="edu.graph" innerRef={ref} label={s("label")} title={s("title")} pose="idea" className={cx("h-[560px] @container", className)}>
      <div className="flex h-full flex-col gap-3 overflow-hidden px-3.5 pb-3.5 pt-4 @md:px-5">
        <Ask t={t} at={T.ask}>{s("ask")}</Ask>
        {t >= T.say && (
          <div className="dm-rise flex flex-col gap-2">
            <Says t={t} at={T.say} text={fn === "sin" ? s("answer") : s("answerPoly")} />
            {t >= T.graph - 600 && <Cite className="dm-fade self-start">{s("cite")}</Cite>}
          </div>
        )}
        {t >= T.graph && (
          <div className="dm-rise flex min-h-0 flex-1 flex-col rounded-[18px] border border-(--d-line) bg-(--d-paper) p-3 shadow-[var(--d-raise)]" dir="ltr">
            <div className="flex items-center justify-between gap-2">
              <span className="truncate font-mono text-[12.5px]" data-testid="graph-formula">{formula}</span>
              <span role="radiogroup" aria-label={s("family")} className="inline-flex shrink-0 rounded-full bg-(--d-mist) p-0.5 text-[11.5px] font-medium">
                {(["sin", "poly"] as const).map((f) => (
                  <button key={f} type="button" role="radio" aria-checked={fn === f} onClick={() => switchFn(f)}
                    className={cx("rounded-full px-2.5 py-1 dm-t", fn === f ? "bg-(--d-paper) text-(--d-ink) shadow-[var(--d-raise)]" : "text-(--d-muted)")}>
                    {f === "sin" ? "sin" : "x³"}
                  </button>
                ))}
              </span>
            </div>
            <svg viewBox={`0 0 ${V.width} ${V.height}`} className="mt-2 min-h-0 w-full flex-1" preserveAspectRatio="xMidYMid meet" role="img" aria-label={s("graphAlt", { formula })}>
              {[-6, -4, -2, 2, 4, 6].map((x) => { const [px] = toPx(V, x, 0); return <line key={`x${x}`} x1={px} x2={px} y1={0} y2={V.height} stroke="var(--d-line)" strokeWidth="1" />; })}
              {[-3, -2, -1, 1, 2, 3].map((y) => { const [, py] = toPx(V, 0, y); return <line key={`y${y}`} y1={py} y2={py} x1={0} x2={V.width} stroke="var(--d-line)" strokeWidth="1" />; })}
              <line x1={0} x2={V.width} y1={oy} y2={oy} stroke="var(--d-muted)" strokeWidth="1.2" />
              <line y1={0} y2={V.height} x1={ox} x2={ox} stroke="var(--d-muted)" strokeWidth="1.2" />
              {[-6, -4, -2, 2, 4, 6].map((x) => { const [px] = toPx(V, x, 0); return <text key={`l${x}`} x={px} y={oy + 15} fontSize="11" textAnchor="middle" fill="var(--d-muted)">{x}</text>; })}
              {[-2, 2].map((y) => { const [, py] = toPx(V, 0, y); return <text key={`m${y}`} x={ox - 8} y={py + 4} fontSize="11" textAnchor="end" fill="var(--d-muted)">{y}</text>; })}
              <path d={path} fill="none" stroke="var(--d-iris)" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" data-testid="graph-path" />
              {pts.map((p, i) => {
                const [px, py] = toPx(V, p.x, p.y);
                return (
                  <g key={i}>
                    <circle cx={px} cy={py} r="4.5" fill="var(--d-paper)" stroke="var(--d-iris)" strokeWidth="2" />
                    {fn === "sin" && <text x={px + 8} y={py - 8} fontSize="11.5" fill="var(--d-ink)">({fmt(p.x)}, {fmt(evalFn(fn, p.x, a, b))})</text>}
                  </g>
                );
              })}
            </svg>
            <div className="mt-1 flex flex-col gap-0.5">
              <Slider name="a" testId="graph-a" value={a} min={RANGE[fn].a[0]} max={RANGE[fn].a[1]} onChange={(v) => setUser((u) => ({ ...u, a: v }))} />
              {fn === "sin" && <Slider name="b" testId="graph-b" value={b} min={RANGE.sin.b[0]} max={RANGE.sin.b[1]} onChange={(v) => setUser((u) => ({ ...u, b: v }))} />}
            </div>
            <div className="mt-1 flex items-center justify-between gap-2">
              <TryHint hidden={touched}>{s("try")}</TryHint>
              <span className="shrink-0 text-[11.5px] tabular-nums text-(--d-muted)">
                {fn === "sin" ? s("period", { p: fmt((2 * Math.PI) / b) }) : s("roots", { n: pts.length })}
              </span>
            </div>
          </div>
        )}
      </div>
    </PlayWindow>
  );
}
