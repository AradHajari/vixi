"use client";
import { useEffect, useRef } from "react";
import type { BrowserPointer } from "@hermes/client";
import { easeStep, pointerFraction } from "../../lib/browser-dock";

const SILHOUETTE = "M3.6 3.1c-1.1-.4-2.1.6-1.7 1.7l6.5 19c.4 1.1 1.9 1.1 2.3 0l3.1-8.2 8.2-3.1c1.1-.4 1.1-1.9 0-2.3L3.6 3.1Z";

/**
 * Vixi's pointer over a browser frame. Presentation only: it eases toward the positions the instance observed and
 * pulses on observed clicks; it never sends input. The parent sizes it to the frame, so percentages match the page.
 */
export function BrowserCursor({ pointer, events, action }: { pointer: BrowserPointer | null; events: BrowserPointer[]; action: string }) {
  const node = useRef<HTMLSpanElement>(null);
  const ripple = useRef<HTMLSpanElement>(null);
  const target = useRef({ x: 0.5, y: 0.5 });
  const pos = useRef({ x: 0.5, y: 0.5 });
  const seen = useRef(new Set<number>());
  const wake = useRef<() => void>(() => {});

  useEffect(() => {
    if (pointer) { target.current = pointerFraction(pointer); wake.current(); }
    for (const e of events) {
      if (e.kind !== "down" || seen.current.has(e.seq)) continue;
      seen.current.add(e.seq);
      if (seen.current.size > 128) seen.current.delete(seen.current.values().next().value!);
      target.current = pointerFraction(e);
      node.current?.setAttribute("data-click", String(e.seq));
      if (!matchMedia("(prefers-reduced-motion: reduce)").matches) {
        ripple.current?.getAnimations().forEach((a) => a.cancel());
        ripple.current?.animate([{ opacity: 0.65, transform: "scale(.55)" }, { opacity: 0, transform: "scale(1.65)" }], { duration: 320, easing: "cubic-bezier(.2,.8,.2,1)" });
      }
      wake.current();
    }
  }, [pointer, events]);

  useEffect(() => {
    const el = node.current;
    if (!el) return;
    const reduced = matchMedia("(prefers-reduced-motion: reduce)");
    let raf = 0, last = 0;
    const tick = (now: number) => {
      raf = 0;
      if (document.visibilityState !== "visible") return;
      const dt = last ? now - last : 16;
      last = now;
      const t = target.current, p = pos.current;
      p.x = reduced.matches ? t.x : easeStep(p.x, t.x, dt);
      p.y = reduced.matches ? t.y : easeStep(p.y, t.y, dt);
      el.style.left = `${p.x * 100}%`;
      el.style.top = `${p.y * 100}%`;
      el.dataset.side = p.x > 0.6 ? "left" : "right";
      if (p.x !== t.x || p.y !== t.y) raf = requestAnimationFrame(tick); else last = 0;
    };
    wake.current = () => { if (!raf) raf = requestAnimationFrame(tick); };
    wake.current();
    return () => { wake.current = () => {}; cancelAnimationFrame(raf); };
  }, []);

  return (
    <span ref={node} aria-hidden="true" data-testid="browser-cursor" data-browser-cursor
      className="vx-fade group pointer-events-none absolute z-10 -translate-x-[3px] -translate-y-[3px] will-change-[left,top]" style={{ left: "50%", top: "50%" }}>
      <span ref={ripple} className="absolute -left-2 -top-2 size-7 rounded-full bg-accent/40 opacity-0" />
      <svg width="24" height="30" viewBox="0 0 24 30" fill="none" className="relative drop-shadow-sm">
        <path d={SILHOUETTE} fill="var(--ink)" stroke="var(--paper)" strokeWidth="1.8" strokeLinejoin="round" />
      </svg>
      <span className="badge absolute left-4 top-5 !bg-fill !text-fill-fg group-data-[side=left]:left-auto group-data-[side=left]:right-3">
        Vixi{action && <span key={action} className="vx-fade">· {action}</span>}
      </span>
    </span>
  );
}
