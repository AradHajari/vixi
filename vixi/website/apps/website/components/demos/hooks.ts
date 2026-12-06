"use client";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { Clock, bindHoverSpeed } from "./timeline";

export function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const on = () => setReduced(mq.matches);
    on();
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  return reduced;
}

export function usePageVisible(): boolean {
  const [visible, setVisible] = useState(true);
  useEffect(() => {
    const on = () => setVisible(document.visibilityState !== "hidden");
    on();
    document.addEventListener("visibilitychange", on);
    return () => document.removeEventListener("visibilitychange", on);
  }, []);
  return visible;
}

/**
 * True while `ref` is on screen. With `rootClosest` (a selector for a scrolling ancestor, e.g. a horizontal
 * gallery), it must also be inside that scroller's box: a card scrolled sideways out of the gallery counts as hidden.
 */
export function useInView(ref: RefObject<Element | null>, threshold = 0.35, rootClosest?: string): boolean {
  const [inPage, setInPage] = useState(false);
  const [inRoot, setInRoot] = useState(!rootClosest);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof IntersectionObserver === "undefined") { setInPage(true); setInRoot(true); return; }
    const io = new IntersectionObserver(([e]) => setInPage(e.isIntersecting), { threshold });
    io.observe(el);
    const root = rootClosest ? el.parentElement?.closest(rootClosest) : null;
    let ro: IntersectionObserver | null = null;
    if (root) {
      ro = new IntersectionObserver(([e]) => setInRoot(e.isIntersecting), { root, threshold: 0.6 });
      ro.observe(el);
    } else setInRoot(true);
    return () => { io.disconnect(); ro?.disconnect(); };
  }, [ref, threshold, rootClosest]);
  return inPage && inRoot;
}

/** Interactive bits inside a film call `engage(e.currentTarget)` so the film holds still under the viewer's cursor. */
export const ENGAGE_EVENT = "demo-engage";
export const ENGAGE_IDLE = 6000;
export function engage(el: Element | null) { el?.dispatchEvent(new CustomEvent(ENGAGE_EVENT, { bubbles: true })); }

export type TimelineOptions = {
  /** Total length including the calm hold at the end. */
  duration: number;
  autoplay?: boolean;
  loop?: boolean;
  /** Publish granularity in ms. */
  step?: number;
  /** Called each time the film reaches its end (before looping). */
  onEnd?: () => void;
  /** Progress callback (0..1), called at publish granularity. */
  onProgress?: (p: number) => void;
  /** Selector for a scrolling ancestor the film must also be visible in (see useInView). */
  rootClosest?: string;
};

export type Timeline = {
  t: number;
  playing: boolean;
  reduced: boolean;
  inView: boolean;
  play: () => void;
  pause: () => void;
  toggle: () => void;
  restart: () => void;
};

/**
 * Drives a Clock: plays only while in view, the tab is visible and the user hasn't paused; rewinds when
 * scrolled out of view; reduced motion = the final frame. Server and first client render share the same t.
 */
export function useTimeline(ref: RefObject<Element | null>, opts: TimelineOptions): Timeline {
  const { duration, autoplay = true, loop = true, step = 40 } = opts;
  const reduced = useReducedMotion();
  const visible = usePageVisible();
  const inView = useInView(ref, 0.25, opts.rootClosest);
  const [t, setT] = useState(autoplay ? 0 : duration);
  const [userPaused, setUserPaused] = useState(!autoplay);
  const cb = useRef(opts);
  useEffect(() => { cb.current = opts; });

  const clock = useRef<Clock | null>(null);
  if (!clock.current) {
    clock.current = new Clock({
      duration, loop, step,
      onTick: (v) => {
        setT((prev) => (Math.floor(prev / step) === Math.floor(v / step) && v !== duration ? prev : v));
        cb.current.onProgress?.(Math.min(1, v / duration));
      },
      onEnd: () => cb.current.onEnd?.(),
    });
    clock.current.t = autoplay ? 0 : duration;
  }

  useEffect(() => { if (reduced) cb.current.onProgress?.(1); }, [reduced]);
  useEffect(() => bindHoverSpeed(ref.current, (v) => { if (clock.current) clock.current.speed = v; }), [ref]);

  // Leaving the viewport rewinds the film so it starts fresh next time.
  const wasInView = useRef(false);
  useEffect(() => {
    if (reduced) return;
    if (wasInView.current && !inView && !userPaused) clock.current!.seek(0);
    wasInView.current = inView;
  }, [inView, reduced, userPaused]);

  // A viewer poking at something inside the film (see `engage`) holds it still; it resumes after ENGAGE_IDLE ms of quiet.
  const [engaged, setEngaged] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const on = () => { setEngaged(true); clearTimeout(timer); timer = setTimeout(() => setEngaged(false), ENGAGE_IDLE); };
    el.addEventListener(ENGAGE_EVENT, on);
    return () => { el.removeEventListener(ENGAGE_EVENT, on); clearTimeout(timer); };
  }, [ref]);
  useEffect(() => { if (!inView) setEngaged(false); }, [inView]);

  const running = !reduced && !userPaused && !engaged && inView && visible;
  const runningRef = useRef(running);
  useEffect(() => {
    runningRef.current = running;
    const c = clock.current!;
    if (running) c.play(); else c.pause();
    return () => c.pause();
  }, [running]);

  const play = useCallback(() => {
    const c = clock.current!;
    if (c.t >= duration) { c.seek(0); if (runningRef.current) c.play(); }
    setUserPaused(false);
  }, [duration]);
  const pause = useCallback(() => setUserPaused(true), []);
  const restart = useCallback(() => { const c = clock.current!; c.seek(0); if (runningRef.current) c.play(); setUserPaused(false); }, []);
  const toggle = useCallback(() => (userPaused || clock.current!.t >= duration ? play() : pause()), [userPaused, duration, play, pause]);

  return { t: reduced ? duration : t, playing: running && t < duration, reduced, inView, play, pause, toggle, restart };
}

/**
 * A bottom-anchored column (justify-end) that starts under its header while the thread still fits, so there is no empty
 * block above the first message; once it overflows it scrolls bottom-anchored like a real chat. Re-measures every render.
 */
export function useFitAnchor<T extends HTMLElement>(): RefObject<T | null> {
  const ref = useRef<T>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !el.children.length) return;
    const cs = getComputedStyle(el);
    const k = el.children;
    const content = k[k.length - 1].getBoundingClientRect().bottom - k[0].getBoundingClientRect().top + parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom);
    el.style.justifyContent = content <= el.clientHeight + 1 ? "flex-start" : "";
  });
  return ref;
}
