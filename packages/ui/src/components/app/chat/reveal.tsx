"use client";
// Smooth streaming text: deltas are buffered and revealed with requestAnimationFrame at an adaptive rate
// (lib/chat-ui.ts revealStep), whole words at a time, catching up quickly when the run ends.
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { revealStep, snapToWord } from "../../../lib/chat-ui";

const RM = "(prefers-reduced-motion: reduce)";
function subscribeRM(cb: () => void) {
  const m = window.matchMedia(RM);
  m.addEventListener("change", cb);
  return () => m.removeEventListener("change", cb);
}
export function useReducedMotion(): boolean {
  return useSyncExternalStore(subscribeRM, () => window.matchMedia(RM).matches, () => false);
}

/**
 * The part of `text` to show right now. `live`: the run is still streaming. `snap`: show everything at once
 * (stopped / failed: what you see is what was said). Text already present on mount shows at once; only later deltas glide in.
 * `floor`: characters that are already known and shown at once (a followed run's journal replay), never typed out again.
 * Returns the visible length and whether the reveal is still catching up.
 */
export function useSmoothText(text: string, live: boolean, snap = false, floor = 0): { length: number; revealing: boolean } {
  const reduced = useReducedMotion();
  const [n, setN] = useState(() => text.length);
  const pos = useRef(text.length);
  const textRef = useRef(text);
  const liveRef = useRef(live);
  const raf = useRef(0);
  const fromEmpty = useRef(text.length === 0); // a fresh send: its first characters set the glide clock
  const born = useRef<number | null>(null);
  textRef.current = text;
  liveRef.current = live;

  useEffect(() => {
    if (reduced || snap) {
      cancelAnimationFrame(raf.current); raf.current = 0;
      pos.current = text.length;
      setN(text.length);
      return;
    }
    if (pos.current > text.length) { pos.current = text.length; setN(text.length); }
    if (floor > pos.current && floor <= text.length) { pos.current = floor; setN(floor); fromEmpty.current = false; }
    if (raf.current || pos.current >= text.length) return;
    let last = performance.now();
    const tick = (now: number) => {
      const t = textRef.current;
      const dt = now - last;
      last = now;
      if (born.current === null && t.length > 0) born.current = now;
      const glide = fromEmpty.current && born.current !== null ? now - born.current : Infinity;
      const next = revealStep(pos.current, t.length, dt, !liveRef.current, glide);
      const k = snapToWord(t, Math.floor(next));
      pos.current = Math.max(next, k);
      setN(k);
      if (pos.current < t.length) raf.current = requestAnimationFrame(tick);
      else raf.current = 0;
    };
    raf.current = requestAnimationFrame(tick);
  }, [text, live, reduced, snap, floor]);

  useEffect(() => () => cancelAnimationFrame(raf.current), []);

  const length = Math.min(n, text.length);
  return { length, revealing: length < text.length };
}
