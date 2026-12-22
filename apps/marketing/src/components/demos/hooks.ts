import { type RefObject, useCallback, useEffect, useState, useSyncExternalStore } from "react";

import { bindHoverSpeed, Clock } from "./timeline";

const MOTION_QUERY = "(prefers-reduced-motion: reduce)";

export const useReducedMotion = (): boolean =>
  useSyncExternalStore(
    (onChange) => {
      const query = matchMedia(MOTION_QUERY);
      query.addEventListener("change", onChange);
      return () => query.removeEventListener("change", onChange);
    },
    () => matchMedia(MOTION_QUERY).matches,
    () => false,
  );

const usePageVisible = (): boolean =>
  useSyncExternalStore(
    (onChange) => {
      document.addEventListener("visibilitychange", onChange);
      return () => document.removeEventListener("visibilitychange", onChange);
    },
    () => document.visibilityState !== "hidden",
    () => true,
  );

/** Someone poked at something inside a demo: it holds still for a few quiet seconds. */
export const ENGAGE_EVENT = "demo-engage";
const ENGAGE_IDLE = 6000;
export const engage = (element: Element): void => {
  element.dispatchEvent(new CustomEvent(ENGAGE_EVENT, { bubbles: true }));
};

export interface Film {
  t: number;
  /** Script time right now, readable from event handlers. */
  now: () => number;
  playing: boolean;
  paused: boolean;
  /** False until the film first plays: show its finished frame. */
  started: boolean;
  reduced: boolean;
  setPaused: (paused: boolean) => void;
  seek: (t: number) => void;
}

/**
 * Plays a film only while it is on screen, its tab is visible and nobody paused it, and rewinds it
 * when it leaves the screen. `onEnd` decides what comes next and must `seek`.
 */
export function useFilm(
  ref: RefObject<HTMLElement | null>,
  {
    duration,
    onEnd,
    rewind = true,
    fresh = false,
  }: {
    duration: number;
    onEnd: () => void;
    rewind?: boolean;
    /** Mounted by a click: start at the first frame instead of showing the finished one. */
    fresh?: boolean;
  },
): Film {
  const reduced = useReducedMotion();
  const visible = usePageVisible();
  const [t, setT] = useState(0);
  const [paused, setPaused] = useState(false);
  const [engaged, setEngaged] = useState(false);
  const [inView, setInView] = useState(false);
  const [started, setStarted] = useState(fresh);
  const [clock] = useState(() => new Clock(duration, setT));

  useEffect(() => clock.configure(duration, onEnd), [clock, duration, onEnd]);

  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        const seen = entry?.isIntersecting ?? false;
        setInView(seen);
        if (seen) setStarted(true);
        else {
          setEngaged(false);
          if (rewind) clock.seek(0);
        }
      },
      { threshold: 0.25 },
    );
    observer.observe(element);
    let idle: ReturnType<typeof setTimeout> | undefined;
    const onEngage = () => {
      setEngaged(true);
      clearTimeout(idle);
      idle = setTimeout(() => setEngaged(false), ENGAGE_IDLE);
    };
    element.addEventListener(ENGAGE_EVENT, onEngage);
    const unbindSpeed = bindHoverSpeed(element, (speed) => clock.setSpeed(speed));
    return () => {
      observer.disconnect();
      clearTimeout(idle);
      element.removeEventListener(ENGAGE_EVENT, onEngage);
      unbindSpeed();
    };
  }, [ref, clock, rewind]);

  const playing = !reduced && !paused && !engaged && inView && visible;
  useEffect(() => {
    if (!playing) return;
    clock.play();
    return () => clock.pause();
  }, [playing, clock]);

  const seek = useCallback((to: number) => clock.seek(to), [clock]);
  const now = useCallback(() => clock.t, [clock]);
  return {
    t: reduced || !started ? duration : t,
    now,
    playing,
    paused,
    started,
    reduced,
    setPaused,
    seek,
  };
}
