"use client";
import { useEffect, useRef, useState, type ReactNode, type VideoHTMLAttributes } from "react";
import { useT } from "@vixi/ui/components/i18n/provider";

/**
 * A muted inline video that loads nothing until it scrolls into view, then plays (once, or looped).
 * Hidden (display:none) copies never intersect, so they never load. Reduced motion keeps the poster.
 * A looping video gets a small pause / play button (WCAG 2.2.2: motion that runs longer than 5 s can be stopped).
 */
export function InViewVideo({ className, loop = false, poster, children, ...rest }: { className?: string; loop?: boolean; poster?: string; children: ReactNode } & Omit<VideoHTMLAttributes<HTMLVideoElement>, "autoPlay" | "preload" | "loop" | "children" | "poster">) {
  const ref = useRef<HTMLVideoElement>(null);
  const t = useT("common.media");
  // The poster is attached only when the video nears the viewport, so it never competes with the page's first paint.
  const [near, setNear] = useState(false);
  const [paused, setPaused] = useState(false);
  const [reduced, setReduced] = useState(false);
  const pausedRef = useRef(false);
  pausedRef.current = paused;
  useEffect(() => {
    const v = ref.current;
    if (!v || typeof IntersectionObserver === "undefined") { setNear(true); return; }
    const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
    setReduced(reduced);
    const soon = new IntersectionObserver(([e]) => { if (e.isIntersecting) { setNear(true); soon.disconnect(); } }, { rootMargin: "600px" });
    const io = new IntersectionObserver(([e]) => {
      if (reduced) return;
      if (e.isIntersecting) { if (!pausedRef.current) v.play().catch(() => {}); }
      else if (!v.paused) v.pause();
    }, { threshold: 0.4 });
    soon.observe(v); io.observe(v);
    return () => { soon.disconnect(); io.disconnect(); };
  }, []);
  const toggle = () => {
    const v = ref.current;
    if (!v) return;
    if (paused) v.play().catch(() => {}); else v.pause();
    setPaused(!paused);
  };
  const video = (
    <video ref={ref} className={className} muted playsInline preload="none" loop={loop} poster={near ? poster : undefined} {...rest}>
      {children}
    </video>
  );
  if (!loop || reduced) return video;
  return (
    <>
      {video}
      <button type="button" onClick={toggle} aria-label={paused ? t("play") : t("pause")}
        className="lp-light-only absolute bottom-1 end-1 inline-flex size-8 items-center justify-center rounded-full text-muted transition-colors hover:bg-mist hover:text-ink">
        <svg viewBox="0 0 16 16" className="size-3" fill="currentColor" aria-hidden>
          {paused ? <path d="M4.5 2.8v10.4L13 8z" /> : <path d="M4 2.5h2.6v11H4zM9.4 2.5H12v11H9.4z" />}
        </svg>
      </button>
    </>
  );
}

function Arrow({ dir }: { dir: "prev" | "next" }) {
  return (
    <svg viewBox="0 0 16 16" className="size-4 rtl:-scale-x-100" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d={dir === "prev" ? "M10 3 5 8l5 5" : "m6 3 5 5-5 5"} />
    </svg>
  );
}

/**
 * Apple-style horizontal gallery: snap scrolling that bleeds to the trailing edge, with prev/next buttons.
 * RTL: scrollLeft runs 0 → negative, so positions use its magnitude and steps flip.
 * Children are the slides (each should be `shrink-0 snap-start`).
 */
export function Gallery({ children, label, className }: { children: ReactNode; label: string; className?: string }) {
  const t = useT("landing.gallery");
  const row = useRef<HTMLDivElement>(null);
  const [edge, setEdge] = useState<{ start: boolean; end: boolean }>({ start: true, end: false });
  useEffect(() => {
    const el = row.current;
    if (!el) return;
    const update = () => { const x = Math.abs(el.scrollLeft); setEdge({ start: x < 8, end: x + el.clientWidth > el.scrollWidth - 8 }); };
    update();
    el.addEventListener("scroll", update, { passive: true });
    window.addEventListener("resize", update);
    return () => { el.removeEventListener("scroll", update); window.removeEventListener("resize", update); };
  }, []);
  const go = (d: 1 | -1) => {
    const el = row.current;
    if (!el) return;
    const slide = el.firstElementChild as HTMLElement | null;
    const step = slide ? slide.offsetWidth + 20 : el.clientWidth * 0.8;
    const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
    const rtl = getComputedStyle(el).direction === "rtl";
    el.scrollBy({ left: (rtl ? -d : d) * step, behavior: reduced ? "auto" : "smooth" });
  };
  const btn = "inline-flex size-11 items-center justify-center rounded-full bg-mist text-ink transition-opacity hover:bg-[color-mix(in_oklab,var(--mist)_88%,var(--ink))] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-iris disabled:opacity-35";
  return (
    <div className={className}>
      <div
        ref={row}
        role="region"
        data-gallery-root=""
        aria-label={label}
        tabIndex={0}
        className="no-scrollbar lp-gallery flex snap-x snap-mandatory gap-4 overflow-x-auto pb-2 focus-visible:rounded-[28px] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-iris sm:gap-5"
      >
        {children}
      </div>
      <div className="container-wide mt-6 flex justify-end gap-3">
        <button type="button" className={btn} onClick={() => go(-1)} disabled={edge.start} aria-label={t("previous")}><Arrow dir="prev" /></button>
        <button type="button" className={btn} onClick={() => go(1)} disabled={edge.end} aria-label={t("next")}><Arrow dir="next" /></button>
      </div>
    </div>
  );
}

/**
 * One "Everyday tasks" card. Plays its one-time request → result state change (landing.css `.ev`) the first time
 * most of it is on screen, so cards further along the gallery play when they are scrolled to. No JS or reduced
 * motion: the final state, with no movement.
 */
export function EverydayCard({ children, className, labelledBy }: { children: ReactNode; className?: string; labelledBy: string }) {
  const ref = useRef<HTMLElement>(null);
  const [inView, setInView] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (typeof IntersectionObserver === "undefined" || matchMedia("(prefers-reduced-motion: reduce)").matches) { setInView(true); return; }
    const io = new IntersectionObserver(([e]) => {
      if (e.isIntersecting || e.boundingClientRect.bottom <= 0) { setInView(true); io.disconnect(); }
    }, { threshold: 0.6 });
    io.observe(el);
    return () => io.disconnect();
  }, []);
  return (
    <article ref={ref} aria-labelledby={labelledBy} className={"ev" + (inView ? " is-in" : "") + (className ? " " + className : "")}>
      <div className="ev-card flex h-full flex-col">{children}</div>
    </article>
  );
}
