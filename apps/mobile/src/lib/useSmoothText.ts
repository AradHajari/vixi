// Smooth streaming reveal: deltas arrive in bursts; the shown text catches up at a time-based adaptive rate (shared
// with the web client in @hermes/client/reveal), so a burst glides in the same way at 60 and 120 Hz.
import { useEffect, useRef, useState } from "react";
import { revealStep, snapToWord } from "@hermes/client/reveal";
import { REDUCED_MOTION } from "./motion";

export function useSmoothText(text: string, streaming: boolean): string {
  const [shown, setShown] = useState(text); // text already present on mount shows at once
  const shownLen = useRef(text.length);
  const pos = useRef(text.length);
  const shownStr = useRef(text);
  const target = useRef(text);
  const live = useRef(streaming);
  const raf = useRef<number | null>(null);
  const fromEmpty = useRef(text.length === 0); // a fresh send glides in over at least MIN_GLIDE_MS
  const born = useRef<number | null>(null);
  target.current = text;
  live.current = streaming;

  useEffect(() => {
    const show = (t: string) => { shownLen.current = t.length; pos.current = t.length; shownStr.current = t; setShown(t); };
    if (REDUCED_MOTION) { show(text); return; }
    // Text replaced (not appended): show it as is.
    if (!text.startsWith(shownStr.current)) { show(text); return; }
    if (shownLen.current >= text.length) { if (shownLen.current > text.length) show(text); return; }
    if (raf.current != null) return;
    let last: number | null = null;
    const tick = (now: number) => {
      const t = target.current;
      const dt = last == null ? 16 : now - last;
      last = now;
      if (born.current == null && t.length > 0) born.current = now;
      const glide = fromEmpty.current && born.current != null ? now - born.current : Infinity;
      pos.current = revealStep(pos.current, t.length, dt, !live.current, glide);
      const end = snapToWord(t, Math.floor(pos.current));
      shownLen.current = end;
      pos.current = Math.max(pos.current, end);
      shownStr.current = t.slice(0, end);
      setShown(shownStr.current);
      raf.current = end < t.length ? requestAnimationFrame(tick) : null;
    };
    raf.current = requestAnimationFrame(tick);
  }, [text, streaming]);
  useEffect(() => () => { if (raf.current != null) cancelAnimationFrame(raf.current); }, []);
  return shown;
}
