"use client";
// Motion of a helper's chat (docs/handoffs/subagent-tree/ui.md §8), with the system's tokens only (--t-*, --ease-*,
// --r-sm, --scrim): wider than 640 px it zooms out of the tree row it was opened from and back into that row's current
// place; on phones it is pushed in from the trailing edge and an edge swipe takes it back. The main thread fades (or
// slides) away underneath, then turns inert and invisible but stays mounted, so its scroll position is kept. Reduced
// motion: opacity only, everywhere (every call checks it; CSS is already instant through the global switch).
import { useEffect, useRef, type RefObject } from "react";

export const PHONE_MAX = 640;
export const isPhoneWidth = (): boolean => typeof window !== "undefined" && !!window.matchMedia?.(`(max-width: ${PHONE_MAX}px)`).matches;
export const prefersReducedMotion = (): boolean => typeof window !== "undefined" && !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
const canAnimate = (el: Element | null | undefined): el is HTMLElement => !!el && typeof (el as HTMLElement).animate === "function";
const isRtl = (el: Element): boolean => getComputedStyle(el).direction === "rtl";

/** A system token from the element's computed style (`--t-3` → 320, `--ease-out` → the curve), with its system value as fallback. */
function token(el: Element, name: string, fallback: string): string {
  const v = getComputedStyle(el).getPropertyValue(name).trim();
  return v || fallback;
}
const ms = (v: string) => (v.endsWith("ms") ? parseFloat(v) : v.endsWith("s") ? parseFloat(v) * 1000 : parseFloat(v));
function tokens(el: Element) {
  return {
    t2: ms(token(el, "--t-2", "200ms")), t3: ms(token(el, "--t-3", "320ms")),
    out: token(el, "--ease-out", "cubic-bezier(0.2, 0.8, 0.2, 1)"), in: token(el, "--ease-in", "cubic-bezier(0.4, 0, 1, 1)"),
    spring: token(el, "--ease-spring", "cubic-bezier(0.34, 1.4, 0.64, 1)"), rsm: token(el, "--r-sm", "8px"),
  };
}
const done = (a: Animation | null | undefined): Promise<void> => (a ? a.finished.then(() => undefined, () => undefined) : Promise.resolve());

/** The tree row of a member (U2's rows carry `data-team-key`), when it is on screen. */
export function rowOf(key: string, scope: ParentNode = document): HTMLElement | null {
  if (typeof document === "undefined") return null;
  const el = scope.querySelector<HTMLElement>(`[data-team-key="${CSS.escape(key)}"]`);
  if (!el) return null;
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < window.innerHeight ? el : null;
}

/**
 * `inset()` from the layer box to the origin rect, clamped into the layer: a row outside it (the dock tree sits under
 * the thread, in the composer) becomes a strip on the nearest edge, so the chat grows out of where the row is.
 */
export function insetFrom(layer: DOMRect, o: DOMRect, minH = 32): { top: number; right: number; bottom: number; left: number } {
  const h = Math.max(minH, Math.min(o.height, layer.height));
  let top = o.top - layer.top;
  top = Math.min(Math.max(top, 0), Math.max(0, layer.height - h));
  const left = Math.min(Math.max(o.left - layer.left, 0), Math.max(0, layer.width - 48));
  const right = Math.min(Math.max(layer.right - o.right, 0), Math.max(0, layer.width - left - 48));
  return { top, right, bottom: Math.max(0, layer.height - top - h), left };
}
const insetCss = (i: { top: number; right: number; bottom: number; left: number }, r: string) => `inset(${i.top}px ${i.right}px ${i.bottom}px ${i.left}px round ${r})`;

/* ---------------- the main thread underneath ---------------- */

export type LayerMode = "zoom" | "push";
const ROOT_ANIM = new WeakMap<HTMLElement, Animation>();
function rootAnim(root: HTMLElement, a: Animation | null) {
  ROOT_ANIM.get(root)?.cancel();
  if (a) ROOT_ANIM.set(root, a); else ROOT_ANIM.delete(root);
}
/** Puts the main thread away (fade + .985 scale, or slide 24 % with the push), then inert + hidden; its scroll stays. */
export async function hideRoot(root: HTMLElement | null, mode: LayerMode, reduced = prefersReducedMotion()): Promise<void> {
  if (!root) return;
  const k = tokens(root);
  const shift = isRtl(root) ? "24%" : "-24%";
  let a: Animation | null = null;
  if (canAnimate(root)) {
    a = reduced ? root.animate([{ opacity: 1 }, { opacity: 0 }], { duration: k.t2, easing: "linear", fill: "forwards" })
      : mode === "zoom" ? root.animate([{ opacity: 1, transform: "none" }, { opacity: 0, transform: "scale(0.985)" }], { duration: k.t2, easing: k.in, fill: "forwards" })
      : root.animate([{ transform: "none" }, { transform: `translateX(${shift})` }], { duration: k.t3, easing: k.out, fill: "forwards" });
    rootAnim(root, a);
  }
  await done(a);
  if (ROOT_ANIM.get(root) !== a) return;   // shown again meanwhile
  root.inert = true;
  root.style.visibility = "hidden";
  rootAnim(root, null);
}
/** Brings the main thread back (the reverse of hideRoot). `from`: where a swipe left it (0..1 of the slide). */
export async function showRoot(root: HTMLElement | null, mode: LayerMode, reduced = prefersReducedMotion(), from = 1): Promise<void> {
  if (!root) return;
  root.style.visibility = "";
  root.inert = false;
  const k = tokens(root);
  const shift = isRtl(root) ? 24 : -24;
  let a: Animation | null = null;
  if (canAnimate(root)) {
    a = reduced ? root.animate([{ opacity: 0 }, { opacity: 1 }], { duration: k.t2, easing: "linear" })
      : mode === "zoom" ? root.animate([{ opacity: 0, transform: "scale(0.985)" }, { opacity: 1, transform: "none" }], { duration: k.t3, easing: k.out })
      : root.animate([{ transform: `translateX(${shift * from}%)` }, { transform: "none" }], { duration: k.t2, easing: k.in });
    rootAnim(root, a);
  } else rootAnim(root, null);
  await done(a);
  if (ROOT_ANIM.get(root) === a) rootAnim(root, null);
}
/** Puts the main thread back at once (unmount, a swipe that already animated it). */
export function resetRoot(root: HTMLElement | null): void {
  if (!root) return;
  rootAnim(root, null);
  root.style.visibility = "";
  root.style.transform = "";
  root.inert = false;
}

/* ---------------- the helper's chat ---------------- */

/** Open, wider than 640 px: out of the row's rect (clip-path inset + opacity .6) to the whole thread area. */
export function zoomOpen(panel: HTMLElement, origin: DOMRect | null, reduced = prefersReducedMotion()): Promise<void> {
  if (!canAnimate(panel)) return Promise.resolve();
  const k = tokens(panel);
  if (reduced || !origin) {
    return done(panel.animate([{ opacity: 0, transform: reduced ? "none" : "translateY(8px)" }, { opacity: 1, transform: "none" }], { duration: reduced ? k.t2 : k.t3, easing: k.out }));
  }
  const from = insetCss(insetFrom(panel.getBoundingClientRect(), origin), k.rsm);
  return done(panel.animate([{ clipPath: from, opacity: 0.6 }, { clipPath: `inset(0px 0px 0px 0px round ${k.rsm})`, opacity: 1 }], { duration: k.t3, easing: k.out }));
}
/** Back, wider than 640 px: into the row's CURRENT rect; without the row, a fade and an 8 px drop. */
export function zoomClose(panel: HTMLElement, row: Element | null, reduced = prefersReducedMotion()): Promise<void> {
  if (!canAnimate(panel)) return Promise.resolve();
  const k = tokens(panel);
  if (reduced || !row) {
    return done(panel.animate([{ opacity: 1, transform: "none" }, { opacity: 0, transform: reduced ? "none" : "translateY(8px)" }], { duration: k.t2, easing: k.in, fill: "forwards" }));
  }
  const to = insetCss(insetFrom(panel.getBoundingClientRect(), row.getBoundingClientRect()), k.rsm);
  return done(panel.animate([{ clipPath: `inset(0px 0px 0px 0px round ${k.rsm})`, opacity: 1 }, { clipPath: to, opacity: 0 }], { duration: k.t2, easing: k.in, fill: "forwards" }));
}
/** Open on a phone: pushed in from the trailing edge over a scrim. */
export function pushOpen(panel: HTMLElement, scrim: HTMLElement | null, reduced = prefersReducedMotion()): Promise<void> {
  if (!canAnimate(panel)) return Promise.resolve();
  const k = tokens(panel);
  const off = isRtl(panel) ? "-100%" : "100%";
  if (canAnimate(scrim)) scrim.animate([{ opacity: 0 }, { opacity: 1 }], { duration: reduced ? k.t2 : k.t3, easing: reduced ? "linear" : k.out });
  if (reduced) return done(panel.animate([{ opacity: 0 }, { opacity: 1 }], { duration: k.t2, easing: "linear" }));
  return done(panel.animate([{ transform: `translateX(${off})` }, { transform: "none" }], { duration: k.t3, easing: k.out }));
}
/** Back on a phone. `from`: where a swipe left the panel (0 = in place, 1 = fully out). */
export function pushClose(panel: HTMLElement, scrim: HTMLElement | null, reduced = prefersReducedMotion(), from = 0): Promise<void> {
  if (!canAnimate(panel)) return Promise.resolve();
  const k = tokens(panel);
  const dir = isRtl(panel) ? -1 : 1;
  if (canAnimate(scrim)) scrim.animate([{ opacity: 1 - from }, { opacity: 0 }], { duration: k.t2, easing: reduced ? "linear" : k.in, fill: "forwards" });
  if (reduced) return done(panel.animate([{ opacity: 1 }, { opacity: 0 }], { duration: k.t2, easing: "linear", fill: "forwards" }));
  return done(panel.animate([{ transform: `translateX(${dir * from * 100}%)` }, { transform: `translateX(${dir * 100}%)` }], { duration: k.t2, easing: k.in, fill: "forwards" }));
}
/** Moving to another helper inside the layer: deeper slides in from the trailing side, up from the leading side. */
export function swapIn(content: HTMLElement, deeper: boolean, reduced = prefersReducedMotion()): void {
  if (!canAnimate(content)) return;
  const k = tokens(content);
  const dx = (deeper ? 16 : -16) * (isRtl(content) ? -1 : 1);
  content.animate(reduced ? [{ opacity: 0 }, { opacity: 1 }] : [{ opacity: 0, transform: `translateX(${dx}px)` }, { opacity: 1, transform: "none" }], { duration: k.t2, easing: k.out });
}
/** The row the chat went back into gets a short --hover flash (600 ms), so the eye lands on it. */
export function flashRow(row: Element | null, reduced = prefersReducedMotion()): void {
  if (!canAnimate(row) || reduced) return;
  const hover = token(row, "--hover", "rgb(11 11 16 / 0.05)");
  const rest = getComputedStyle(row).backgroundColor || "transparent";
  row.animate([{ backgroundColor: hover }, { backgroundColor: hover, offset: 0.4 }, { backgroundColor: rest }], { duration: 600, easing: tokens(row).out });
}

/* ---------------- edge swipe back (phones) ---------------- */

const EDGE = 24;          // px from the leading edge where a swipe may start
const COMMIT_SHARE = 0.33; // of the width
const COMMIT_SPEED = 0.5;  // px/ms

export interface EdgeSwipeOptions {
  enabled: boolean;
  /** What the swipe reveals behind (it follows the finger from -24 % back to 0): the main thread, or a deeper helper's
   *  parent chat (the layer mounts it on `onStart`, so it may appear a move later). */
  root?: RefObject<HTMLElement | null>;
  scrim?: RefObject<HTMLElement | null>;
  /** Called once a swipe commits, before the panel finishes leaving (the layer then skips its own close motion). */
  onCommit?: () => void;
  /** Called when a drag begins (before the first move paints): the layer mounts what the swipe reveals. */
  onStart?: () => void;
  /** Called once a swipe that did not commit has sprung back. */
  onCancel?: () => void;
}

/**
 * Edge swipe back: a touch that starts within 24 px of the leading edge (the right one in RTL) and moves sideways drags
 * the panel (transform only). Past a third of the width, or faster than 0.5 px/ms, it commits and `onBack` runs once the
 * panel is out; otherwise it springs back (--ease-spring --t-3). Reduced motion: it still follows the finger, then
 * commits or returns at once. Vertical moves are left to the scroller (the layer sets `touch-action: pan-y`).
 */
export function useEdgeSwipeBack(ref: RefObject<HTMLElement | null>, onBack: () => void, opts: EdgeSwipeOptions): void {
  const back = useRef(onBack);
  back.current = onBack;
  const o = useRef(opts);
  o.current = opts;
  useEffect(() => {
    const panel = ref.current;
    if (!panel || !opts.enabled) return;
    let start: { x: number; y: number; t: number; id: number } | null = null;
    let dragging = false;
    let last: Array<{ x: number; t: number }> = [];
    let width = 1, dir = 1;
    const root = () => o.current.root?.current ?? null;
    const scrim = () => o.current.scrim?.current ?? null;
    const paint = (dx: number) => {
      const p = Math.min(1, Math.max(0, dx / width));
      panel.style.transform = `translateX(${dir * p * 100}%)`;
      const r = root();
      if (r) r.style.transform = `translateX(${-dir * 24 * (1 - p)}%)`;
      const s = scrim();
      if (s) s.style.opacity = String(1 - p);
    };
    const clear = () => {
      panel.style.transform = "";
      const s = scrim();
      if (s) s.style.opacity = "";
      const r = root();
      if (r) r.style.transform = "";
    };
    const down = (e: PointerEvent) => {
      if (e.pointerType === "mouse" || !e.isPrimary) return;
      const rect = panel.getBoundingClientRect();
      dir = isRtl(panel) ? -1 : 1;
      const fromEdge = dir === 1 ? e.clientX - rect.left : rect.right - e.clientX;
      if (fromEdge > EDGE) return;
      width = rect.width || 1;
      start = { x: e.clientX, y: e.clientY, t: e.timeStamp, id: e.pointerId };
      dragging = false;
      last = [{ x: 0, t: e.timeStamp }];
    };
    const move = (e: PointerEvent) => {
      if (!start || e.pointerId !== start.id) return;
      const dx = (e.clientX - start.x) * dir, dy = e.clientY - start.y;
      if (!dragging) {
        if (Math.abs(dy) > 10 && Math.abs(dy) > Math.abs(dx)) { start = null; return; }   // a scroll
        if (dx < 8) return;
        dragging = true;
        o.current.onStart?.();
        try { panel.setPointerCapture(e.pointerId); } catch { /* not capturable */ }
        const r = root();
        if (r) { r.style.visibility = ""; }   // revealed underneath while it follows the finger (still inert)
      }
      e.preventDefault();
      last.push({ x: dx, t: e.timeStamp });
      if (last.length > 6) last.shift();
      paint(Math.max(0, dx));
    };
    const up = (e: PointerEvent) => {
      if (!start || e.pointerId !== start.id) return;
      const was = dragging;
      start = null; dragging = false;
      if (!was) return;
      const first = last[0]!, end = last[last.length - 1]!;
      const v = (end.x - first.x) / Math.max(1, end.t - first.t);
      const p = Math.min(1, Math.max(0, end.x / width));
      const reduced = prefersReducedMotion();
      const k = tokens(panel);
      const commit = e.type !== "pointercancel" && (p > COMMIT_SHARE || v > COMMIT_SPEED);
      if (commit) {
        o.current.onCommit?.();
        const finish = () => { clear(); back.current(); };
        if (reduced || !canAnimate(panel)) { finish(); return; }
        const ms_ = Math.max(80, k.t2 * (1 - p));
        panel.animate([{ transform: `translateX(${dir * p * 100}%)` }, { transform: `translateX(${dir * 100}%)` }], { duration: ms_, easing: k.out, fill: "forwards" })
          .finished.then(finish, finish);
        const r = root(), s = scrim();
        if (canAnimate(r)) rootAnim(r, r.animate([{ transform: `translateX(${-dir * 24 * (1 - p)}%)` }, { transform: "none" }], { duration: ms_, easing: k.out, fill: "forwards" }));
        if (canAnimate(s)) s.animate([{ opacity: 1 - p }, { opacity: 0 }], { duration: ms_, easing: k.out, fill: "forwards" });
        return;
      }
      // Not far enough: spring back.
      const hideAgain = () => { const r = root(); if (r && r.inert) r.style.visibility = "hidden"; o.current.onCancel?.(); };
      if (reduced || !canAnimate(panel)) { clear(); hideAgain(); return; }
      const a = panel.animate([{ transform: `translateX(${dir * p * 100}%)` }, { transform: "none" }], { duration: k.t3, easing: k.spring });
      clear();
      const r = root(), s = scrim();
      if (canAnimate(r)) r.animate([{ transform: `translateX(${-dir * 24 * (1 - p)}%)` }, { transform: `translateX(${-dir * 24}%)` }], { duration: k.t3, easing: k.out });
      if (canAnimate(s)) s.animate([{ opacity: 1 - p }, { opacity: 1 }], { duration: k.t3, easing: k.out });
      void done(a).then(hideAgain);
    };
    panel.addEventListener("pointerdown", down);
    panel.addEventListener("pointermove", move, { passive: false });
    panel.addEventListener("pointerup", up);
    panel.addEventListener("pointercancel", up);
    return () => {
      panel.removeEventListener("pointerdown", down);
      panel.removeEventListener("pointermove", move);
      panel.removeEventListener("pointerup", up);
      panel.removeEventListener("pointercancel", up);
      clear();
    };
  }, [ref, opts.enabled]);
}
