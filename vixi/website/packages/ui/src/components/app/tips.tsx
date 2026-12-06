"use client";
/**
 * One label for every control that has a `title`. It shows after a short pause on hover and at once on keyboard focus;
 * the browser's own tooltip takes over a second and never shows for the keyboard. While a control's label is up its
 * `title` is put aside (the two never show together) and comes back when the pointer or the focus leaves.
 */
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

const SEL = 'button[title], a[title], summary[title], label[title], [role="button"][title], [role="tab"][title], [role="switch"][title], [role="checkbox"][title], [role="radio"][title], [role="menuitem"][title], [role="option"][title]';
const EDGE = 8;
type Tip = { text: string; x: number; y: number; below: boolean };

/** Where the label goes: above the control, below it when there is no room above. */
export function tipSpot(r: Pick<DOMRect, "left" | "top" | "bottom" | "width">): Pick<Tip, "x" | "y" | "below"> {
  const below = r.top < 44;
  return { x: r.left + r.width / 2, y: below ? r.bottom + 6 : r.top - 6, below };
}

export function Tips() {
  const [tip, setTip] = useState<Tip | null>(null);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let el: HTMLElement | null = null, text = "", named = false, shown = false, shownAt = 0;
    /** The control that was just pressed: its label stays away until the pointer leaves it. */
    let pressed: HTMLElement | null = null;
    let wait: ReturnType<typeof setTimeout> | null = null, watch: ReturnType<typeof setInterval> | null = null;
    const place = () => {
      if (!el) return;
      const r = el.getBoundingClientRect();
      if (!r.width && !r.height) { drop(); return; }
      setTip({ text, ...tipSpot(r) });
    };
    // Takes the title off the control (it comes back in drop). A control named only by its title keeps a name meanwhile.
    const take = (t: HTMLElement) => {
      const v = t.getAttribute("title");
      if (!v) return;
      text = v;
      t.removeAttribute("title");
      if (named || (!t.hasAttribute("aria-label") && !t.hasAttribute("aria-labelledby") && !t.textContent?.trim())) { t.setAttribute("aria-label", v); named = true; }
      if (shown) place();
    };
    // A title React sets while the label is up (Copy -> Copied): the label follows it.
    const mo = new MutationObserver(() => { if (el) take(el); });
    const drop = () => {
      if (wait) { clearTimeout(wait); wait = null; }
      if (watch) { clearInterval(watch); watch = null; }
      mo.disconnect();
      if (el) {
        if (named) el.removeAttribute("aria-label");
        if (text && !el.hasAttribute("title")) el.setAttribute("title", text);
      }
      if (shown) { shown = false; shownAt = Date.now(); }
      el = null; text = ""; named = false;
      setTip(null);
    };
    const start = (t: HTMLElement, now: boolean) => {
      if (t === el) return;
      drop();
      // A control with its own richer popover, or with its menu open, needs no second label.
      if (!t.getAttribute("title") || t.hasAttribute("aria-describedby") || t.getAttribute("aria-expanded") === "true") return;
      el = t;
      take(t);
      mo.observe(t, { attributes: true, attributeFilter: ["title"] });
      const go = () => {
        wait = null;
        if (!el?.isConnected) { drop(); return; }
        shown = true;
        place();
        // The control can move or go away under a still pointer (a list that reloads, a menu that closes).
        watch = setInterval(() => { if (!el?.isConnected) drop(); else place(); }, 250);
      };
      // The first label waits a moment (a pointer passing by shows nothing); the next one, moving along a toolbar, is instant.
      if (now || Date.now() - shownAt < 500) go(); else wait = setTimeout(go, 280);
    };
    const over = (e: PointerEvent) => {
      if (e.pointerType !== "mouse") return;
      const at = e.target as Element | null;
      if (pressed) { if (at && pressed.contains(at)) return; pressed = null; }
      if (el && at && el.contains(at)) return;
      const t = at?.closest?.<HTMLElement>(SEL);
      if (t) start(t, false); else drop();
    };
    const down = (e: Event) => {
      const at = e.target as Element | null;
      pressed = el && at && el.contains(at) ? el : at?.closest?.<HTMLElement>(SEL) ?? null;
      drop();
    };
    const focusIn = (e: FocusEvent) => {
      const t = (e.target as Element | null)?.closest?.<HTMLElement>(SEL);
      if (t?.matches(":focus-visible")) start(t, true);
    };
    const focusOut = (e: FocusEvent) => { if (el && el.contains(e.target as Node)) drop(); };
    const key = (e: KeyboardEvent) => { if (e.key === "Escape" || e.key === "Enter" || e.key === " ") drop(); };
    const leave = () => { pressed = null; drop(); };
    const o = { capture: true, passive: true } as const;
    document.addEventListener("pointerover", over, o);
    document.addEventListener("pointerdown", down, o);
    document.addEventListener("focusin", focusIn, o);
    document.addEventListener("focusout", focusOut, o);
    document.addEventListener("keydown", key, o);
    document.addEventListener("scroll", drop, o);
    document.documentElement.addEventListener("pointerleave", leave);
    window.addEventListener("blur", leave);
    return () => {
      drop();
      document.removeEventListener("pointerover", over, o);
      document.removeEventListener("pointerdown", down, o);
      document.removeEventListener("focusin", focusIn, o);
      document.removeEventListener("focusout", focusOut, o);
      document.removeEventListener("keydown", key, o);
      document.removeEventListener("scroll", drop, o);
      document.documentElement.removeEventListener("pointerleave", leave);
      window.removeEventListener("blur", leave);
    };
  }, []);

  // Centred on the control, kept inside the window.
  useLayoutEffect(() => {
    const b = box.current;
    if (!b || !tip) return;
    const half = b.offsetWidth / 2;
    b.style.left = `${Math.min(Math.max(tip.x, EDGE + half), Math.max(EDGE + half, window.innerWidth - EDGE - half))}px`;
  }, [tip]);

  if (!tip) return null;
  return createPortal(<div ref={box} className="vx-tip" data-below={tip.below || undefined} aria-hidden style={{ left: tip.x, top: tip.y }}>{tip.text}</div>, document.body);
}
