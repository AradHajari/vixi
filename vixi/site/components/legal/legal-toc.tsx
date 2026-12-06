"use client";
import { useEffect, useState } from "react";
import { cx } from "@/lib/cx";

/** The legal pages' "Contents": a sticky rail with the section being read marked (desktop), a chip row on phones. */
export function LegalToc({ items, label }: { items: ReadonlyArray<readonly [string, string]>; label: string }) {
  const [active, setActive] = useState(items[0]?.[0] ?? "");
  useEffect(() => {
    let raf = 0;
    const update = () => {
      raf = 0;
      let current = items[0]?.[0] ?? "";
      for (const [id] of items) {
        const el = document.getElementById(id);
        if (el && el.getBoundingClientRect().top <= 140) current = id;
      }
      if (window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 4) current = items[items.length - 1]?.[0] ?? current;
      setActive(current);
    };
    const onScroll = () => { if (!raf) raf = requestAnimationFrame(update); };
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll);
    return () => { window.removeEventListener("scroll", onScroll); window.removeEventListener("resize", onScroll); if (raf) cancelAnimationFrame(raf); };
  }, [items]);
  return (
    <nav aria-label={label} className="min-w-0 lg:sticky lg:top-[88px] lg:self-start">
      <p className="mb-3 hidden text-[12px] font-semibold uppercase tracking-[0.06em] text-faint lg:block">{label}</p>
      <ul className="docs-noscroll -mx-[var(--gutter)] flex gap-2 overflow-x-auto px-[var(--gutter)] pb-1 lg:mx-0 lg:max-h-[calc(100dvh-140px)] lg:flex-col lg:gap-0.5 lg:overflow-y-auto lg:border-s lg:border-line lg:px-0 lg:pb-0">
        {items.map(([id, text]) => {
          const on = active === id;
          return (
            <li key={id} className="shrink-0">
              <a href={`#${id}`} aria-current={on ? "location" : undefined}
                className={cx(
                  "flex min-h-11 items-center whitespace-nowrap rounded-full px-4 text-[14px] tracking-[-0.01em] transition-colors duration-200",
                  "lg:-ms-px lg:min-h-0 lg:whitespace-normal lg:rounded-none lg:border-s lg:bg-transparent lg:py-[7px] lg:pe-2 lg:ps-4",
                  on ? "bg-fill text-fill-fg lg:border-ink lg:font-medium lg:text-ink" : "bg-mist text-muted hover:text-ink lg:border-transparent",
                )}>
                {text}
              </a>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
