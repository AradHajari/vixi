"use client";
import { useEffect, useLayoutEffect, useRef, type ReactNode } from "react";
import { ENGAGE_EVENT, useReducedMotion } from "./hooks";

/** Hide items the top edge would cut; top-anchor a fitting thread under reduced motion. */
function settle(el: HTMLElement, reduced: boolean) {
  // scrollHeight can't see overflow past the top of a bottom-anchored column, so measure the children instead.
  const kids = el.children;
  const cs = getComputedStyle(el);
  const content = kids.length
    ? kids[kids.length - 1].getBoundingClientRect().bottom - kids[0].getBoundingClientRect().top + parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom)
    : 0;
  const fits = content <= el.clientHeight + 1;
  // An open "N steps" list drops down under its line and pushes the thread down: the thread then scrolls from the top.
  if (el.querySelector('[data-steps-toggle][aria-expanded="true"]')) {
    el.style.justifyContent = "flex-start";
    el.style.overflowY = "auto";
    for (const item of el.querySelectorAll<HTMLElement>("[data-ci]")) item.style.visibility = "";
    return;
  }
  el.style.overflowY = "";
  el.style.justifyContent = reduced && fits ? "flex-start" : "";
  const top = el.getBoundingClientRect().top;
  for (const item of el.querySelectorAll<HTMLElement>("[data-ci]")) {
    item.style.visibility = "";
    if (!fits && item.getBoundingClientRect().top < top - 0.5) item.style.visibility = "hidden";
  }
}

/**
 * The chat thread's viewport. Bottom-anchored like a real chat, with two refinements, applied after every frame:
 * - Any item ([data-ci]) that the top edge would cut is hidden whole, so a long thread reads as scrolled, never as a
 *   half-clipped bubble or chip (the 9:16 phone films, narrow windows).
 * - Under reduced motion (a single finished frame), a thread that fits is top-anchored instead, so there is no empty
 *   block above the first bubble.
 * `frame` is the moment being shown; a new value re-renders and so re-measures.
 */
export function ChatScroll({ frame, className, children }: { frame: number; className?: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const reduced = useReducedMotion();
  useLayoutEffect(() => { if (ref.current) settle(ref.current, reduced); });
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const again = (e: Event) => {
      requestAnimationFrame(() => {
        settle(el, reduced);
        (e.target as HTMLElement | null)?.scrollIntoView?.({ block: "nearest" });
      });
    };
    el.addEventListener(ENGAGE_EVENT, again);
    const ro = new ResizeObserver(() => settle(el, reduced));
    ro.observe(el);
    document.fonts?.ready.then(() => settle(el, reduced)).catch(() => {});
    return () => { ro.disconnect(); el.removeEventListener(ENGAGE_EVENT, again); };
  }, [reduced]);
  return (
    <div ref={ref} data-frame={Math.round(frame)} className={"dm-chat-scroll flex min-h-0 flex-1 flex-col justify-end overflow-hidden " + (className ?? "")}>
      {children}
    </div>
  );
}
