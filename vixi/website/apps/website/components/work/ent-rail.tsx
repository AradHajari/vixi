"use client";

import { useEffect, useState } from "react";
import { cx } from "@vixi/ui/lib/cx";

type Chapter = { id: string; label: string };

/**
 * The chapter rail of /enterprise: replaces the old pill row. Wide screens get a slim column of dots at the edge
 * (the label shows on hover, focus and for the current chapter). It appears only while the chapters are on screen.
 * Smaller screens use the "Next" card at the end of each chapter instead of a floating bar.
 */
export function EntRail({ chapters, label }: { chapters: Chapter[]; label: string }) {
  const [on, setOn] = useState(0);
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const els = chapters.map((c) => document.getElementById(c.id)).filter((e): e is HTMLElement => !!e);
    if (!els.length || typeof IntersectionObserver === "undefined") return;
    const seen = new Set<string>();
    const io = new IntersectionObserver((entries) => {
      for (const e of entries) { if (e.isIntersecting) seen.add(e.target.id); else seen.delete(e.target.id); }
      const i = chapters.findIndex((c) => seen.has(c.id));
      if (i >= 0) setOn(i);
      setShown(seen.size > 0);
    }, { rootMargin: "-45% 0px -45% 0px" });
    els.forEach((el) => io.observe(el));
    return () => io.disconnect();
  }, [chapters]);

  const go = (i: number) => {
    const el = document.getElementById(chapters[(i + chapters.length) % chapters.length].id);
    if (!el) return;
    const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
    el.scrollIntoView({ behavior: reduced ? "auto" : "smooth", block: "start" });
    history.replaceState(null, "", `#${el.id}`);
  };
  return (
    <>
      <nav aria-label={label} data-ent-rail
        className={cx("fixed end-3 top-1/2 z-30 hidden -translate-y-1/2 transition-opacity duration-200 2xl:block", shown ? "opacity-100" : "pointer-events-none opacity-0")}>
        <ol className="flex flex-col gap-1 rounded-full bg-paper/80 p-1.5 shadow-[var(--shadow)] ring-1 ring-line backdrop-blur">
          {chapters.map((c, i) => (
            <li key={c.id}>
              <a href={`#${c.id}`} aria-current={i === on ? "true" : undefined} aria-label={c.label} onClick={(e) => { e.preventDefault(); go(i); }}
                className="group flex h-8 items-center justify-end gap-2 rounded-full px-2.5 focus-visible:outline-2 focus-visible:outline-offset-2">
                <span className={cx("text-[13px] font-medium text-ink transition-all duration-200 group-hover:max-w-[120px] group-hover:opacity-100 group-focus-visible:max-w-[120px] group-focus-visible:opacity-100", i === on ? "max-w-[120px] opacity-100" : "max-w-0 overflow-hidden whitespace-nowrap opacity-0")}>{c.label}</span>
                <span aria-hidden className={cx("block rounded-full transition-all duration-200", i === on ? "size-2.5 bg-ink" : "size-2 bg-ink/25 group-hover:bg-ink/60")} />
              </a>
            </li>
          ))}
        </ol>
      </nav>
    </>
  );
}
