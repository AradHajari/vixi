"use client";
import { useDeferredValue, useId, useMemo, useRef, useState } from "react";
import { AppGlyph } from "@/components/marketing";
import { Badge } from "@/components/pages/badge";
import { cx } from "@vixi/ui/lib/cx";
import { useT } from "@vixi/ui/components/i18n/provider";
import { connectLabelsFor, groupsFor, integrationsFor, type ConnectStyle, type GroupId, type Integration } from "./integrations-data";

const ICONS = {
  key: <><circle cx="8.5" cy="12" r="3.8" /><path d="M12.3 12h8.2M17.5 12v3M20.5 12v2.4" /></>,
  card: <><rect x="3.5" y="6" width="17" height="12" rx="2.4" /><path d="M3.5 10h17M7 14.6h4" /></>,
};

function Tile({ it }: { it: Integration }) {
  if (it.app) return <AppGlyph app={it.app} size={40} decorative />;
  return (
    <span aria-hidden className="icon-tile inline-flex size-10 shrink-0 items-center justify-center rounded-[11px] bg-mist text-ink">
      <svg viewBox="0 0 24 24" className="size-[22px]" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">{it.icon && ICONS[it.icon]}</svg>
    </span>
  );
}

/** One compact row: glyph, name, one line of what it does, and how you connect. */
function Row({ it, labels }: { it: Integration; labels: Record<ConnectStyle, string> }) {
  const t = useT("integrations.browser");
  const soon = it.status === "soon";
  const pending = it.note === "Setup pending";
  const how = soon ? null : it.connectLabel ?? labels[it.connect];
  return (
    <article
      id={it.id}
      aria-labelledby={`${it.id}-name`}
      className="icon-host flex min-h-[76px] scroll-mt-40 items-center gap-4 px-5 py-3.5 transition-colors duration-700 target:bg-[var(--accent-soft)] sm:px-6"
    >
      <Tile it={it} />
      <div className="min-w-0 flex-1">
        <h3 id={`${it.id}-name`} className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[16px] font-semibold leading-tight tracking-[-0.012em] text-ink">
          {it.name}
          {pending && <Badge tone="pending" />}
        </h3>
        <p className="mt-1 text-[14.5px] leading-snug text-muted">{it.can[0]}</p>
      </div>
      {how && (
        <p className="hidden max-w-[220px] shrink-0 text-end text-[13.5px] leading-snug text-muted md:block">
          <span className="sr-only">{t("howSr")}</span>{how}
        </p>
      )}
    </article>
  );
}

const norm = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[^\p{L}\p{N} ]/gu, " ");

export function IntegrationsBrowser() {
  const tr = useT();
  const t = tr.sub("integrations.browser");
  const { INTEGRATIONS, GROUPS, CONNECT_LABEL } = useMemo(() => ({ INTEGRATIONS: integrationsFor(tr), GROUPS: groupsFor(tr), CONNECT_LABEL: connectLabelsFor(tr) }), [tr]);
  const [q, setQ] = useState("");
  const [group, setGroup] = useState<GroupId | "all">("all");
  const query = useDeferredValue(q);
  const searchId = useId();
  const top = useRef<HTMLDivElement>(null);
  // Results update below the bar: on the first keystroke or filter change, bring the list top into view.
  const reveal = () => {
    const el = top.current;
    if (!el) return;
    const y = el.getBoundingClientRect().top;
    if (y > window.innerHeight * 0.6 || y < 0) el.scrollIntoView({ block: "start", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  };

  const results = useMemo(() => {
    const terms = norm(query).split(/\s+/).filter(Boolean);
    return INTEGRATIONS.filter((it) => {
      if (group !== "all" && it.group !== group) return false;
      if (!terms.length) return true;
      const hay = norm([it.name, it.keywords, it.can.join(" "), GROUPS.find((g) => g.id === it.group)?.label].join(" "));
      return terms.every((x) => hay.includes(x));
    });
  }, [query, group, INTEGRATIONS, GROUPS]);

  const groups = GROUPS.map((g) => ({ ...g, items: results.filter((r) => r.group === g.id) })).filter((g) => g.items.length);

  return (
    <div ref={top} className="scroll-mt-14">
      <div className="sticky top-14 z-10 -mx-4 bg-mist/85 px-4 py-4 backdrop-blur-xl supports-[backdrop-filter]:bg-mist/70 sm:mx-0 sm:px-0">
        <div className="flex flex-col gap-4 xl:flex-row xl:items-center xl:justify-between">
          <div className="relative w-full xl:max-w-[260px]">
            <label htmlFor={searchId} className="sr-only">{t("searchLabel")}</label>
            <svg viewBox="0 0 20 20" className="pointer-events-none absolute start-4 top-1/2 size-[18px] -translate-y-1/2 text-muted" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden>
              <circle cx="8.8" cy="8.8" r="5.6" /><path d="m13 13 4 4" />
            </svg>
            <input
              id={searchId}
              type="search"
              value={q}
              onChange={(e) => { if (!q) reveal(); setQ(e.target.value); }}
              placeholder={t("searchPlaceholder")}
              autoComplete="off"
              className="h-11 w-full rounded-full bg-paper ps-11 pe-11 text-[16px] text-ink ring-1 ring-line placeholder:text-muted focus:outline-none focus-visible:ring-2 focus-visible:ring-iris [&::-webkit-search-cancel-button]:appearance-none"
            />
            {q && (
              <button type="button" aria-label={t("clear")} onClick={() => setQ("")} className="absolute end-1.5 top-1/2 inline-flex size-8 -translate-y-1/2 items-center justify-center rounded-full text-muted hover:bg-mist hover:text-ink">
                <svg viewBox="0 0 16 16" className="size-3.5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden><path d="m4 4 8 8M12 4l-8 8" /></svg>
              </button>
            )}
          </div>
          <div role="group" aria-label={t("filter")} className="-mx-4 flex scroll-px-4 gap-1.5 overflow-x-auto px-4 pb-0.5 [mask-image:linear-gradient(90deg,#000_85%,transparent)] rtl:[mask-image:linear-gradient(270deg,#000_85%,transparent)] [scrollbar-width:none] sm:mx-0 sm:flex-wrap sm:px-0 sm:[mask-image:none] [&::-webkit-scrollbar]:hidden">
            {[{ id: "all" as const, label: t("all") }, ...GROUPS].map((g) => {
              const on = group === g.id;
              return (
                <button
                  key={g.id}
                  type="button"
                  aria-pressed={on}
                  onClick={() => { setGroup(g.id); reveal(); }}
                  className={cx(
                    "h-11 shrink-0 whitespace-nowrap rounded-full px-4 sm:h-9 sm:px-3.5 text-[14px] font-medium tracking-[-0.01em] transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-iris",
                    on ? "bg-ink text-[var(--ink-fg)]" : "bg-paper text-ink ring-1 ring-line hover:bg-cloud",
                  )}
                >
                  {g.label}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      <p className="sr-only" aria-live="polite">{t("shown", { count: results.length })}</p>

      {groups.length ? (
        <div className="mt-8 space-y-12 lg:mt-12 lg:space-y-16">
          {groups.map((g) => (
            <section key={g.id} id={g.id === "soon" ? "soon" : `group-${g.id}`} aria-labelledby={`h-${g.id}`} className="grid scroll-mt-40 gap-4 lg:grid-cols-[280px_minmax(0,1fr)] lg:gap-10">
              <div className="lg:pt-5">
                <h2 id={`h-${g.id}`} className="font-display text-[clamp(22px,2.2vw,26px)] font-semibold tracking-[-0.022em] text-ink">{g.label}</h2>
                <p className="mt-1 text-[14px] text-muted">{g.id === "soon" ? t("onTheWay", { count: g.items.length }) : t("apps", { count: g.items.length })}</p>
              </div>
              <ul className="divide-y divide-line overflow-hidden rounded-[24px] bg-paper ring-1 ring-line">
                {g.items.map((it) => <li key={it.id}><Row it={it} labels={CONNECT_LABEL} /></li>)}
              </ul>
            </section>
          ))}
        </div>
      ) : (
        <div className="mt-12 rounded-[28px] bg-paper p-10 text-center ring-1 ring-line">
          <p className="font-display text-[22px] font-semibold tracking-[-0.02em] text-ink">{t("empty.title")}</p>
          <p className="mx-auto mt-2 max-w-[460px] text-[16px] leading-relaxed text-muted">{t("empty.body")}</p>
          <button type="button" onClick={() => { setQ(""); setGroup("all"); }} className="btn-pill btn-pill-secondary mt-6">{t("empty.all")}</button>
        </div>
      )}
    </div>
  );
}
