"use client";
import { useT } from "@vixi/ui/components/i18n/provider";
import { memo, type ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { Ico } from "./icons";
import { HiddenPane, StepPill, StepsStrip, TutiFigure, cx, type ChatStep } from "./kit";
import { demoMeta } from "./types";
import { ENGAGE_EVENT, ENGAGE_IDLE, useInView, usePageVisible, useReducedMotion } from "./hooks";
import { Clock, bindHoverSpeed } from "./timeline";
import { reelOf, scenarioMeta, type Reel, type ScenarioId } from "./scenarios";
import { REEL_ACT } from "./scenarios/reel-kit";
import { HOME_USAGE } from "./usage";
import { heroFilms, type HeroFilm } from "./reel-films";

/**
 * Scene rhythm (script ms, local to each scene; the clock plays them PACE x slower, see timeline.ts: wall = script * 1.4). The request is on screen from the first frame and Vixi waits a beat
 * (~1.5 s on screen) so it can be read; two literal steps tick through; the result card lands, its action is tapped
 * (REEL_ACT.at after the card), and the finished state holds ~3.6 s; then the next scene crossfades in.
 * `hold` covers the tap and that final dwell, so a scene is `result + hold + read`.
 */
export const REEL_TIMING = { step1: 1100, done1: 2050, step2: 2050, done2: 3000, result: 3100, hold: REEL_ACT.at + 2600, swap: 320 } as const;
const sceneLength = (r: Reel) => REEL_TIMING.result + REEL_TIMING.hold + (r.read ?? 0);

type Item = { id: ScenarioId; reel: Reel; start: number; dur: number; steps: ChatStep[] };

/** One scene of the reel shell: v2 films (reel-films.tsx) and the legacy scenario reels both become one of these. */
type Film = HeroFilm & { legacy: boolean; start: number };

function Body({ item, at, still }: { item: Item; at: number; still: boolean }) {
  const T = REEL_TIMING;
  const tr = useT("demos.reel");
  const r = item.reel;
  return (
    <>
      <p className="ms-auto max-w-[88%] shrink-0 text-pretty rounded-[20px] rounded-ee-[6px] bg-(--d-ink) px-3.5 py-2 text-[14.5px] leading-[20px] text-(--d-on-ink) sm:px-4 sm:py-2.5 sm:text-[16px] sm:leading-[22px]">{r.request}</p>
      <ul className="flex min-w-0 shrink-0 flex-col items-stretch gap-1.5" aria-label={tr("steps")}>
        {(() => { const vis = item.steps.filter((s) => at >= s.at); return vis.length >= 2 && at >= T.result && vis.every((s) => at >= s.done) ? <StepsStrip steps={vis} /> : vis.map((s) => <StepPill key={s.label} s={s} t={at} />); })()}
      </ul>
      <div className={cx("shrink-0", at >= T.result ? !still && "dm-reel-card" : "invisible")}>{at >= T.result || still ? r.result(still ? 1e6 : at - T.result) : null}</div>
    </>
  );
}

const COL = "flex flex-col gap-3.5 [grid-area:1/1] sm:gap-4";

/** The finished frames of all scenes, invisible, stacked in one cell: they size the shared slot (memoised: static). */
const Slot = memo(function Slot({ items }: { items: Item[] }) {
  return <>{items.map((x) => <div key={x.id} aria-hidden inert className={cx(COL, "invisible")}><Body item={x} at={1e6} still /></div>)}</>;
});

function Scene({ film, lt, phase }: { film: Film; lt: number; phase: "in" | "out" | "still" }) {
  // Hidden from assistive tech: the animated frames change many times a second; the sr-only line below describes the scene.
  // Not inert while on screen: the "N steps" line answers clicks (HiddenPane keeps it out of the tab order). The scene
  // that is fading out is inert, so it never takes a click meant for the one fading in. tabIndex -1: the scene scrolls
  // (overflow-y-auto), and Chrome puts a scroller with no tabbable children in the tab order, which would land keyboard
  // focus on this aria-hidden box.
  // Legacy scenes: one fixed slot for every scene (the finished frames of ALL scenes sit invisible in the same grid
  // cell), so nothing moves while steps and the result mount. v2 films are top-aligned and fill the card.
  return (
    <div className={cx("absolute inset-0 px-4 pb-5 sm:px-5", film.legacy ? "grid overflow-y-auto overflow-x-hidden pb-6 [align-content:start] sm:pb-7" : "flex flex-col gap-2 overflow-y-auto overflow-x-hidden overscroll-contain [scrollbar-width:thin]", phase === "in" && "dm-reel-in", phase === "out" && "dm-reel-out")} aria-hidden inert={phase === "out"} tabIndex={-1}>
      <HiddenPane.Provider value>{film.render(lt, phase === "still")}</HiddenPane.Provider>
    </div>
  );
}

/** The feature name, pose and count above the scene; it crossfades with the scene content (same timing as the scene). */
function Label({ film, n, total, phase }: { film: Film; n: number; total: number; phase: "in" | "out" | "still" }) {
  const tr = useT();
  return (
    <span className={cx("flex min-w-0 items-center gap-2.5 [grid-area:1/1]", phase === "in" && "dm-reel-in", phase === "out" && "dm-reel-out")} aria-hidden={phase === "out" || undefined}>
      <TutiFigure size={32} pose={demoMeta(film.demo).pose} className="-my-1" />
      <span className="truncate text-[14px] font-semibold tracking-[-0.01em]">{film.label}</span>
      <span className="ms-auto shrink-0 text-[12px] tabular-nums text-(--d-muted)" aria-hidden>{tr("demos.reel.count", { n, total })}</span>
    </span>
  );
}

/** The legacy (round 1-5) reel: two literal steps and one small result card per scenario. Kept for reuse; not on the page. */
function legacyFilms(ids: readonly ScenarioId[], tr: ReturnType<typeof useT>): Film[] {
  let acc = 0;
  const items: Item[] = ids.map((id) => {
    const reel = reelOf(id, tr);
    const T = REEL_TIMING;
    // Two steps share the 1.1 to 3.0 s window; a third (two quick checks, then memory) splits it in thirds.
    const w = reel.steps.length === 3 ? 633 : 950;
    const steps: ChatStep[] = reel.steps.map((label, k) => ({ label, at: T.step1 + k * w, done: T.step1 + (k + 1) * w }));
    const it = { id, reel, start: acc, dur: sceneLength(reel), steps };
    acc += it.dur;
    return it;
  });
  return items.map((x) => ({
    id: x.id, demo: scenarioMeta(x.id, tr).demo, label: x.reel.label, title: scenarioMeta(x.id, tr).title, dur: x.dur, start: x.start, legacy: true,
    sr: tr("demos.reel.srScene", { label: x.reel.label, request: x.reel.request, steps: x.reel.steps.join(". ") }),
    render: (lt, still) => (
      <>
        <Slot items={items} />
        <div className={cx(COL, "self-start")}><Body item={x} at={lt} still={still} /></div>
      </>
    ),
  }));
}

/** Hero reel v2 (components/demos/reel-films.tsx): six scripted mini-films of combined workflows, each ~16 s. Kept for later; the hero plays the short reel below. */
export function HeroReelV2({ className }: { className?: string }) {
  return <ReelShell className={className} />;
}

/** The short reel over the scenario `reel` sub-objects (HOME_USAGE.hero): the hero's reel. */
export function LegacyHeroReel({ ids, className }: HeroReelProps & { ids: readonly ScenarioId[] }) {
  return <ReelShell className={className} legacyIds={ids} />;
}

/** The hero reel: the short feature reel (one condensed micro-demo per feature, HOME_USAGE.hero). */
export function HeroReel({ ids, className }: HeroReelProps) {
  return <ReelShell className={className} legacyIds={ids} />;
}

export type HeroReelProps = { ids?: readonly ScenarioId[]; className?: string };

/**
 * The hero's feature reel: one compact window that plays a condensed micro-demo per feature, back to back, with
 * story-style progress segments on top. Click a segment to jump; it pauses on keyboard focus, off screen and in a
 * hidden tab. Reduced motion: a manual stepper over each scene's finished frame. Fixed height and one fixed content slot for all scenes: no shift.
 */
function ReelShell({ className, legacyIds }: { className?: string; legacyIds?: readonly ScenarioId[] }) {
  const tr = useT();
  const items = useMemo<Film[]>(() => {
    if (legacyIds) return legacyFilms(legacyIds, tr);
    // The hero: the four v2 films (bug with two agents, Mom’s birthday, trip, shop) replace their earlier short versions; the other short scenario reels stay.
    const v2 = new Map<string, HeroFilm>(heroFilms(tr).map((f) => [f.id.replace("hero.", ""), f]));
    const old = new Map<string, Film>(legacyFilms(["payments.b", "slack.b", "calendar.b", "email.b"], tr).map((f) => [f.id, f]));
    const order = ["code", "dinner", "payments.b", "slack.b", "calendar.b", "trip", "shop", "airport", "email.b"];
    let acc = 0;
    return order.flatMap((id) => { const f = v2.get(id) ?? old.get(id); if (!f) return []; const it: Film = { ...f, legacy: "legacy" in f ? (f as Film).legacy : false, start: acc }; acc += f.dur; return [it]; });
  }, [legacyIds, tr]);
  const total = items.reduce((s, x) => s + x.dur, 0);

  const ref = useRef<HTMLDivElement>(null);
  const reduced = useReducedMotion();
  const visible = usePageVisible();
  const inView = useInView(ref, 0.25);
  // Keyboard focus pauses (a pointer click focuses a segment too, but must not pause).
  const [focus, setFocus] = useState(false);
  const [userPaused, setUserPaused] = useState(false);
  // A click or drag on the bar means "play from here": it overrides the keyboard-focus pause until the pointer leaves.
  const [engaged, setEngaged] = useState(false);
  const [drag, setDrag] = useState(false);
  const [seekRev, setSeekRev] = useState(0);
  const [t, setT] = useState(0);
  const [manual, setManual] = useState(0);
  // Until the reel first plays (server render, no JS, before it scrolls into view) the card shows the first scene's
  // finished frame instead of an empty request and skeleton rows; playing then starts the scene from its beginning.
  const [started, setStarted] = useState(false);

  const clock = useRef<Clock | null>(null);
  if (!clock.current) clock.current = new Clock({ duration: total, loop: true, onTick: (v) => setT((p) => (Math.floor(p / 40) === Math.floor(v / 40) ? p : v)) });

  // Autoplay: it plays whenever it is on screen and the tab is visible; only the play/pause button (or a drag on the bar) stops it.
  // Poking at something inside a film (a steps strip, a pick) holds the reel still until a few quiet seconds pass.
  const [hold, setHold] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const on = () => { setHold(true); clearTimeout(timer); timer = setTimeout(() => setHold(false), ENGAGE_IDLE); };
    el.addEventListener(ENGAGE_EVENT, on);
    return () => { el.removeEventListener(ENGAGE_EVENT, on); clearTimeout(timer); };
  }, []);
  useEffect(() => bindHoverSpeed(ref.current, (v) => { if (clock.current) clock.current.speed = v; }), []);
  const running = !reduced && !userPaused && !drag && !hold && inView && visible;
  useEffect(() => {
    const c = clock.current!;
    if (running) { c.play(); setStarted(true); } else c.pause();
    return () => c.pause();
  }, [running]);

  let i = items.length - 1;
  for (let k = 0; k < items.length; k++) if (t < items[k].start + items[k].dur) { i = k; break; }
  if (reduced) i = manual;
  const cur = items[i];
  const idle = !reduced && !started;
  const lt = reduced || idle ? cur.dur : t - cur.start;
  // The scene that just left stays for one short crossfade (also after a click on a segment, or the loop wrapping).
  const [out, setOut] = useState<number | null>(null);
  const last = useRef(i);
  useLayoutEffect(() => {
    if (last.current === i) return;
    const from = last.current;
    last.current = i;
    if (reduced) return;
    setOut(from);
    const h = setTimeout(() => setOut(null), REEL_TIMING.swap);
    return () => clearTimeout(h);
  }, [i, reduced]);
  const prev = out === null ? null : items[out];

  const jump = useCallback((k: number) => {
    const n = (k + items.length) % items.length;
    setManual(n);
    clock.current!.seek(items[n].start);
    setSeekRev((r) => r + 1);
  }, [items]);

  // Seeking shows the target frame at once: the scene that was leaving goes, and any entrance animation or
  // transition is finished before paint (finite ones only; spinners keep spinning), so there is no flash.
  const root = ref;
  useLayoutEffect(() => {
    if (!seekRev) return;
    setOut(null);
    const el = root.current;
    if (!el?.getAnimations) return;
    for (const a of el.getAnimations({ subtree: true })) {
      const it = a.effect?.getComputedTiming().iterations;
      if (it !== Infinity) { try { a.finish(); } catch { /* not finishable */ } }
    }
  }, [seekRev, root]);

  /** Bar position → scene: another scene starts from its beginning; the playing scene scrubs to the clicked point. */
  const track = useRef<HTMLDivElement>(null);
  // Scrubbing is allowed only when the pointer went down while this reel was playing (a drag pauses it, so `running` flips during the drag).
  // The scene that was playing when the pointer went down (-1 when the reel was paused): only that segment scrubs, for the whole drag.
  const scrubOk = useRef(-1);
  const seekAt = useCallback((clientX: number) => {
    const segs = track.current?.querySelectorAll<HTMLElement>("[data-seg]");
    if (!segs?.length) return;
    let k = 0, best = Infinity;
    segs.forEach((el, j) => {
      const r = el.getBoundingClientRect();
      const d = clientX < r.left ? r.left - clientX : clientX > r.right ? clientX - r.right : 0;
      if (d < best) { best = d; k = j; }
    });
    // Another scene's segment (or any segment while the reel is paused) starts that scene from its beginning; only the segment of the scene that is playing right now scrubs
    // to the point that was clicked. Segments run from the start side: in RTL time grows leftwards.
    let f = 0;
    if (k === scrubOk.current) {
      const r = segs[k].getBoundingClientRect();
      const rtl = getComputedStyle(segs[k]).direction === "rtl";
      f = Math.min(0.995, Math.max(0, (rtl ? r.right - clientX : clientX - r.left) / Math.max(1, r.width)));
    }
    setManual(k);
    clock.current!.seek(items[k].start + f * items[k].dur);
    // The exact target of the last seek, for tests and debugging ("scene:ms").
    if (ref.current) ref.current.dataset.seek = `${k}:${Math.round(f * items[k].dur)}`;
    setSeekRev((x) => x + 1);
  }, [items, i]);
  const onDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    scrubOk.current = running ? i : -1;
    e.preventDefault();
    e.currentTarget.setPointerCapture?.(e.pointerId);
    setDrag(true);
    seekAt(e.clientX);
  };
  const onMove = (e: PointerEvent<HTMLDivElement>) => { if (drag) seekAt(e.clientX); };
  const onUp = (e: PointerEvent<HTMLDivElement>) => {
    if (!drag) return;
    seekAt(e.clientX);
    setDrag(false);
    setUserPaused(false);
    setEngaged(true);
  };
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
    e.preventDefault();
    const fwd = (e.key === "ArrowRight") !== (getComputedStyle(e.currentTarget).direction === "rtl");
    const n = (i + (fwd ? 1 : -1) + items.length) % items.length;
    jump(n);
    track.current?.querySelectorAll<HTMLElement>("[data-seg]")[n]?.focus();
  };

  return (
    <div ref={ref} className={cx("dm dm-card relative flex w-full flex-col", legacyIds ? "h-[436px] sm:h-[500px]" : "h-[568px] sm:h-[556px]", className)}
      role="region" aria-roledescription="carousel" aria-label={tr("demos.reel.region")}
      data-reel="" data-reel-v={cur.legacy ? "1" : "2"} data-scene={i} data-scene-t={Math.round(lt)} data-playing={running ? "true" : "false"}
      onPointerLeave={(e) => { if (e.pointerType === "mouse") setEngaged(false); }}
      onFocus={(e) => { if ((e.target as HTMLElement).matches?.(":focus-visible")) setFocus(true); }}
      onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setFocus(false); }}>
      <div ref={track} className="flex touch-none select-none gap-1 px-4 pt-3.5 sm:px-5" role="group" aria-label={tr("demos.reel.features")}
        onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={() => setDrag(false)} onKeyDown={onKey}>
        {items.map((it, k) => {
          const fill = reduced ? (k <= i ? 1 : 0) : k < i ? 1 : k > i ? 0 : Math.min(1, lt / it.dur);
          return (
            <button key={it.id} type="button" data-seg={k} data-dur={it.dur}
              // Pointer clicks seek in onPointerDown; Enter/Space (detail 0) jump to the scene's start.
              onClick={(e) => { if (e.detail === 0) { jump(k); setUserPaused(false); } }}
              aria-label={`${it.label}: ${it.title}`} aria-current={k === i ? "step" : undefined}
              className="group relative flex h-7 flex-1 cursor-pointer items-center rounded-full focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-(--d-iris)">
              <span className="relative h-[3px] w-full overflow-hidden rounded-full bg-(--d-line) transition-[height] duration-200 group-hover:h-[5px]">
                <span className="absolute inset-y-0 start-0 rounded-full bg-(--d-ink)" style={{ width: `${fill * 100}%`, opacity: k === i ? 0.85 : 0.5 }} />
              </span>
            </button>
          );
        })}
      </div>
      <div className="flex h-11 items-center gap-2.5 px-4 sm:px-5">
        <span className="grid min-w-0 flex-1 items-center">
          {prev && <Label key={`o-${prev.id}`} film={prev} n={(out ?? 0) + 1} total={items.length} phase="out" />}
          <Label key={cur.id} film={cur} n={i + 1} total={items.length} phase={reduced ? "still" : "in"} />
        </span>
        {reduced ? (
          <span className="flex">
            <button type="button" onClick={() => jump(i - 1)} aria-label={tr("demos.reel.previous")} className="inline-flex size-9 items-center justify-center rounded-full text-(--d-muted) hover:bg-(--d-mist) hover:text-(--d-ink) focus-visible:outline-2 focus-visible:outline-(--d-iris)"><Ico name="chevron" size={15} className="rotate-180 rtl:rotate-0" /></button>
            <button type="button" onClick={() => jump(i + 1)} aria-label={tr("demos.reel.next")} className="inline-flex size-9 items-center justify-center rounded-full text-(--d-muted) hover:bg-(--d-mist) hover:text-(--d-ink) focus-visible:outline-2 focus-visible:outline-(--d-iris)"><Ico name="chevron" size={15} className="rtl:rotate-180" /></button>
          </span>
        ) : (
          <button type="button" onClick={() => { if (userPaused) setEngaged(true); setUserPaused((p) => !p); }} aria-label={userPaused ? tr("demos.reel.play") : tr("demos.reel.pause")}
            className="-me-2 inline-flex size-9 items-center justify-center rounded-full text-(--d-muted) transition-colors hover:bg-(--d-mist) hover:text-(--d-ink) focus-visible:outline-2 focus-visible:outline-(--d-iris)">
            <Ico name={userPaused ? "play" : "pause"} size={13} stroke={2.4} />
          </button>
        )}
      </div>
      <div className="relative min-h-0 flex-1 overflow-hidden pt-1" aria-live="off">
        {/* Skeleton rows hold the space under the request until the first step lands, so the card never reads as empty.
            Hidden for reduced motion (that renders each scene's finished frame instead). */}
        {!reduced && !idle && <div aria-hidden className={cx("pointer-events-none absolute inset-x-4 top-24 flex flex-col gap-2.5 transition-opacity duration-300 ease-out sm:inset-x-5 sm:top-[88px]", lt < 1200 ? "opacity-100" : "opacity-0")}>
          {[88, 64, 76].map((w) => <span key={w} className="h-9 animate-pulse rounded-full bg-(--d-mist)" style={{ width: `${w}%` }} />)}
        </div>}
        {prev && <Scene key={`o-${prev.id}`} film={prev} lt={prev.dur} phase="out" />}
        <Scene key={cur.id} film={cur} lt={lt} phase={reduced || idle ? "still" : "in"} />
        <p className="sr-only">{cur.sr}</p>
      </div>
      {legacyIds && cur.legacy && <div className="px-4 pb-4 max-sm:hidden sm:px-5 sm:pb-5" aria-hidden>
        <div className="flex h-11 items-center gap-2 rounded-full border border-(--d-line) bg-(--d-mist) ps-4 pe-1.5 text-[14px] text-(--d-muted)">
          <span className="flex-1 truncate">{tr("demos.ui.askAnything")}</span>
          <Ico name="mic" size={17} />
          <span className="inline-flex size-8 items-center justify-center rounded-full bg-(--d-line)"><Ico name="send" size={15} stroke={2.2} /></span>
        </div>
      </div>}
    </div>
  );
}
