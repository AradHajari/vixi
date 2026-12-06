"use client";
import { useEffect, useRef, useState } from "react";
import { useT } from "@vixi/ui/components/i18n/provider";
import { cx } from "@vixi/ui/lib/cx";

/** One encoded clip: a WebM (VP9, first) and/or an MP4 (H.264, Safari/iOS fallback) plus its poster. */
export type RunMedia = { src?: string; mp4?: string; poster?: string };

/**
 * SHORT RECORDED PRODUCT VIDEOS.
 *
 *   <ProductRun src="/brand/video/work/work-teammate.webm" mp4="/brand/video/work/work-teammate.mp4"
 *     poster="/brand/video/work/work-teammate-poster.webp" dark={{ … }} title="Penny processes invoices" />
 *
 * Renders nothing until `src` (or `mp4`) is set, so the page can carry the slots without empty boxes. With a source
 * it reserves its box up front (aspect ratio, default 16:10, so there is no layout shift), loads nothing until it
 * comes within ~600 px of the viewport, then attaches the sources; it plays muted and looped only while on screen.
 * Reduced motion keeps the poster and never plays. `dark` (optional) is the same clip recorded in the dark theme,
 * picked from the page's `data-theme` (and swapped live when the theme changes).
 */
export function ProductRun({ src, mp4, poster, dark, title, ratio = "16 / 10", className }: RunMedia & {
  dark?: RunMedia; title?: string; ratio?: string; className?: string;
}) {
  const ref = useRef<HTMLVideoElement>(null);
  const [near, setNear] = useState(false);
  const [reduced, setReduced] = useState(false);
  const [paused, setPaused] = useState(false);
  const [isDark, setIsDark] = useState(false);
  const pausedRef = useRef(false);
  const visible = useRef(false);
  pausedRef.current = paused;
  const t = useT("teams.runs");
  const tm = useT("common.media");
  const has = !!(src || mp4);

  useEffect(() => {
    const v = ref.current;
    if (!has || !v) return;
    const rm = matchMedia("(prefers-reduced-motion: reduce)").matches;
    setReduced(rm);
    if (typeof IntersectionObserver === "undefined") { setNear(true); return; }
    const soon = new IntersectionObserver(([e]) => { if (e.isIntersecting) { setNear(true); soon.disconnect(); } }, { rootMargin: "600px 0px" });
    const play = new IntersectionObserver(([e]) => {
      visible.current = e.isIntersecting;
      if (rm) return;
      if (e.isIntersecting) { if (!pausedRef.current) v.play().catch(() => {}); } else v.pause();
    }, { threshold: 0.35 });
    soon.observe(v); play.observe(v);
    return () => { soon.disconnect(); play.disconnect(); };
  }, [has]);

  // Follow the page theme (set on <html> before paint, changed by the theme toggle).
  useEffect(() => {
    if (!dark) return;
    const root = document.documentElement;
    const read = () => setIsDark(root.dataset.theme === "dark");
    read();
    const mo = new MutationObserver(read);
    mo.observe(root, { attributes: true, attributeFilter: ["data-theme"] });
    return () => mo.disconnect();
  }, [dark]);

  const m: RunMedia = isDark && dark ? dark : { src, mp4, poster };

  // Re-run the source pick once the sources are attached (or swapped for the other theme), and resume if on screen.
  useEffect(() => {
    const v = ref.current;
    if (!near || !v) return;
    v.load();
    if (visible.current && !reduced && !pausedRef.current) v.play().catch(() => {});
  }, [near, m.src, m.mp4, reduced]);

  if (!has) return null;
  const toggle = () => {
    const v = ref.current;
    if (!v) return;
    if (paused) v.play().catch(() => {}); else v.pause();
    setPaused(!paused);
  };
  const type = (s: string) => (s.endsWith(".webm") ? "video/webm" : "video/mp4");
  return (
    <figure className={cx("relative overflow-hidden rounded-[clamp(24px,2.6vw,34px)] bg-mist ring-1 ring-line", className)} style={{ aspectRatio: ratio }} data-product-run="">
      <video
        ref={ref}
        className="size-full object-cover"
        muted playsInline loop preload="none"
        poster={near ? m.poster : undefined}
        aria-label={title ? t("label", { title }) : undefined}
        autoPlay={false}
        data-reduced={reduced || undefined}
      >
        {near && m.src && <source src={m.src} type={type(m.src)} />}
        {near && m.mp4 && <source src={m.mp4} type="video/mp4" />}
      </video>
      {!reduced && (
        // WCAG 2.2.2: a loop longer than 5 s can be paused.
        <button type="button" onClick={toggle} aria-label={paused ? tm("play") : tm("pause")}
          className="absolute bottom-3 end-3 inline-flex size-9 items-center justify-center rounded-full bg-paper/80 text-ink backdrop-blur transition-colors hover:bg-paper focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-iris">
          <svg viewBox="0 0 16 16" className="size-3" fill="currentColor" aria-hidden>
            {paused ? <path d="M4.5 2.8v10.4L13 8z" /> : <path d="M4 2.5h2.6v11H4zM9.4 2.5H12v11H9.4z" />}
          </svg>
        </button>
      )}
    </figure>
  );
}
