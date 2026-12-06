"use client";
/**
 * The coding demo (code.a) with a working engine switch (D2, round 3). A segmented control picks the take:
 * Claude Code, Codex or Compare. Switching restarts that take from the moment your request is sent, with a
 * crossfade. Untouched, the takes play in turn (Claude Code → Codex → Compare); once you pick one it loops.
 * In Compare you pick the fix that becomes the PR (or Vixi's pick plays if you don't).
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useT } from "@vixi/ui/components/i18n/provider";
import { Ico } from "./icons";
import { ChatPane, TutiFigure, cx } from "./kit";
import { PhoneFrame } from "./phone";
import { useInView, usePageVisible, useReducedMotion } from "./hooks";
import { CompareSurface } from "./compare-view";
import { ENGINE_NAME, type CodeEngine } from "./code-term";
import { codeCart } from "./scenarios/code-cart";
import { scenarioMeta } from "./scenarios/meta";
import type { ChatScript } from "./kit";

export type CodeMode = CodeEngine | "compare";
const MODES: CodeMode[] = ["claude", "codex", "compare"];

/* ---------- a seekable film clock (same rules as useTimeline: plays only in view, tab visible, not paused) ---------- */

import { PACE, bindHoverSpeed } from "./timeline";

function useFilm(ref: React.RefObject<Element | null>, duration: number, onEnd: () => void) {
  const reduced = useReducedMotion();
  const visible = usePageVisible();
  const inView = useInView(ref, 0.25);
  const [t, setT] = useState(0);
  const [paused, setPaused] = useState(false);
  const tRef = useRef(0);
  const pub = useRef(0);
  const dur = useRef(duration);
  const speed = useRef(1);
  useEffect(() => bindHoverSpeed(ref.current, (v) => { speed.current = v; }), [ref]);
  const end = useRef(onEnd);
  useEffect(() => { dur.current = duration; end.current = onEnd; });
  const seek = useCallback((v: number) => { tRef.current = v; pub.current = v; setT(v); }, []);
  const running = !reduced && !paused && inView && visible;
  useEffect(() => {
    if (!running) return;
    let raf = 0;
    let last = performance.now();
    const tick = (now: number) => {
      const dt = Math.min(100, now - last);
      last = now;
      const next = tRef.current + (dt * speed.current) / PACE;
      if (next >= dur.current) { tRef.current = dur.current; end.current(); }
      else {
        tRef.current = next;
        if (Math.floor(next / 40) !== Math.floor(pub.current / 40)) { pub.current = next; setT(next); }
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [running]);
  // Leaving the viewport rewinds, so the film starts fresh next time.
  const was = useRef(false);
  useEffect(() => {
    if (reduced) return;
    if (was.current && !inView && !paused) seek(0);
    was.current = inView;
  }, [inView, reduced, paused, seek]);
  return { t: reduced ? duration : t, reduced, playing: running, paused, setPaused, seek, tRef };
}

/* ---------- the segmented control ---------- */

function Segments({ mode, onMode, className }: { mode: CodeMode; onMode: (m: CodeMode) => void; className?: string }) {
  const ui = useT("demos.code");
  const LABEL: Record<CodeMode, string> = { claude: ENGINE_NAME.claude, codex: ENGINE_NAME.codex, compare: ui("mode.compare") };
  const box = useRef<HTMLDivElement>(null);
  const [thumb, setThumb] = useState<{ x: number; w: number } | null>(null);
  useLayoutEffect(() => {
    const el = box.current?.querySelector<HTMLElement>(`[data-mode="${mode}"]`);
    if (!el) return;
    const on = () => setThumb({ x: el.offsetLeft, w: el.offsetWidth });
    on();
    const ro = new ResizeObserver(on);
    ro.observe(box.current!);
    return () => ro.disconnect();
  }, [mode]);
  const keys = (e: React.KeyboardEvent) => {
    const i = MODES.indexOf(mode);
    // In RTL the row reads right to left, so → moves back.
    const rtl = getComputedStyle(e.currentTarget).direction === "rtl";
    const fwd = rtl ? "ArrowLeft" : "ArrowRight";
    const back = rtl ? "ArrowRight" : "ArrowLeft";
    if (e.key === fwd || e.key === "ArrowDown") { e.preventDefault(); onMode(MODES[(i + 1) % MODES.length]); }
    if (e.key === back || e.key === "ArrowUp") { e.preventDefault(); onMode(MODES[(i + MODES.length - 1) % MODES.length]); }
  };
  return (
    <div ref={box} role="radiogroup" aria-label={ui("mode.label")} onKeyDown={keys}
      className={cx("cd-seg relative inline-flex rounded-full bg-(--d-mist) p-[3px] ring-1 ring-inset ring-(--d-line)", className)}>
      <span aria-hidden className="cd-thumb absolute inset-y-[3px] left-0 rounded-full bg-(--d-paper) shadow-[0_1px_2px_rgba(15,15,30,.12),0_2px_8px_-2px_rgba(15,15,30,.12)]"
        style={thumb ? { width: thumb.w, transform: `translateX(${thumb.x}px)` } : { opacity: 0 }} />
      {MODES.map((m) => (
        <button key={m} type="button" role="radio" aria-checked={mode === m} tabIndex={mode === m ? 0 : -1} data-mode={m}
          onClick={() => onMode(m)}
          className={cx("cd-segbtn relative z-10 inline-flex h-7 items-center rounded-full px-3 text-[12.5px] font-medium whitespace-nowrap focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-(--d-iris) @md:px-3.5",
            mode === m ? "text-(--d-ink)" : "text-(--d-muted) hover:text-(--d-ink)")}>
          {LABEL[m]}
        </button>
      ))}
    </div>
  );
}

/* ---------- crossfade between takes ---------- */

type Frame = { key: string; node: ReactNode };
function Crossfade({ k, children, className }: { k: string; children: ReactNode; className?: string }) {
  const last = useRef<Frame>({ key: k, node: children });
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [prev, setPrev] = useState<Frame | null>(null);
  useLayoutEffect(() => {
    if (last.current.key !== k) {
      setPrev(last.current);
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => setPrev(null), 340);
    }
    last.current = { key: k, node: children };
  });
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  return (
    <div className={cx("grid grid-cols-[minmax(0,1fr)] grid-rows-[minmax(0,1fr)]", className)}>
      {prev && <div key={`o-${prev.key}`} aria-hidden inert className="cd-out pointer-events-none min-h-0 [grid-area:1/1]">{prev.node}</div>}
      <div key={k} className={cx("min-h-0 [grid-area:1/1]", prev && "cd-in")}>{children}</div>
    </div>
  );
}

/* ---------- the demo ---------- */

export type CodeDemoProps = { variant?: "window" | "phone"; className?: string; autoplay?: boolean;
  /** Galleries: called when the last take (Compare) ends untouched, instead of starting over. */
  onEnd?: () => void };

export function CodeDemo({ variant = "window", className, onEnd }: CodeDemoProps) {
  const tr = useT();
  const ui = tr.sub("demos.code");
  const { CART_START, CODE_TAKES, COMPARE, COMPARE_DURATION, compareChat } = codeCart(tr);
  const ref = useRef<HTMLDivElement>(null);
  const [mode, setMode] = useState<CodeMode>("claude");
  const [touched, setTouched] = useState(false);
  const [pick, setPick] = useState<CodeEngine | null>(null);
  const [run, setRun] = useState(0); // bumps on every (re)start, so the crossfade fires even on the same take
  const duration = mode === "compare" ? COMPARE_DURATION : CODE_TAKES[mode].duration;
  const film = useFilm(ref, duration, () => {
    if (touched) { setPick(null); setRun((r) => r + 1); film.seek(CART_START); return; }
    const next = MODES[(MODES.indexOf(mode) + 1) % MODES.length];
    if (onEnd && next === MODES[0]) { onEnd(); return; }
    setMode(next); setPick(null); setRun((r) => r + 1); film.seek(next === "claude" ? 0 : CART_START);
  });
  const t = film.t;

  const choose = useCallback((m: CodeMode) => {
    setTouched(true);
    setPick(null);
    setMode(m);
    setRun((r) => r + 1);
    film.seek(CART_START);
    film.setPaused(false);
  }, [film, CART_START]);

  const onPick = useCallback((e: CodeEngine) => {
    setTouched(true);
    setPick(e);
    // Picking is the PR approval: jump to the moment it lands (or replay the ending with the new pick).
    if (film.tRef.current < COMPARE.pickAt || pick !== e) film.seek(COMPARE.pickAt);
    film.setPaused(false);
  }, [film, pick, COMPARE.pickAt]);

  const eff: CodeEngine = pick ?? "claude";
  const chat: ChatScript = mode === "compare" ? compareChat(eff, pick !== null, onPick) : CODE_TAKES[mode].chat;
  const Surface = mode === "compare" ? null : CODE_TAKES[mode].Surface;
  const meta = scenarioMeta("code.a", tr);
  const label = ui("demoLabel", { title: meta.title, prompt: meta.prompt });
  const k = `${mode}-${run}`;

  const playBtn = (
    <button type="button" onClick={() => film.setPaused(!film.paused)} hidden={film.reduced}
      className="-me-2 inline-flex size-11 items-center justify-center rounded-full text-(--d-muted) transition-colors hover:bg-(--d-mist) hover:text-(--d-ink) focus-visible:outline-2 focus-visible:outline-(--d-iris) sm:me-0 sm:size-7"
      aria-label={film.playing ? ui("pause") : ui("play")}>
      <Ico name={film.playing ? "pause" : "play"} size={13} stroke={2.4} />
    </button>
  );

  if (variant === "phone") {
    return (
      <div ref={ref} className={cx("dm @container flex flex-col items-center gap-4 pt-1", className)} data-demo="code" data-scenario="a" data-mode={mode} role="group" aria-roledescription="demo" aria-label={label}>
        <div className="flex items-center gap-1"><Segments mode={mode} onMode={choose} />{playBtn}</div>
        <PhoneFrame width={320}>
          <div className="flex h-full flex-col">
            <div className="flex h-11 shrink-0 items-center gap-2 border-b border-(--d-line) px-3">
              <Ico name="chevron" size={16} className="rotate-180 text-(--d-muted) rtl:rotate-0" />
              <span className="flex flex-1 items-center justify-center gap-1.5 text-[14px] font-semibold"><TutiFigure size={32} pose="code" className="-my-1" />Vixi</span>
              <Ico name="dots" size={16} className="text-(--d-muted)" stroke={3} />
            </div>
            <Crossfade k={k} className="min-h-0 flex-1">
              <ChatPane script={chat} t={t} phone interactive={mode === "compare"} className="h-full min-h-0 pb-3" />
            </Crossfade>
          </div>
        </PhoneFrame>
      </div>
    );
  }

  return (
    <div ref={ref} className={cx("dm @container w-full", className)} data-demo="code" data-scenario="a" data-mode={mode}>
      <div className="dm-card flex h-[680px] flex-col @3xl:h-[600px]" role="group" aria-roledescription="demo" aria-label={label}>
        <div className="relative flex h-12 shrink-0 items-center gap-2 border-b border-(--d-line) bg-(--d-cloud) px-3 @md:px-4">
          <span className="hidden gap-1.5 @md:flex" aria-hidden>{[0, 1, 2].map((i) => <span key={i} className="size-[10px] rounded-full bg-(--d-line)" />)}</span>
          <div className="no-scrollbar flex min-w-0 flex-1 justify-start overflow-x-auto @md:absolute @md:inset-x-28 @md:justify-center">
            <Segments mode={mode} onMode={choose} />
          </div>
          <span className="ms-auto flex shrink-0 items-center">{playBtn}</span>
        </div>
        <Crossfade k={k} className="min-h-0 flex-1">
          <div className="grid h-full min-h-0 grid-cols-[minmax(0,1fr)] grid-rows-[310px_minmax(0,1fr)] @3xl:grid-cols-[minmax(320px,38%)_minmax(0,1fr)] @3xl:grid-rows-1">
            <ChatPane script={chat} t={t} interactive={mode === "compare"} className="border-b border-(--d-line) bg-(--d-paper) @3xl:border-b-0 @3xl:border-e" />
            <div className="dm-pane relative min-h-0 overflow-hidden bg-(--d-mist)" aria-hidden={mode === "compare" ? undefined : true} inert={mode !== "compare"}>
              {mode === "compare" ? <CompareSurface t={t} pick={eff} picked={pick !== null} onPick={onPick} /> : Surface && <Surface t={t} />}
            </div>
          </div>
        </Crossfade>
      </div>
    </div>
  );
}
