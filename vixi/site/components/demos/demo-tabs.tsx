"use client";
import { useRef, useState, type KeyboardEvent } from "react";
import { DemoPlayer } from "@/components/demos/player";
import type { DemoUi, Scene } from "@/components/demos/types";
import { LearnMore } from "@/components/marketing/section";
import { cx } from "@/lib/cx";

export type DemoTab = { slug: string; label: string; soon: boolean; href: string; scene: Scene };

/** Pill tabs over one demo window. Only the active demo is mounted; arrow keys move between tabs. */
export function DemoTabs({ tabs, ui, tabsLabel, soonLabel, learnMore }: { tabs: DemoTab[]; ui: DemoUi; tabsLabel: string; soonLabel: string; learnMore: string }) {
  const [active, setActive] = useState(0);
  const refs = useRef<Array<HTMLButtonElement | null>>([]);
  const current = tabs[active]!;

  const onKey = (e: KeyboardEvent) => {
    const last = tabs.length - 1;
    const next = e.key === "ArrowRight" ? (active === last ? 0 : active + 1) : e.key === "ArrowLeft" ? (active === 0 ? last : active - 1) : e.key === "Home" ? 0 : e.key === "End" ? last : -1;
    if (next < 0) return;
    e.preventDefault();
    setActive(next);
    refs.current[next]?.focus();
  };

  return (
    <div className="mt-10 sm:mt-12">
      <div className="-mx-5 overflow-x-auto px-5 dm-tabs no-scrollbar">
        <div role="tablist" aria-label={tabsLabel} onKeyDown={onKey} className="mx-auto flex w-max gap-1">
          {tabs.map((tab, i) => (
            <button key={tab.slug} ref={(el) => { refs.current[i] = el; }} type="button" role="tab" id={`demo-tab-${tab.slug}`}
              aria-selected={i === active} aria-controls="demo-panel" tabIndex={i === active ? 0 : -1} onClick={() => setActive(i)}
              className={cx("inline-flex min-h-11 items-center gap-1.5 whitespace-nowrap rounded-full px-4 text-[15px] transition-[background-color,color,box-shadow] duration-200",
                i === active ? "bg-paper font-medium text-ink shadow-[0_1px_2px_rgb(0_0_0/0.06),0_4px_14px_-6px_rgb(0_0_0/0.12)]" : "text-muted hover:text-ink")}>
              {tab.label}
              {tab.soon && <span className="rounded-full bg-accent-soft px-1.5 text-[11px] font-medium leading-[17px] text-iris-ink dark:text-iris">{soonLabel}</span>}
            </button>
          ))}
        </div>
      </div>
      <div role="tabpanel" id="demo-panel" aria-labelledby={`demo-tab-${current.slug}`} className="mt-6 sm:mt-8">
        <DemoPlayer key={current.slug} scene={current.scene} ui={ui} />
      </div>
      <p className="mt-6 text-center">
        <LearnMore href={current.href} aria-label={`${learnMore}: ${current.label}`}>{learnMore}</LearnMore>
      </p>
    </div>
  );
}
