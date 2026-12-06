"use client";
import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import { Mascot, type Pose } from "@/components/brand/mascot";
import { Icon, type IconName } from "@/components/marketing/icons";
import { StatusBadge } from "@/components/marketing/section";
import { cx } from "@/lib/cx";

type Row = [string, string];
type Sheet = { title: string; ask: string; rows: Row[]; status: string };
export type ReelResult =
  | ({ kind: "compare"; agents: { name: string; tests: string; diff: string; tag: string; win: boolean }[]; testsLabel: string; diffLabel: string; sheet: Sheet })
  | ({ kind: "sheet" } & Sheet)
  | { kind: "list"; title: string; items: { icon: IconName; text: string; tag?: string }[] }
  | { kind: "file"; name: string; meta: string; status: string };
export type ReelSlide = { id: string; pose: Pose; label: string; soon?: string; request: string; steps: string[]; chip?: string; result: ReelResult; done: string };
export type ReelStrings = { label: string; count: string; previous: string; next: string; pause: string; play: string; goTo: string; steps: string };

/** Scene script (ms from the start of a scene). */
const STEP0 = 900;
const STEP_W = 950;
const DUR = 8600;
const fmt = (s: string, v: Record<string, string | number>) => s.replace(/\{(\w+)\}/g, (_, k) => String(v[k] ?? ""));
const at = (ms: number) => ({ "--at": `${ms}ms` }) as CSSProperties;

function Check({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 16 16" className={cx("size-3.5 shrink-0", className)} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="m3.5 8.4 2.9 2.9 6.1-6.6" />
    </svg>
  );
}

function SheetCard({ sheet, delay }: { sheet: Sheet; delay: number }) {
  return (
    <div className="reel-at rounded-[16px] bg-cloud px-3.5 pt-3 ring-1 ring-line sm:px-4" style={at(delay)}>
      <p className="text-[13px] text-muted"><span className="font-semibold text-ink">{sheet.title}</span> · {sheet.ask}</p>
      <dl className="mt-2">
        {sheet.rows.map(([k, v]) => (
          <div key={k} className="flex items-center justify-between gap-3 border-t border-line py-1.5 text-[13px] first:border-t-0">
            <dt className="text-muted">{k}</dt>
            <dd className="truncate text-ink">{v}</dd>
          </div>
        ))}
      </dl>
      <p className="reel-at flex items-center gap-1.5 border-t border-line py-2 text-[13px] font-medium text-success-text" style={at(delay + 650)}>
        <Check /> {sheet.status}
      </p>
    </div>
  );
}

function Result({ r, start }: { r: ReelResult; start: number }) {
  if (r.kind === "compare") {
    return (
      <div className="grid gap-2.5">
        <div className="grid grid-cols-2 gap-2.5">
          {r.agents.map((a, i) => (
            <div key={a.name} className={cx("reel-at rounded-[16px] bg-paper p-2.5 text-[12.5px]", a.win ? "ring-2 ring-success/70" : "ring-1 ring-line")} style={at(start + i * 140)}>
              <p className="flex items-center gap-2 text-[13.5px] font-medium text-ink">
                <span className="inline-grid size-6 place-items-center rounded-md bg-mist"><Icon name={i === 0 ? "asterisk" : "braces"} className="size-3.5" /></span>
                {a.name}
              </p>
              <p className="mt-2 flex justify-between text-muted">{r.testsLabel}<span className="font-medium text-success-text">{a.tests}</span></p>
              <p className="mt-1 flex justify-between text-muted">{r.diffLabel}<span className="font-medium tabular-nums text-ink">{a.diff}</span></p>
              <span className={cx("mt-2 inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11.5px] font-medium", a.win ? "bg-success-soft text-success-text" : "bg-mist text-muted")}>
                {a.win && <Check className="size-3" />}{a.tag}
              </span>
            </div>
          ))}
        </div>
        <SheetCard sheet={r.sheet} delay={start + 400} />
      </div>
    );
  }
  if (r.kind === "sheet") return <SheetCard sheet={r} delay={start} />;
  if (r.kind === "file") {
    return (
      <div className="reel-at rounded-[16px] p-3.5 ring-1 ring-line" style={at(start)}>
        <div className="flex items-center gap-3">
          <span className="inline-grid size-10 place-items-center rounded-lg bg-danger-soft text-[10px] font-bold text-danger-text">PDF</span>
          <span className="min-w-0">
            <span className="block truncate text-[14px] font-medium text-ink">{r.name}</span>
            <span className="block truncate text-[12px] text-muted">{r.meta}</span>
          </span>
        </div>
        <p className="reel-at mt-3 flex items-center gap-1.5 border-t border-line pt-2.5 text-[13px] font-medium text-success-text" style={at(start + 600)}><Check /> {r.status}</p>
      </div>
    );
  }
  return (
    <div className="reel-at rounded-[16px] p-3.5 ring-1 ring-line" style={at(start)}>
      <p className="text-[13px] font-semibold text-ink">{r.title}</p>
      <ul className="mt-2 grid gap-1.5">
        {r.items.map((it, i) => (
          <li key={it.text} className="reel-at flex items-center gap-2.5 text-[13px]" style={at(start + 150 + i * 120)}>
            <span className="inline-grid size-7 shrink-0 place-items-center rounded-lg bg-mist text-ink"><Icon name={it.icon} className="size-3.5" /></span>
            <span className="min-w-0 flex-1 truncate text-ink">{it.text}</span>
            {it.tag && <span className="shrink-0 rounded-full bg-mist px-2 py-0.5 text-[11.5px] font-medium text-muted">{it.tag}</span>}
          </li>
        ))}
      </ul>
    </div>
  );
}

function Scene({ s, stepsLabel }: { s: ReelSlide; stepsLabel: string }) {
  const resultAt = STEP0 + s.steps.length * STEP_W + 200;
  return (
    <div className="reel-scene flex flex-col gap-3">
      <p className="ms-auto max-w-[88%] text-pretty rounded-[20px] rounded-ee-[6px] bg-bubble px-4 py-2.5 text-[15px] leading-[21px] text-bubble-fg sm:text-[16px] sm:leading-[22px]">{s.request}</p>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <ul className="flex flex-wrap items-center gap-1.5" aria-label={fmt(stepsLabel, { count: s.steps.length })}>
          {s.steps.map((step, k) => {
            const start = STEP0 + k * STEP_W;
            return (
              <li key={step} className="reel-at inline-flex items-center gap-1.5 rounded-full bg-mist px-2.5 py-1 text-[12.5px] text-muted" style={{ ...at(start), "--done": `${start + STEP_W}ms` } as CSSProperties}>
                <span className="relative inline-grid size-3.5 place-items-center">
                  <span className="reel-spin reel-dot absolute" aria-hidden />
                  <Check className="reel-check size-3.5 text-success-text" />
                </span>
                {step}
              </li>
            );
          })}
        </ul>
        {s.chip && (
          <span className="reel-at hidden items-center gap-1 rounded-full bg-accent-soft sm:inline-flex px-2.5 py-1 text-[12px] font-medium text-iris-ink dark:text-iris" style={at(resultAt - 150)}>
            <Icon name="spark" className="size-3" />{s.chip}
          </span>
        )}
      </div>
      <Result r={s.result} start={resultAt} />
      <p className="reel-at flex items-center gap-2 text-[14px] font-medium text-success-text" style={at(resultAt + 1100)}>
        <span className="inline-grid size-5 place-items-center rounded-md bg-success-soft"><Check className="size-3" /></span>
        {s.done}
      </p>
    </div>
  );
}

/**
 * The hero reel: one product window that plays a condensed demo per feature, back to back, with story-style
 * progress segments. Autoplays only on screen and in a visible tab; pauses on hover, keyboard focus or the pause
 * button. Reduced motion: no autoplay, each scene shows its finished state, prev/next step through.
 */
export function HeroReel({ slides, strings }: { slides: ReelSlide[]; strings: ReelStrings }) {
  const [idx, setIdx] = useState(0);
  const [inView, setInView] = useState(false);
  const [hover, setHover] = useState(false);
  const [userPaused, setUserPaused] = useState(false);
  const [hidden, setHidden] = useState(false);
  const [still, setStill] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const elapsed = useRef({ idx: 0, ms: 0 });
  const total = slides.length;
  const paused = still || !inView || hover || userPaused || hidden;

  useEffect(() => {
    const mq = matchMedia("(prefers-reduced-motion: reduce)");
    const sync = () => setStill(mq.matches);
    sync();
    mq.addEventListener("change", sync);
    const onVis = () => setHidden(document.hidden);
    document.addEventListener("visibilitychange", onVis);
    const el = root.current;
    const io = el ? new IntersectionObserver(([e]) => setInView(!!e?.isIntersecting), { threshold: 0.25 }) : null;
    if (el && io) io.observe(el);
    return () => { mq.removeEventListener("change", sync); document.removeEventListener("visibilitychange", onVis); io?.disconnect(); };
  }, []);

  const go = useCallback((n: number) => { elapsed.current = { idx: -1, ms: 0 }; setIdx(((n % total) + total) % total); }, [total]);

  // Advance after the scene's remaining time; pausing banks the time already played.
  useEffect(() => {
    if (paused) return;
    const started = performance.now();
    const base = elapsed.current.idx === idx ? elapsed.current.ms : 0;
    elapsed.current = { idx, ms: base };
    const id = window.setTimeout(() => go(idx + 1), Math.max(0, DUR - base));
    return () => {
      window.clearTimeout(id);
      // Bank the time played only if this scene is still the current one (go() marks a scene change).
      if (elapsed.current.idx !== -1) elapsed.current = { idx, ms: base + performance.now() - started };
    };
  }, [paused, idx, go]);

  const s = slides[idx]!;
  const btn = "inline-flex size-11 items-center justify-center rounded-full text-muted transition-colors hover:bg-mist hover:text-ink";
  return (
    <div
      ref={root}
      role="region"
      aria-roledescription="carousel"
      aria-label={strings.label}
      className="reel"
      data-paused={paused}
      data-still={still || undefined}
      style={{ "--reel-dur": `${DUR}ms` } as CSSProperties}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      onFocus={() => setHover(true)}
      onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setHover(false); }}
    >
      <div className="flex gap-1.5 px-5 pt-5" aria-hidden>
        {slides.map((x, i) => (
          <span key={x.id + (i === idx ? `-${idx}` : "")} className="reel-seg" data-state={i < idx || (still && i === idx) ? "done" : i === idx ? "run" : "idle"}><span /></span>
        ))}
      </div>
      <div className="flex items-center gap-2.5 px-5 pb-3 pt-3.5">
        <Mascot pose={s.pose} size={36} className="-my-1" />
        <span className="truncate text-[15px] font-semibold tracking-[-0.01em] text-ink" aria-live={userPaused || still ? "polite" : "off"}>{s.label}</span>{s.soon && <StatusBadge status="soon" className="shrink-0">{s.soon}</StatusBadge>}
        <span className="ms-auto shrink-0 text-[12.5px] tabular-nums text-muted">{fmt(strings.count, { n: idx + 1, total })}</span>
        <div className="-me-2.5 flex">
          <button type="button" className={btn} onClick={() => go(idx - 1)} aria-label={strings.previous}>
            <svg viewBox="0 0 16 16" className="size-3.5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M10 3 5 8l5 5" /></svg>
          </button>
          {!still && (
            <button type="button" className={btn} onClick={() => setUserPaused((p) => !p)} aria-label={userPaused ? strings.play : strings.pause}>
              <svg viewBox="0 0 16 16" className="size-3" fill="currentColor" aria-hidden>{userPaused ? <path d="M4.5 2.8v10.4L13 8z" /> : <path d="M4 2.5h2.6v11H4zM9.4 2.5H12v11H9.4z" />}</svg>
            </button>
          )}
          <button type="button" className={btn} onClick={() => go(idx + 1)} aria-label={strings.next}>
            <svg viewBox="0 0 16 16" className="size-3.5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="m6 3 5 5-5 5" /></svg>
          </button>
        </div>
      </div>
      <div className="relative min-h-0 flex-1 overflow-hidden px-5 pb-5">
        <Scene key={`${s.id}-${idx}`} s={s} stepsLabel={strings.steps} />
      </div>
    </div>
  );
}
