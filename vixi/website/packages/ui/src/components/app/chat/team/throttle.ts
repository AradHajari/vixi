"use client";
// Minimum dwell for live text (a helper's "what it does now" line in the tree): a burst of tool steps must not
// flicker. A new value shows at once when the current one has been up for `ms`; otherwise the newest value shows when
// the dwell ends, and the values in between are skipped.
import { useEffect, useRef, useState } from "react";

export interface Dwell { shown: string; since: number }

/** When `text` arrives at `now`: null = nothing to do (already shown), 0 = show it now, n = show the newest text in n ms. */
export function dwellWait(d: Dwell, text: string, now: number, ms: number): number | null {
  if (text === d.shown) return null;
  return Math.max(0, d.since + ms - now);
}

/** `text`, but each value stays up for at least `ms` (800 by default). */
export function useThrottledText(text: string, ms = 800): string {
  const [shown, setShown] = useState(text);
  const since = useRef<number | null>(null);
  const latest = useRef(text);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  latest.current = text;
  // The first value has been up since mount.
  useEffect(() => { if (since.current === null) since.current = Date.now(); }, []);
  useEffect(() => {
    const wait = dwellWait({ shown, since: since.current ?? 0 }, text, Date.now(), ms);
    if (wait === null) {
      if (timer.current) { clearTimeout(timer.current); timer.current = null; }
      return;
    }
    if (wait === 0) {
      if (timer.current) { clearTimeout(timer.current); timer.current = null; }
      since.current = Date.now();
      setShown(text);
      return;
    }
    if (timer.current) return; // already waiting: it shows the newest text when it fires
    timer.current = setTimeout(() => {
      timer.current = null;
      since.current = Date.now();
      setShown(latest.current);
    }, wait);
  }, [text, shown, ms]);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  return shown;
}
