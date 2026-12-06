"use client";
import { useEffect, useRef, useState, type ReactNode } from "react";

/**
 * Loads its picture only when it comes within `margin` of the viewport. Native loading="lazy" starts ~1250 px
 * early (both axes, so a whole horizontal gallery loads with the first screen); this keeps below-the-fold stills off
 * the first paint's critical path. The box must be sized by its parent (no layout shift); no-JS gets <noscript>.
 */
export function Deferred({ children, margin = "200px" }: { children: ReactNode; margin?: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [show, setShow] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el || show) return;
    if (typeof IntersectionObserver === "undefined") { setShow(true); return; }
    const io = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) { setShow(true); io.disconnect(); } }, { rootMargin: margin });
    io.observe(el);
    return () => io.disconnect();
  }, [show, margin]);
  return (
    <>
      <span ref={ref} aria-hidden className="pointer-events-none absolute inset-0" />
      {show ? children : <noscript>{children}</noscript>}
    </>
  );
}
