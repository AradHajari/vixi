// Which waiting cards a screen really shows (answer-timer.tsx). A helper's approval counts down only while a screen shows
// it (docs/SWARM.md §14.1: no screen showing it = no automatic allow), so "shown" means painted, on top and in view for
// the person: an IntersectionObserver alone is not enough, it reports geometry only. The main thread behind an open
// helper chat keeps its geometry (motion.ts hideRoot makes it inert + visibility:hidden), a sheet or the helper layer
// can be drawn over a card, the page can be hidden. Every card is checked on each tick, per rendered card: the same ask
// can be on screen twice (the main chat and a pinned card), and each copy registers on its own.
import { isReading } from "@hermes/client";

/** The part of an element the check reads (a real HTMLElement in the page; a stand-in in tests). */
export interface ShownEl {
  readonly isConnected: boolean;
  closest(selector: string): unknown;
  contains(other: unknown): boolean;
  getAttribute?(name: string): string | null;
  getBoundingClientRect(): { left: number; top: number; right: number; bottom: number };
  checkVisibility?: (o?: { visibilityProperty?: boolean; opacityProperty?: boolean }) => boolean;
  readonly parentElement?: ShownEl | null;
}
/** The page around it: visible or not, the viewport, and what is painted on top at a point. */
export interface ShownEnv {
  visible: boolean;
  width: number;
  height: number;
  hit: (x: number, y: number) => unknown;
  /** Computed opacity / visibility, for engines without Element.checkVisibility. */
  style?: (el: ShownEl) => { opacity: string; visibility: string } | null;
}

export function pageEnv(): ShownEnv | null {
  if (typeof document === "undefined" || typeof window === "undefined") return null;
  return {
    visible: document.visibilityState === "visible",
    width: window.innerWidth || document.documentElement.clientWidth,
    height: window.innerHeight || document.documentElement.clientHeight,
    hit: (x, y) => document.elementFromPoint(x, y),
    style: (el) => { const s = getComputedStyle(el as unknown as Element); return { opacity: s.opacity, visibility: s.visibility }; },
  };
}

function seeThrough(el: ShownEl, env: ShownEnv): boolean {
  if (typeof el.checkVisibility === "function") return !el.checkVisibility({ visibilityProperty: true, opacityProperty: true });
  if (!env.style) return false;
  if (env.style(el)?.visibility === "hidden") return true;   // inherited, so the card's own value covers its ancestors
  for (let p: ShownEl | null | undefined = el; p; p = p.parentElement) if (env.style(p)?.opacity === "0") return true;
  return false;
}

/**
 * True when the person can see this card now: connected, the page visible, not inside an inert or hidden or transparent
 * subtree, inside the viewport, and painted on top at one of a few points of its visible part (a layer drawn over it —
 * a helper's chat, a sheet, a drawer — takes the hit instead; hit-testing also skips inert and hidden content).
 */
export function cardShown(el: ShownEl | null | undefined, env: ShownEnv | null): boolean {
  if (!el || !env || !env.visible || !el.isConnected) return false;
  if (el.closest("[inert]")) return false;
  if (seeThrough(el, env)) return false;
  const r = el.getBoundingClientRect();
  const l = Math.max(0, r.left), rt = Math.min(env.width, r.right), t = Math.max(0, r.top), b = Math.min(env.height, r.bottom);
  if (rt - l < 2 || b - t < 2) return false;
  const dx = Math.min(16, (rt - l) / 4), dy = Math.min(8, (b - t) / 4);
  for (const y of [(t + b) / 2, t + dy, b - dy]) {
    for (const x of [(l + rt) / 2, l + dx, rt - dx]) {
      const top = env.hit(x, y);
      if (top && (top === el || el.contains(top))) return true;
    }
  }
  return false;
}

/** One rendered card that waits: registered by each copy on screen (keyed by the copy, not by the request id). */
export interface CardSlot<E extends ShownEl = ShownEl> { id: string; el: E | null; onScreen: boolean; helper: boolean }

/** The registrations of every rendered card; a copy that unmounts takes only its own entry with it. */
export class CardSlots<E extends ShownEl = ShownEl> {
  private readonly all = new Set<CardSlot<E>>();
  add(id: string, el: E | null, helper: boolean, onScreen: boolean): CardSlot<E> {
    const s: CardSlot<E> = { id, el, onScreen, helper };
    this.all.add(s);
    return s;
  }
  remove(s: CardSlot<E>): void { this.all.delete(s); }
  /** Another copy still watches this element (the observer keeps it). */
  watches(el: E): boolean { for (const s of this.all) if (s.el === el) return true; return false; }
  list(): CardSlot<E>[] { return [...this.all]; }
  /** A helper's ask, by how any copy registered it. */
  isHelper(id: string): boolean { for (const s of this.all) if (s.id === id && s.helper) return true; return false; }
  get size(): number { return this.all.size; }
}

export interface HoldInput<E extends ShownEl> {
  visible: boolean;
  now: number;
  lastActivity: number;
  activeEl: unknown;
  kindOf: (id: string) => string | undefined;
  shown: (s: CardSlot<E>) => boolean;
}

/**
 * The holds to send: `seen` = helper approvals some screen shows (they count down only then), `reading` = other cards
 * the person is reading (shown, and focus inside or activity in the last few seconds). Each id once, if any of its
 * copies qualifies; a page that is not visible sends nothing.
 */
export function holdsFor<E extends ShownEl>(slots: Iterable<CardSlot<E>>, o: HoldInput<E>): { seen: string[]; reading: string[] } {
  const seen = new Set<string>(), reading = new Set<string>();
  if (!o.visible) return { seen: [], reading: [] };
  for (const s of slots) {
    if (!s.onScreen || !s.el || !o.shown(s)) continue;
    const focusInside = !!o.activeEl && s.el.contains(o.activeEl);
    if (s.helper || o.kindOf(s.id) === "helper_approval") {
      seen.add(s.id);
      // The person is answering it (focus inside the card, a reason typed, an answer on its way): its clock stops, so the
      // timer can never allow while they write a deny reason (a plain hold pauses a helper's clock on the instance).
      if (focusInside || s.el.getAttribute?.("data-answering") === "1") reading.add(s.id);
      continue;
    }
    if (isReading({ visible: true, onScreen: true, focusInside, lastActivity: o.lastActivity, now: o.now })) reading.add(s.id);
  }
  return { seen: [...seen], reading: [...reading] };
}
