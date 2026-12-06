"use client";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { cx } from "./kit";

/** Scales a fixed-size stage to fit its box (contain). SSR uses a CSS default so there is no layout shift. */
export function Fit({ w, h, children, className }: { w: number; h: number; children: ReactNode; className?: string }) {
  const box = useRef<HTMLDivElement>(null);
  const [s, setS] = useState<number | null>(null);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const on = () => { const r = el.getBoundingClientRect(); if (r.width && r.height) setS(Math.min(r.width / w, r.height / h)); };
    on();
    const ro = new ResizeObserver(on);
    ro.observe(el);
    return () => ro.disconnect();
  }, [w, h]);
  return (
    <div ref={box} className={cx("relative h-full w-full overflow-hidden", className)}>
      <div className="absolute left-1/2 top-1/2" style={{ width: w, height: h, transform: `translate(-50%,-50%) scale(${s ?? 0.5})`, visibility: s === null ? "hidden" : undefined }}>
        {children}
      </div>
    </div>
  );
}
