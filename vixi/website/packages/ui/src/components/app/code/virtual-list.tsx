"use client";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type Ref } from "react";

/** Windowed list with known per-row heights: renders only the rows in view (plus overscan), so a 50k-line diff or a 20k-file
 *  tree costs the same as a short one. `scrollTo(index)` for keyboard jumps. */
export interface VirtualHandle { scrollToIndex(i: number, align?: "start" | "center"): void; el: HTMLDivElement | null }
export function VirtualList<T>({ items, height, render, overscan = 12, className, handleRef, label, onScroll, listRole = "list" }: {
  items: T[]; height: (item: T, i: number) => number; render: (item: T, i: number) => ReactNode; overscan?: number; className?: string;
  handleRef?: Ref<VirtualHandle>; label?: string; onScroll?: (top: number) => void; listRole?: "list" | "tree";
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [top, setTop] = useState(0);
  const [view, setView] = useState(600);
  const offsets = useMemo(() => {
    const o = new Float64Array(items.length + 1);
    for (let i = 0; i < items.length; i++) o[i + 1] = o[i] + height(items[i], i);
    return o;
  }, [items, height]);
  const total = offsets[items.length];
  useLayoutEffect(() => {
    const el = ref.current; if (!el) return;
    setView(el.clientHeight);
    const ro = new ResizeObserver(() => setView(el.clientHeight));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const find = useCallback((y: number) => { let lo = 0, hi = items.length; while (lo < hi) { const mid = (lo + hi) >> 1; if (offsets[mid + 1] <= y) lo = mid + 1; else hi = mid; } return lo; }, [offsets, items.length]);
  const first = Math.max(0, find(top) - overscan);
  const last = Math.min(items.length, find(top + view) + 1 + overscan);
  useEffect(() => {
    if (!handleRef) return;
    const h: VirtualHandle = {
      get el() { return ref.current; },
      scrollToIndex: (i, align = "start") => { const el = ref.current; if (!el) return; el.scrollTop = Math.max(0, offsets[Math.min(i, items.length)] - (align === "center" ? el.clientHeight / 2 : 0)); },
    };
    if (typeof handleRef === "function") handleRef(h); else (handleRef as { current: VirtualHandle | null }).current = h;
  }, [handleRef, offsets, items.length]);
  const rows: ReactNode[] = [];
  for (let i = first; i < last; i++) rows.push(<div key={i} role={listRole === "tree" ? "none" : "listitem"} style={{ position: "absolute", top: offsets[i], left: 0, right: 0, height: offsets[i + 1] - offsets[i] }}>{render(items[i], i)}</div>);
  return (
    <div ref={ref} className={className} role={listRole} aria-label={label} tabIndex={0} onScroll={(e) => { const t = e.currentTarget.scrollTop; setTop(t); onScroll?.(t); }} style={{ overflow: "auto", position: "relative", contain: "strict" }}>
      <div style={{ height: total, position: "relative", minWidth: "100%" }}>{rows}</div>
    </div>
  );
}
