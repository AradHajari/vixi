"use client";
import { useEffect, useRef, type ElementType, type ReactNode } from "react";
import { cx } from "@vixi/ui/lib/cx";

/**
 * A horizontally scrolling strip (pill sub-nav, wide table) with a soft edge fade on whichever side has more to scroll,
 * scroll-snap, and the `[aria-current]` / `[data-active]` child centred on load and when it changes.
 * The fade is CSS (`.scroll-fade` in globals.css, --fl / --fr animate over 200 ms); this only reports the edges.
 * RTL aware: scrollLeft runs 0 → negative there, so the physical left/right edges are derived from it.
 */
export function ScrollStrip({
  as, className, children, snap = true, center = true, ...rest
}: { as?: ElementType; className?: string; children: ReactNode; snap?: boolean; center?: boolean } & Record<string, unknown>) {
  const Tag = (as ?? "div") as ElementType;
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const FADE = "28px";
    const update = () => {
      const max = el.scrollWidth - el.clientWidth;
      const x = el.scrollLeft; // 0 at the start edge in both directions; negative when RTL
      const rtl = getComputedStyle(el).direction === "rtl";
      const left = rtl ? -x < max - 2 : x > 2;
      const right = rtl ? x < -2 : x < max - 2;
      el.style.setProperty("--fl", left && max > 2 ? FADE : "0px");
      el.style.setProperty("--fr", right && max > 2 ? FADE : "0px");
    };
    update();
    el.addEventListener("scroll", update, { passive: true });
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(update);
    ro?.observe(el);
    return () => { el.removeEventListener("scroll", update); ro?.disconnect(); };
  }, []);
  // Keep the current pill in view as the reader moves through the page.
  useEffect(() => {
    if (!center) return;
    const el = ref.current;
    if (!el) return;
    const run = () => {
      const on = el.querySelector<HTMLElement>("[aria-current], [data-active]");
      if (!on || el.scrollWidth <= el.clientWidth + 2) return;
      const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
      // Scroll the strip itself, never the page (scrollIntoView would also move the document).
      const r = on.getBoundingClientRect();
      const c = el.getBoundingClientRect();
      el.scrollBy({ left: r.left + r.width / 2 - (c.left + c.width / 2), behavior: reduced ? "auto" : "smooth" });
    };
    run();
    const mo = new MutationObserver(run);
    mo.observe(el, { attributes: true, attributeFilter: ["aria-current", "data-active"], subtree: true });
    return () => mo.disconnect();
  }, [center]);
  return (
    <Tag ref={ref} className={cx("scroll-fade overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden", snap && "snap-x snap-proximity", className)} {...rest}>
      {children}
    </Tag>
  );
}
