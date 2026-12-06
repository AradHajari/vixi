"use client";

import { useMemo, useState } from "react";
import { GlyphTile, Glyph, type GlyphName } from "./glyphs";
import { cx } from "@/lib/cx";

export type BrowserItem = { id: string; name: string; line: string; how: string; icon: GlyphName; soon: boolean };
export type BrowserGroup = { id: string; title: string; chip: string; lead: string; items: BrowserItem[] };
export type BrowserStrings = {
  searchLabel: string;
  placeholder: string;
  filterLabel: string;
  all: string;
  countOne: string;
  countMany: string;
  soon: string;
  emptyTitle: string;
  emptyBody: string;
  clear: string;
  results: string;
};

/** The searchable, filterable catalog on /integrations. Strings come from the server page. */
export function IntegrationsBrowser({ groups, s }: { groups: BrowserGroup[]; s: BrowserStrings }) {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<string>("all");

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return groups
      .filter((g) => filter === "all" || g.id === filter)
      .map((g) => ({
        ...g,
        items: q ? g.items.filter((i) => `${i.name} ${i.line} ${i.how} ${g.title}`.toLowerCase().includes(q)) : g.items,
      }))
      .filter((g) => g.items.length > 0);
  }, [groups, query, filter]);

  const total = shown.reduce((n, g) => n + g.items.length, 0);
  const count = (n: number) => (n === 1 ? s.countOne : s.countMany).replace("{n}", String(n));

  return (
    <div>
      <div className="sticky top-14 z-20 -mx-4 bg-mist/85 px-4 py-4 backdrop-blur-xl sm:-mx-6 sm:px-6 lg:-mx-8 lg:px-8">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:gap-5">
          <label className="relative block w-full lg:w-[260px] lg:shrink-0">
            <span className="sr-only">{s.searchLabel}</span>
            <Glyph name="search" className="pointer-events-none absolute start-4 top-1/2 size-[18px] -translate-y-1/2 text-muted" />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={s.placeholder}
              className="h-11 w-full rounded-full bg-paper ps-11 pe-4 text-[15px] text-ink ring-1 ring-line outline-none placeholder:text-muted focus-visible:ring-2 focus-visible:ring-iris"
            />
          </label>
          <div role="group" aria-label={s.filterLabel} className="no-scrollbar -mx-4 flex gap-2 overflow-x-auto px-4 sm:mx-0 sm:flex-wrap sm:px-0">
            {[{ id: "all", chip: s.all }, ...groups].map((g) => (
              <button
                key={g.id}
                type="button"
                aria-pressed={filter === g.id}
                onClick={() => setFilter(g.id)}
                className={cx(
                  "h-9 shrink-0 rounded-full px-4 text-[14px] font-medium transition-colors",
                  filter === g.id ? "bg-fill text-fill-fg" : "bg-paper text-ink ring-1 ring-line hover:bg-cloud",
                )}
              >
                {g.chip}
              </button>
            ))}
          </div>
        </div>
      </div>

      <p className="sr-only" aria-live="polite">{s.results.replace("{n}", String(total))}</p>

      {shown.length === 0 ? (
        <div className="mt-10 rounded-[24px] bg-paper p-10 text-center ring-1 ring-line">
          <p className="text-[19px] font-semibold text-ink">{s.emptyTitle}</p>
          <p className="mt-2 text-[15px] text-muted">{s.emptyBody}</p>
          <button type="button" onClick={() => { setQuery(""); setFilter("all"); }} className="btn-pill btn-pill-secondary btn-pill-sm mt-6">
            {s.clear}
          </button>
        </div>
      ) : (
        <div className="mt-8 space-y-14 lg:mt-12 lg:space-y-20">
          {shown.map((g) => (
            <section key={g.id} aria-labelledby={`int-${g.id}`} className="grid gap-6 lg:grid-cols-[280px_minmax(0,1fr)] lg:gap-10">
              <div>
                <h2 id={`int-${g.id}`} className="font-display text-[clamp(22px,2.2vw,26px)] font-semibold leading-tight tracking-[-0.02em] text-ink">{g.title}</h2>
                <p className="mt-2 text-[15px] leading-relaxed text-muted">{g.lead}</p>
                <p className="mt-2 text-[14px] text-muted">{count(g.items.length)}</p>
              </div>
              <ul className="divide-y divide-line overflow-hidden rounded-[24px] bg-paper ring-1 ring-line">
                {g.items.map((i) => (
                  <li key={i.id} className="flex min-h-[76px] items-center gap-4 px-5 py-3.5 sm:px-6">
                    <GlyphTile name={i.icon} className="bg-mist" />
                    <div className="min-w-0 flex-1">
                      <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[16px] font-semibold text-ink">
                        {i.name}
                        {i.soon && <span className="rounded-full bg-mist px-2 py-0.5 text-[12px] font-medium text-muted ring-1 ring-line">{s.soon}</span>}
                      </p>
                      <p className="mt-0.5 text-[14.5px] leading-snug text-muted">{i.line}</p>
                    </div>
                    <p className="hidden max-w-[240px] shrink-0 text-end text-[13.5px] leading-snug text-muted md:block">{i.how}</p>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      )}
    </div>
  );
}
