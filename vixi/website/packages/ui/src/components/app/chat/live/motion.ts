"use client";
// Motion helpers for live cards. A patch (ui_update) changes nodes in place: the changed node crossfades and the
// card's height glides to its new value, so nothing jumps. Durations and easings are the system's (--t-3, --ease-out).
// Everything is skipped under reduced motion (the OS setting) and where WAAPI is missing.
import { useLayoutEffect, useRef, type RefObject } from "react";

const EASE = "cubic-bezier(0.2, 0.8, 0.2, 1)"; // --ease-out
const T3 = 320; // --t-3
const T2 = 200; // --t-2

function still(): boolean {
  if (typeof window === "undefined") return true;
  return !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
}

/** Glides the element's height from what it was to what it is whenever `dep` changes (never on mount). */
export function useHeightTween(ref: RefObject<HTMLElement | null>, dep: unknown): void {
  const last = useRef(dep);
  const before = useRef(0);
  // Read the height the user is looking at before React commits the new content.
  if (last.current !== dep && ref.current) before.current = ref.current.offsetHeight;
  useLayoutEffect(() => {
    if (last.current === dep) return;
    last.current = dep;
    const el = ref.current;
    if (!el || !before.current || still() || typeof el.animate !== "function") return;
    const from = before.current, to = el.offsetHeight;
    if (Math.abs(from - to) < 2) return;
    el.style.overflow = "hidden";
    const a = el.animate([{ height: `${from}px` }, { height: `${to}px` }], { duration: T3, easing: EASE });
    const done = () => { el.style.overflow = ""; };
    a.onfinish = done; a.oncancel = done;
  }, [dep]); // eslint-disable-line react-hooks/exhaustive-deps
}

/** Crossfades the element in place whenever `sig` changes (never on mount): the old content dips, the new settles. */
export function useCrossfade(ref: RefObject<HTMLElement | null>, sig: string): void {
  const last = useRef(sig);
  useLayoutEffect(() => {
    if (last.current === sig) return;
    last.current = sig;
    const el = ref.current;
    if (!el || still() || typeof el.animate !== "function") return;
    el.animate([{ opacity: 0.25, transform: "translateY(2px)" }, { opacity: 1, transform: "none" }], { duration: T2 + 80, easing: EASE });
  }, [sig]); // eslint-disable-line react-hooks/exhaustive-deps
}

/** What a node looks like without its children (a container does not flash when only a child changed). */
export function nodeSig(n: unknown): string {
  return JSON.stringify(n, (k, v) => (k === "children" ? undefined : v));
}
