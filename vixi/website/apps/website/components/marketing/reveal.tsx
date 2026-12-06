"use client";
import { useEffect, useRef, useState, type CSSProperties, type ElementType, type ReactNode } from "react";
import { useT } from "@vixi/ui/components/i18n/provider";
import { cx } from "@vixi/ui/lib/cx";

/**
 * Scroll reveal: 8 px rise + fade, 450 ms, cubic-bezier(.2,.8,.2,1). Stagger with `index` (× 50 ms) and/or `delay` (ms).
 * Fires just before the element's top reaches the bottom of the viewport (6% early), so it is already arriving as it
 * scrolls in; anything already scrolled past shows at once.
 * `inner`: keep the element itself (its background, ring, card) painted and reveal only its children, so a large
 * card or band never reads as an empty block while scrolling. Transform/opacity only (no layout shift). Hidden only
 * once JS runs (html.js); reduced motion shows the final state.
 */
export function Reveal({
  children, as, index = 0, delay = 0, className, style, once = true, id, inner = false,
}: {
  children: ReactNode; as?: ElementType; index?: number; delay?: number; className?: string; style?: CSSProperties; once?: boolean; id?: string; inner?: boolean;
}) {
  const Tag = (as ?? "div") as ElementType;
  const ref = useRef<HTMLElement>(null);
  const [inView, setInView] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (typeof IntersectionObserver === "undefined" || matchMedia("(prefers-reduced-motion: reduce)").matches) { setInView(true); return; }
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          // Also reveal anything already above the viewport (anchor jumps, restored scroll).
          if (e.isIntersecting || e.boundingClientRect.bottom <= 0) { setInView(true); if (once) io.disconnect(); }
          else if (!once) setInView(false);
        }
      },
      { threshold: 0, rootMargin: "0px 0px 6% 0px" },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [once]);
  return (
    <Tag
      ref={ref}
      id={id}
      className={cx(inner ? "reveal-inner" : "reveal", inView && "is-in", className)}
      style={{ ...style, "--reveal-delay": `${index * 50 + delay}ms` } as CSSProperties}
    >
      {children}
    </Tag>
  );
}

/** The default "Learn more" label of LearnMore (a client leaf, so the server-rendered link can stay a server component). */
export function LearnMoreLabel() {
  return <>{useT("marketing")("learnMore")}</>;
}
