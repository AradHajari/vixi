"use client";
import { useEffect, useRef, useState, type RefObject } from "react";

const TICK = 100;
/** Effectively "the end": every timed piece is shown. */
export const END = 1e9;

/**
 * A demo's clock in ms. Before it first comes into view (and without JS) the window shows its final frame. Once at
 * least a third of it is on screen it plays from the start, only while visible and the tab is in front, holds the
 * final frame for `hold` ms, then starts over. Pause freezes it; reduced motion keeps the final frame.
 */
export function useDemoClock(ref: RefObject<HTMLElement | null>, duration: number, hold = 4200) {
  const [t, setT] = useState(END);
  const [inView, setInView] = useState(false);
  const [paused, setPaused] = useState(false);
  const [reduced, setReduced] = useState(false);
  const [visible, setVisible] = useState(true);

  useEffect(() => {
    const mq = matchMedia("(prefers-reduced-motion: reduce)");
    const onMq = () => setReduced(mq.matches);
    const onVis = () => setVisible(document.visibilityState !== "hidden");
    const id = requestAnimationFrame(onMq);
    mq.addEventListener("change", onMq);
    document.addEventListener("visibilitychange", onVis);
    const el = ref.current;
    let io: IntersectionObserver | undefined;
    if (el && typeof IntersectionObserver !== "undefined") {
      io = new IntersectionObserver(([e]) => setInView(!!e?.isIntersecting), { threshold: 0.35 });
      io.observe(el);
    }
    return () => { cancelAnimationFrame(id); mq.removeEventListener("change", onMq); document.removeEventListener("visibilitychange", onVis); io?.disconnect(); };
  }, [ref]);

  const playing = inView && visible && !paused && !reduced;
  const total = useRef(duration + hold);
  useEffect(() => { total.current = duration + hold; }, [duration, hold]);
  useEffect(() => {
    if (!playing) return;
    const id = window.setInterval(() => setT((v) => (v >= END ? 0 : v + TICK > total.current ? 0 : v + TICK)), TICK);
    return () => window.clearInterval(id);
  }, [playing]);

  return {
    t: reduced ? END : t,
    playing,
    reduced,
    toggle: () => setPaused((p) => !p),
  };
}
