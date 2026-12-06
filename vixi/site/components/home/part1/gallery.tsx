"use client";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useInView } from "@/components/marketing/reveal";

function Arrow({ dir }: { dir: "prev" | "next" }) {
  return (
    <svg viewBox="0 0 16 16" className="size-4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d={dir === "prev" ? "M10 3 5 8l5 5" : "m6 3 5 5-5 5"} />
    </svg>
  );
}

/**
 * Horizontal snap gallery that bleeds to the trailing edge but starts on the 1200 px container, with round
 * prev/next buttons under it. Children are the slides (each `shrink-0 snap-start`).
 */
export function Gallery({ children, label, previous, next, className }: { children: ReactNode; label: string; previous: string; next: string; className?: string }) {
  const row = useRef<HTMLDivElement>(null);
  const [edge, setEdge] = useState({ start: true, end: false });
  useEffect(() => {
    const el = row.current;
    if (!el) return;
    const update = () => { const x = Math.abs(el.scrollLeft); setEdge({ start: x < 8, end: x + el.clientWidth > el.scrollWidth - 8 }); };
    const id = requestAnimationFrame(update);
    el.addEventListener("scroll", update, { passive: true });
    window.addEventListener("resize", update);
    return () => { cancelAnimationFrame(id); el.removeEventListener("scroll", update); window.removeEventListener("resize", update); };
  }, []);
  const go = (d: 1 | -1) => {
    const el = row.current;
    if (!el) return;
    const slide = el.firstElementChild as HTMLElement | null;
    const step = slide ? slide.offsetWidth + 20 : el.clientWidth * 0.8;
    el.scrollBy({ left: d * step, behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  };
  const btn = "inline-flex size-11 items-center justify-center rounded-full bg-mist text-ink transition-opacity hover:bg-[color-mix(in_oklab,var(--mist)_88%,var(--ink))] disabled:opacity-35";
  return (
    <div className={className}>
      <div ref={row} role="region" aria-label={label} tabIndex={0}
        className="ev-row no-scrollbar flex snap-x snap-mandatory gap-4 overflow-x-auto pb-2 focus-visible:rounded-[28px] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-iris sm:gap-5">
        {children}
      </div>
      <div className="container-wide mt-6 flex justify-end gap-3">
        <button type="button" className={btn} onClick={() => go(-1)} disabled={edge.start} aria-label={previous}><Arrow dir="prev" /></button>
        <button type="button" className={btn} onClick={() => go(1)} disabled={edge.end} aria-label={next}><Arrow dir="next" /></button>
      </div>
    </div>
  );
}

/** One gallery card: its result surface rises in, rows follow and the check draws, once, when most of it is on screen. */
export function EverydayCard({ children, className, labelledBy }: { children: ReactNode; className?: string; labelledBy: string }) {
  const [ref, inView] = useInView<HTMLElement>({ threshold: 0.6, rootMargin: "0px" });
  return (
    <article ref={ref} aria-labelledby={labelledBy} className={"ev" + (inView ? " is-in" : "") + (className ? " " + className : "")}>
      <div className="ev-card flex h-full flex-col [&>*]:shrink-0">{children}</div>
    </article>
  );
}
