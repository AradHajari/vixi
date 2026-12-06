"use client";
import Link from "@vixi/ui/components/i18n/link";
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { Demo } from "./demo";
import { cx } from "./kit";
import { useT } from "@vixi/ui/components/i18n/provider";
import { EduDemo } from "./edu-demo";
import { DEMO_IDS, demoCopy, type DemoId } from "./types";
import { scenarioMeta, type ScenarioId, type ScenarioKey } from "./scenarios/meta";
import { eduMeta, type EduScenarioId } from "./scenarios/edu-meta";

/** One tab: a demo scenario (code.a, github.b ...) or an education film (edu.study ...). */
export type GalleryId = ScenarioId | EduScenarioId;

export type DemoShowcaseProps = {
  ids?: DemoId[];
  /** Play these scenarios (one tab each, in order; several tabs may share a demo id) instead of `ids`' a scenarios. See usage.ts. */
  scenarios?: readonly GalleryId[];
  /** Tab text: the demo's short label ("Code", default) or the scenario's own title (galleries of many scenarios). */
  labels?: "demo" | "scenario";
  /** Show the scenario's request and caption under the film (galleries). */
  details?: boolean;
  /** Window layout from tablet up, the chat in a phone frame on phones (use-case and audience pages). */
  responsive?: boolean;
  /** Advance to the next demo when one finishes (default true). A click on a tab picks that demo; the sequence carries on from there. */
  autoAdvance?: boolean;
  /** Optional "Learn more ›" link per tab, shown quietly under the active demo. */
  hrefs?: Partial<Record<DemoId, string>>;
  className?: string;
};

/** Apple-style tabbed showcase: segmented tabs under a liquid-glass capsule, no progress line (Arad). */
export function DemoShowcase({ ids: idsProp = DEMO_IDS, scenarios, labels = "demo", details = false, responsive = false, autoAdvance = true, hrefs, className }: DemoShowcaseProps) {
  const items: readonly GalleryId[] = scenarios ?? idsProp.map((d) => `${d}.a` as ScenarioId);
  const ids = items; // one tab per scenario, in order
  const base = useId();
  const tr = useT();
  const [i, setI] = useState(0);
  const tabs = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const auto = autoAdvance && ids.length > 1;
  const id = ids[i] ?? ids[0];
  const isEdu = id.startsWith("edu.");
  const demo = (isEdu ? "code" : id.split(".")[0]) as DemoId;
  const key = (isEdu ? "a" : id.split(".")[1]) as ScenarioKey;
  const next = () => setI((k) => (k + 1) % ids.length);
  const tabLabel = (x: GalleryId) => x.startsWith("edu.") ? eduMeta(x as EduScenarioId, tr).title
    : labels === "scenario" ? scenarioMeta(x as ScenarioId, tr).title : demoCopy(x.split(".")[0] as DemoId, tr).label;
  const info = isEdu ? eduMeta(id as EduScenarioId, tr) : scenarioMeta(id as ScenarioId, tr);

  // Liquid-glass indicator: rests on the active tab, glides to the hovered one (mouse only). Measured from the
  // tabs' own boxes (offsetLeft/Width inside the scrolling row), re-measured on any resize (fonts, viewport, badges).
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

  // Keep the active pill visible in the horizontally scrolling row (without scrolling the page).
  useEffect(() => {
    const row = tabs.current;
    const el = row?.querySelector<HTMLElement>(`[data-i="${i}"]`);
    if (!row || !el) return;
    const left = el.offsetLeft - (row.clientWidth - el.offsetWidth) / 2;
    // RTL rows scroll in negative offsets from the right edge.
    const rtl = getComputedStyle(row).direction === "rtl";
    row.scrollTo({ left: rtl ? left - (row.scrollWidth - row.clientWidth) : left, behavior: "smooth" });
  }, [i]);

  const select = (n: number, focus = false) => {
    const k = (n + ids.length) % ids.length;
    setI(k);
    if (focus) tabs.current?.querySelector<HTMLElement>(`[data-i="${k}"]`)?.focus();
    // Bring the whole demo window into view so its payoff (approval, result) never plays below the fold.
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
    else if (e.key === "End") { e.preventDefault(); select(ids.length - 1, true); }
  };

  return (
    <div className={cx("dm w-full", className)}>
      <div className="flex justify-center">
        <div ref={tabs} role="tablist" aria-label={tr("demos.showcase.tabs")} onKeyDown={onKey} onPointerLeave={() => setHover(null)}
          className="dm-tabs flex max-w-full gap-1 overflow-x-auto rounded-full bg-(--d-mist) p-1">
          <span ref={glass} aria-hidden className="dm-glass" />
          {ids.map((d, k) => {
            const on = k === i;
            return (
              <button key={d} type="button" role="tab" data-i={k} data-scenario-tab={d} id={`${base}-tab-${k}`} aria-selected={on} aria-controls={`${base}-panel`} tabIndex={on ? 0 : -1}
                onClick={() => select(k)}
                onPointerEnter={(e) => { if (e.pointerType === "mouse") setHover(k); }}
                className={cx("dm-tab inline-flex h-11 shrink-0 sm:h-9 items-center gap-1.5 overflow-hidden rounded-full px-4 text-[14px] font-medium transition-colors duration-500 ease-out focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--d-iris)",
                  on || hover === k ? "text-(--d-ink)" : "text-(--d-muted)")}>
                {tabLabel(d)}
              </button>
            );
          })}
        </div>
      </div>
      <div ref={panel} role="tabpanel" id={`${base}-panel`} aria-labelledby={`${base}-tab-${i}`} className="mt-6 scroll-mt-20 @3xl:mt-8">
        {isEdu ? <EduDemo key={id} id={id as EduScenarioId} loop={!auto} onEnd={auto ? next : undefined} />
          : responsive ? (
            <>
              <div className="hidden md:block"><Demo key={id} id={demo} scenario={key} variant="window" loop={!auto} onEnd={auto ? next : undefined} /></div>
              <div className="md:hidden"><Demo key={id} id={demo} scenario={key} variant="phone" loop={!auto} onEnd={auto ? next : undefined} /></div>
            </>
          ) : <Demo key={id} id={demo} scenario={key} loop={!auto} onEnd={auto ? next : undefined} />}
        {details && (
          <div className="mx-auto mt-6 max-w-[640px] text-center">
            <p className="mx-auto w-fit max-w-full rounded-full bg-(--d-paper) px-4 py-2 text-[15px] leading-snug text-(--d-ink) ring-1 ring-(--d-line)">{tr("useCasePage.detail.quote", { prompt: info.prompt })}</p>
            <p className="mt-3 text-[15px] leading-relaxed text-(--d-muted)">{info.caption}</p>
          </div>
        )}
        {!isEdu && hrefs?.[demo] && (
          <p className="mt-5 text-center">
            <Link href={hrefs[demo]!} className="link-more text-[15px]" aria-label={tr("demos.showcase.learnMoreLabel", { title: demoCopy(demo, tr).title })}>
              {tr("demos.showcase.learnMore")} <span className="chev" aria-hidden>›</span>
            </Link>
          </p>
        )}
      </div>
    </div>
  );
}
