"use client";
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { useT } from "@vixi/ui/components/i18n/provider";
import { cx } from "@/components/demos/kit";
import { FilmPlayer } from "./films/film";
import { FILMS } from "./films";

/**
 * Vixi AI for Work demo gallery: the home "Watch Vixi work" showcase for seven company films. Liquid-glass tabs,
 * the next film plays when one ends, a click picks a film and the sequence carries on from it, the tab row
 * scrolls sideways on narrow widths. Reduced motion shows each film's final frame (see FilmPlayer).
 */
export function EnterpriseGallery({ className, only }: { className?: string; /** film ids to show (default: all seven) */ only?: string[] }) {
  const tr = useT();
  const base = useId();
  const [i, setI] = useState(0);
  const tabs = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const films = FILMS.map((f) => f(tr)).filter((f) => !only || only.includes(f.id));
  const n = films.length;
  const film = films[i] ?? films[0];
  const next = () => setI((k) => (k + 1) % n);

  const [hover, setHover] = useState<number | null>(null);
  const glass = useRef<HTMLSpanElement>(null);
  const target = hover ?? i;
  const place = useCallback(() => {
    const row = tabs.current, g = glass.current;
    const el = row?.querySelector<HTMLElement>(`[data-i="${target}"]`);
    if (!row || !g || !el) return;
    g.style.transform = `translate3d(${el.offsetLeft}px,0,0)`;
    g.style.width = `${el.offsetWidth}px`;
    if (!g.dataset.ready) requestAnimationFrame(() => { if (glass.current) glass.current.dataset.ready = ""; });
  }, [target]);
  useLayoutEffect(() => { place(); }, [place]);
  useEffect(() => {
    const row = tabs.current;
    if (!row || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => place());
    ro.observe(row);
    row.querySelectorAll("[data-i]").forEach((el) => ro.observe(el));
    return () => ro.disconnect();
  }, [place]);
  useEffect(() => {
    const row = tabs.current;
    const el = row?.querySelector<HTMLElement>(`[data-i="${i}"]`);
    if (!row || !el) return;
    const left = el.offsetLeft - (row.clientWidth - el.offsetWidth) / 2;
    const rtl = getComputedStyle(row).direction === "rtl";
    row.scrollTo({ left: rtl ? left - (row.scrollWidth - row.clientWidth) : left, behavior: "smooth" });
  }, [i]);

  const select = (k0: number, focus = false) => {
    const k = (k0 + n) % n;
    setI(k);
    if (focus) tabs.current?.querySelector<HTMLElement>(`[data-i="${k}"]`)?.focus();
    const el = panel.current;
    if (el) {
      const r = el.getBoundingClientRect();
      if (r.top < 64 || r.bottom > window.innerHeight) {
        const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
        el.scrollIntoView({ block: r.height + 72 > window.innerHeight ? "start" : "center", behavior: reduced ? "auto" : "smooth" });
      }
    }
  };
  const onKey = (e: KeyboardEvent) => {
    const step = getComputedStyle(e.currentTarget).direction === "rtl" ? -1 : 1;
    if (e.key === "ArrowRight") { e.preventDefault(); select(i + step, true); }
    else if (e.key === "ArrowLeft") { e.preventDefault(); select(i - step, true); }
    else if (e.key === "Home") { e.preventDefault(); select(0, true); }
    else if (e.key === "End") { e.preventDefault(); select(n - 1, true); }
  };

  return (
    <div className={cx("dm w-full", className)} data-enterprise-gallery>
      <div className={cx("flex justify-center", n === 1 && "hidden")}>
        <div ref={tabs} role="tablist" aria-label={tr("work.films.ui.tabs")} onKeyDown={onKey} onPointerLeave={() => setHover(null)}
          className="dm-tabs flex max-w-full gap-1 overflow-x-auto rounded-full bg-(--d-mist) p-1">
          <span ref={glass} aria-hidden className="dm-glass" />
          {films.map((f, k) => {
            const on = k === i;
            return (
              <button key={f.id} type="button" role="tab" data-i={k} data-film-tab={f.id} id={`${base}-tab-${k}`} aria-selected={on} aria-controls={`${base}-panel`} tabIndex={on ? 0 : -1}
                onClick={() => select(k)}
                onPointerEnter={(e) => { if (e.pointerType === "mouse") setHover(k); }}
                className={cx("dm-tab inline-flex h-11 shrink-0 items-center gap-1.5 overflow-hidden rounded-full px-4 text-[14px] font-medium transition-colors duration-500 ease-out focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--d-iris) sm:h-9",
                  on || hover === k ? "text-(--d-ink)" : "text-(--d-muted)")}>
                {f.tab}
              </button>
            );
          })}
        </div>
      </div>
      <div ref={panel} role="tabpanel" id={`${base}-panel`} aria-labelledby={`${base}-tab-${i}`} className="mt-6 scroll-mt-20 @3xl:mt-8">
        <FilmPlayer key={film.id} film={film} loop={n === 1} onEnd={next} />
        <p className="mx-auto mt-6 w-fit max-w-full rounded-full bg-(--d-paper) px-4 py-2 text-center text-[15px] leading-snug text-(--d-ink) ring-1 ring-(--d-line)">{film.title}</p>
      </div>
    </div>
  );
}
