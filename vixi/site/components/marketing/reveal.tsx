"use client";
import { useEffect, useRef, useState, type CSSProperties, type ElementType, type ReactNode } from "react";
import { cx } from "@/lib/cx";

/** True once the element has come into view (or is already above it). Reduced motion or no observer: true at once. */
export function useInView<T extends Element>(options: { threshold?: number; rootMargin?: string; once?: boolean } = {}) {
  const { threshold = 0, rootMargin = "0px 0px 6% 0px", once = true } = options;
  const ref = useRef<T>(null);
  const [inView, setInView] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (typeof IntersectionObserver === "undefined" || matchMedia("(prefers-reduced-motion: reduce)").matches) {
      // Reduced motion shows the final state immediately (one deferred update, no animation).
      const id = requestAnimationFrame(() => setInView(true));
      return () => cancelAnimationFrame(id);
    }
    const io = new IntersectionObserver(([e]) => {
      if (!e) return;
      if (e.isIntersecting || e.boundingClientRect.bottom <= 0) { setInView(true); if (once) io.disconnect(); }
      else if (!once) setInView(false);
    }, { threshold, rootMargin });
    io.observe(el);
    return () => io.disconnect();
  }, [threshold, rootMargin, once]);
  return [ref, inView] as const;
}

/**
 * Scroll reveal: 12 px rise + fade (globals.css .reveal). index staggers by 60 ms. inner keeps the box painted and
 * brings its children in one after another. Content is visible without JS (the hidden state needs html.js).
 */
export function Reveal({
  children, as, index = 0, delay = 0, className, style, id, inner = false,
}: {
  children: ReactNode; as?: ElementType; index?: number; delay?: number; className?: string; style?: CSSProperties; id?: string; inner?: boolean;
}) {
  const Tag = (as ?? "div") as ElementType;
  const [ref, inView] = useInView<HTMLElement>();
  return (
    <Tag
      ref={ref}
      id={id}
      className={cx(inner ? "reveal-inner" : "reveal", inView && "is-in", className)}
      style={{ ...style, "--reveal-delay": `${index * 60 + delay}ms` } as CSSProperties}
    >
      {children}
    </Tag>
  );
}
