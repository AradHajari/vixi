"use client";
/**
 * The big tabbed tool switcher on the education pages (after StudyFetch's feature tabs, in our type and whitespace).
 * A pill bar of tools, each with its pastel dot; below it one white card: copy on the start side, the tool's live demo
 * in a tinted well on the end side. Behind the card, the next tools' pastels are fanned as a tilted deck, so switching
 * feels like dealing the next card. Only the active tab's demo is mounted.
 * Keyboard: arrow keys / Home / End move between tabs (WAI-ARIA tabs pattern, automatic activation).
 */
import Link from "@vixi/ui/components/i18n/link";
import { useRef, useState, type KeyboardEvent } from "react";
import { Chevron } from "@/components/marketing";
import { cx } from "@vixi/ui/lib/cx";
import type { PlayId } from "@/lib/edu";
import { EduPlay } from "./edu-play";
import { GlyphTile, type EduGlyph } from "./glyphs";
import { toolStyle, type Tool } from "./tool";
import "./edu-site.css";

export type ToolTab = {
  id: string; tool: Tool; glyph: EduGlyph; play: PlayId;
  label: string; eyebrow: string; title: string; body: string; points?: readonly string[];
};

export function ToolTabs({ items, label, primary, learn }: {
  items: readonly ToolTab[]; label: string; primary: { href: string; label: string }; learn?: { href: string; label: string };
}) {
  const [active, setActive] = useState(0);
  const tabs = useRef<Array<HTMLButtonElement | null>>([]);
  const it = items[active];
  const deck = [1, 2, 3].map((k) => items[(active + k) % items.length]);
  const go = (i: number) => { const n = (i + items.length) % items.length; setActive(n); tabs.current[n]?.focus(); tabs.current[n]?.scrollIntoView({ block: "nearest", inline: "nearest" }); };
  const onKey = (e: KeyboardEvent) => {
    const rtl = document.documentElement.dir === "rtl";
    const next = rtl ? "ArrowLeft" : "ArrowRight";
    const prev = rtl ? "ArrowRight" : "ArrowLeft";
    if (e.key === next) { e.preventDefault(); go(active + 1); }
    else if (e.key === prev) { e.preventDefault(); go(active - 1); }
    else if (e.key === "Home") { e.preventDefault(); go(0); }
    else if (e.key === "End") { e.preventDefault(); go(items.length - 1); }
  };

  return (
    <div>
      <div className="edu-tabbar -mx-4 overflow-x-auto px-4 py-1 sm:-mx-1 sm:px-1">
        <div role="tablist" aria-label={label} onKeyDown={onKey}
          className="mx-auto flex w-max min-w-full gap-1 rounded-full bg-paper p-1 ring-1 ring-line sm:min-w-0 lg:w-full">
          {items.map((x, i) => (
            <button
              key={x.id} ref={(el) => { tabs.current[i] = el; }} type="button" role="tab" id={`tab-${x.id}`} aria-controls={`panel-${x.id}`}
              aria-selected={i === active} tabIndex={i === active ? 0 : -1} onClick={() => setActive(i)} style={toolStyle(x.tool)}
              className="edu-tab inline-flex min-h-11 flex-1 items-center justify-center gap-2 whitespace-nowrap rounded-full px-4 text-[15px] font-medium text-muted aria-selected:text-ink sm:px-5"
            >
              <span aria-hidden className="tool-dot size-2 shrink-0 rounded-full" />{x.label}
            </button>
          ))}
        </div>
      </div>

      <div className="edu-deck mt-8 me-[14px] sm:mt-12 md:me-[46px]">
        {deck.map((d, i) => <span key={`${d.id}-${i}`} aria-hidden data-i={i} className="edu-deck-card" style={toolStyle(d.tool)} />)}
        <div
          key={it.id} role="tabpanel" id={`panel-${it.id}`} aria-labelledby={`tab-${it.id}`} style={toolStyle(it.tool)}
          className="edu-deal grid gap-8 rounded-[34px] bg-paper p-5 ring-1 ring-line sm:p-8 lg:grid-cols-[minmax(0,0.82fr)_minmax(0,1.18fr)] lg:gap-10 lg:p-10"
        >
          <div className="flex flex-col lg:py-4">
            <GlyphTile g={it.glyph} tool={it.tool} size={44} />
            <p className="mt-5 text-[15px] font-semibold" style={{ color: "var(--tone)" }}>{it.eyebrow}</p>
            <h3 className="mt-2 font-display text-[clamp(28px,3vw,38px)] font-semibold leading-[1.08] tracking-[-0.03em] text-ink">{it.title}</h3>
            <p className="mt-4 text-[17px] leading-relaxed text-muted">{it.body}</p>
            {it.points && it.points.length > 0 && (
              <ul className="mt-5 space-y-2.5 text-[15.5px]">
                {it.points.map((p) => (
                  <li key={p} className="flex gap-2.5">
                    <svg viewBox="0 0 20 20" className="mt-[3px] size-[16px] shrink-0" style={{ color: "var(--tone)" }} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="m5 10.4 3.2 3 6.8-7" /></svg>
                    <span className="text-ink">{p}</span>
                  </li>
                ))}
              </ul>
            )}
            <div className="mt-8 flex flex-wrap items-center gap-x-5 gap-y-3 lg:mt-auto lg:pt-8">
              <Link href={primary.href} className="btn-pill btn-pill-primary">{primary.label}</Link>
              {learn && <Link href={learn.href} className="link-more text-[16px]"><span>{learn.label}</span><Chevron /></Link>}
            </div>
          </div>
          <div className={cx("tool-well -mx-1 rounded-[26px] p-2.5 sm:mx-0 sm:p-5")}>
            <EduPlay id={it.play} />
          </div>
        </div>
      </div>
    </div>
  );
}
