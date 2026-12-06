"use client";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { cx } from "./kit";

/**
 * Crossfades between states of a t-driven view: when `k` changes, the previous content stays for one short exit
 * (opacity out) while the new one fades and rises in, both in the same grid cell, so nothing pops or leaves a gap.
 */
export function Swap({ k, children, className }: { k: string; children: ReactNode; className?: string }) {
  const last = useRef<{ k: string; node: ReactNode }>({ k, node: children });
  const [prev, setPrev] = useState<{ k: string; node: ReactNode } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useLayoutEffect(() => {
    if (last.current.k !== k) {
      const from = last.current;
      setPrev(from);
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => setPrev(null), 260);
    }
    last.current = { k, node: children };
  });
  useLayoutEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  return (
    <div className={cx("grid grid-cols-[minmax(0,1fr)] grid-rows-[minmax(0,1fr)]", className)}>
      {prev && prev.k !== k && <div key={`o-${prev.k}`} aria-hidden inert className="dm-out pointer-events-none min-h-0 [grid-area:1/1]">{prev.node}</div>}
      <div key={k} className="dm-fade min-h-0 [grid-area:1/1]">{children}</div>
    </div>
  );
}
