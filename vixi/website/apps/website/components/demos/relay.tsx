"use client";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { usePageVisible, useReducedMotion } from "./hooks";
import { Ico } from "./icons";
import { useT } from "@vixi/ui/components/i18n/provider";

type RelayApi = {
  active: string | null;
  live: boolean;
  /** The viewer's pause (RelayToggle). */
  paused: boolean;
  reduced: boolean;
  setPaused: (p: boolean) => void;
  register: (key: string, el: Element) => () => void;
  ended: (key: string) => void;
};
const Ctx = createContext<RelayApi | null>(null);
export const useRelay = () => useContext(Ctx);

/**
 * Plays the demo cards inside a horizontal gallery one at a time: the first card fully inside the scroller plays,
 * and when it finishes the next visible card takes over (wrapping around). Cards that are not playing rest on their
 * first frame, or on their final frame once they have played. Nothing plays off screen or in a hidden tab.
 */
export function DemoRelay({ children, scroller }: { children: ReactNode; scroller: string }) {
  const els = useRef(new Map<string, Element>());
  const [seen, setSeen] = useState<Set<string>>(() => new Set());
  const [onPage, setOnPage] = useState(false);
  const [active, setActive] = useState<string | null>(null);
  const [paused, setPaused] = useState(false);
  const visible = usePageVisible();
  const reduced = useReducedMotion();
  const io = useRef<IntersectionObserver | null>(null);

  const ordered = useCallback((keys: Iterable<string>) => [...keys].map((k) => [k, els.current.get(k)!] as const).filter(([, e]) => e)
    .sort(([, a], [, b]) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1)).map(([k]) => k), []);

  const page = useRef<IntersectionObserver | null>(null);
  // Observers are made when the first card registers: the scroller is that card's scrolling ancestor.
  const ensure = useCallback((el: Element) => {
    if (io.current || typeof IntersectionObserver === "undefined") return;
    const root = el.closest(scroller);
    io.current = new IntersectionObserver((entries) => {
      setSeen((prev) => {
        const next = new Set(prev);
        for (const e of entries) {
          const k = (e.target as HTMLElement).dataset.relayKey!;
          if (e.isIntersecting) next.add(k); else next.delete(k);
        }
        return next;
      });
    }, { root, threshold: 0.6 });
    page.current = new IntersectionObserver(([e]) => setOnPage(e.isIntersecting), { threshold: 0.2 });
    page.current.observe(root ?? el);
  }, [scroller]);
  useEffect(() => () => { io.current?.disconnect(); page.current?.disconnect(); io.current = null; page.current = null; }, []);

  // Keep the playing card while it stays visible; otherwise hand over to the first visible one.
  useEffect(() => {
    setActive((cur) => (cur && seen.has(cur) ? cur : ordered(seen)[0] ?? null));
  }, [seen, ordered]);

  const register = useCallback((key: string, el: Element) => {
    (el as HTMLElement).dataset.relayKey = key;
    els.current.set(key, el);
    ensure(el);
    io.current?.observe(el);
    return () => { io.current?.unobserve(el); els.current.delete(key); };
  }, [ensure]);

  const ended = useCallback((key: string) => {
    setActive(() => {
      const vis = ordered(seen);
      if (!vis.length) return null;
      const i = vis.indexOf(key);
      return vis[(i + 1) % vis.length] === key && vis.length === 1 ? `${key}#again` : vis[(i + 1) % vis.length];
    });
  }, [seen, ordered]);

  // A lone visible card replays: "#again" is a one-tick marker that becomes the key again.
  useEffect(() => { if (active?.endsWith("#again")) setActive(active.slice(0, -6)); }, [active]);

  const api = useMemo<RelayApi>(() => ({ active, live: onPage && visible && !reduced && !paused, paused, reduced, setPaused, register, ended }), [active, onPage, visible, reduced, paused, register, ended]);
  return <Ctx.Provider value={api}>{children}</Ctx.Provider>;
}

/** Registers a card element with the surrounding relay (no-op outside one). */
export function useRelayCard(ref: RefObject<Element | null>, key: string) {
  const relay = useRelay();
  useEffect(() => {
    if (!relay || !ref.current) return;
    return relay.register(key, ref.current);
  }, [relay?.register, ref, key]); // eslint-disable-line react-hooks/exhaustive-deps
  return relay;
}

/** Pause / play for the relay's cards (WCAG 2.2.2). Hidden under reduced motion, where nothing plays. */
export function RelayToggle({ className }: { className?: string }) {
  const relay = useRelay();
  const t = useT("demos.ui");
  if (!relay || relay.reduced) return null;
  return (
    <button type="button" onClick={() => relay.setPaused(!relay.paused)} aria-label={relay.paused ? t("playDemo") : t("pauseDemo")}
      className={className ?? "inline-flex size-9 items-center justify-center rounded-full text-muted transition-colors hover:bg-mist hover:text-ink"}>
      <Ico name={relay.paused ? "play" : "pause"} size={13} stroke={2.4} />
    </button>
  );
}
