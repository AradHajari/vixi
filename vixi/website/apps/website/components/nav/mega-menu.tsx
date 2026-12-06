"use client";
import Link from "@vixi/ui/components/i18n/link";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { AppGlyph, appName, Chevron } from "@/components/marketing";
import { Badge } from "@/components/pages/badge";
import { UseCaseIcon } from "@/components/use-cases/use-case-icon";
import { Glyph } from "@/components/work/visuals";
import { cx } from "@vixi/ui/lib/cx";
import { MascotImg } from "@vixi/ui/components/brand/responsive";
import { useT } from "@vixi/ui/components/i18n/provider";
import { buildNav, isActive, isPanel, type NavGroup, type NavLink, type NavPanel } from "./nav-data";

/**
 * The desktop mega-menu (apple.com-style flyouts). Hover a top item (120 ms intent) or press Enter / Space / ↓ on
 * it: one full-width sheet slides down under the bar (height + opacity, 280 ms) while the page behind dims and
 * blurs a little. Moving to another item cross-fades the content inside the same sheet and eases its height, so it
 * never collapses. It closes 200 ms after the pointer leaves, on Esc (focus returns to the item), on scroll, on
 * route change and when focus leaves the header. Touch: tap an item to open or close it.
 *
 * Split in three parts so the header can place them: `MegaNav` (the items, inside the bar), `MegaSheet` (a sibling
 * of the bar, so its backdrop blur sees the page) and `MegaScrim` (the dim layer). They share `useMegaMenu()`.
 */

/** The navigation in the current language (memoized per locale). */
export function useNav() {
  const t = useT();
  return useMemo(() => buildNav(t), [t]);
}
const OPEN_DELAY = 120;
const CLOSE_DELAY = 200;
const FOCUSABLE = 'a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])';

export type MegaMenu = ReturnType<typeof useMegaMenu>;

export function useMegaMenu(path: string) {
  const nav = useNav();
  const [open, setOpenState] = useState<string | null>(null);
  const openRef = useRef<string | null>(null);
  const openedAt = useRef(0);
  const viaHover = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const sheetRef = useRef<HTMLDivElement>(null);
  const navRef = useRef<HTMLElement>(null);

  const set = useCallback((id: string | null) => {
    if (openRef.current === id) return;
    if (id && !openRef.current) openedAt.current = performance.now();
    openRef.current = id;
    setOpenState(id);
  }, []);
  const clear = () => { if (timer.current) clearTimeout(timer.current); timer.current = undefined; };

  /** Pointer entered a top item. Opens after the intent delay; switches at once when a panel is already open. */
  const hoverOpen = useCallback((id: string) => {
    clear();
    viaHover.current = true;
    if (openRef.current) { set(id); return; }
    timer.current = setTimeout(() => set(id), OPEN_DELAY);
  }, [set]);
  const hoverClose = useCallback(() => {
    clear();
    if (!openRef.current) return;
    timer.current = setTimeout(() => set(null), CLOSE_DELAY);
  }, [set]);
  const keep = useCallback(() => clear(), []);
  const close = useCallback((focusTrigger = false) => {
    clear();
    const was = openRef.current;
    set(null);
    if (focusTrigger && was) document.getElementById(`mm-t-${was}`)?.focus();
  }, [set]);

  const focusFirst = useCallback((id: string) => {
    // Wait for the panel to lose `inert` before moving focus into it.
    requestAnimationFrame(() => requestAnimationFrame(() => {
      document.getElementById(`mm-p-${id}`)?.querySelector<HTMLElement>(FOCUSABLE)?.focus();
    }));
  }, []);

  /** Click / tap / Enter on a top item. A click right after a hover-open keeps the panel (no flicker). */
  const press = useCallback((id: string, keyboard: boolean) => {
    clear();
    const cur = openRef.current;
    if (!keyboard && cur === id && viaHover.current && performance.now() - openedAt.current < 900) return;
    viaHover.current = false;
    if (cur === id) { set(null); return; }
    set(id);
    if (keyboard) focusFirst(id);
  }, [set, focusFirst]);

  // Route change closes the menu.
  useEffect(() => { clear(); set(null); }, [path, set]);

  // Esc, scroll, outside focus and resize close it.
  useEffect(() => {
    if (!open) return;
    const y0 = window.scrollY;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { e.preventDefault(); close(true); } };
    const onScroll = () => { if (Math.abs(window.scrollY - y0) > 8) close(); };
    const onFocus = (e: FocusEvent) => {
      const t = e.target as Node | null;
      if (t && !sheetRef.current?.contains(t) && !navRef.current?.contains(t)) close();
    };
    const mq = matchMedia("(min-width: 1024px)");
    const onMq = () => { if (!mq.matches) close(); };
    window.addEventListener("keydown", onKey);
    window.addEventListener("scroll", onScroll, { passive: true });
    document.addEventListener("focusin", onFocus);
    mq.addEventListener("change", onMq);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("scroll", onScroll);
      document.removeEventListener("focusin", onFocus);
      mq.removeEventListener("change", onMq);
    };
  }, [open, close]);

  useEffect(() => () => clear(), []);

  return { nav, open, path, hoverOpen, hoverClose, keep, close, press, focusFirst, sheetRef, navRef };
}

/** Tab order: item → its panel's links → the next item. Shift+Tab walks back the same way. */
function tabBetween(m: MegaMenu, e: ReactKeyboardEvent, id: string) {
  if (e.key !== "Tab") return;
  const panel = document.getElementById(`mm-p-${id}`);
  const items = [...(panel?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])];
  if (!items.length) return;
  const trigger = document.getElementById(`mm-t-${id}`);
  const active = document.activeElement as HTMLElement | null;
  if (active === trigger && !e.shiftKey) { e.preventDefault(); items[0].focus(); return; }
  if (active === items[0] && e.shiftKey) { e.preventDefault(); trigger?.focus(); return; }
  if (active === items[items.length - 1] && !e.shiftKey) {
    // Move to the next top item (or whatever follows the nav) and close.
    const tops = [...(m.navRef.current?.querySelectorAll<HTMLElement>("[data-mm-top]") ?? [])].filter((el) => el.offsetParent !== null);
    const next = tops[tops.indexOf(trigger as HTMLElement) + 1];
    e.preventDefault();
    m.close();
    if (next) next.focus();
    else {
      const after = [...(document.querySelector("[data-mm-after]")?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])].find((el) => el.offsetParent !== null);
      after?.focus();
    }
  }
}

/** The top items. Panels are buttons with aria-expanded; Pricing stays a plain link. */
export function MegaNav({ m, className }: { m: MegaMenu; className?: string }) {
  const t = useT("header");
  return (
    <nav ref={m.navRef} aria-label={t("mainNav")} className={className} onPointerLeave={(e) => { if (e.pointerType === "mouse") m.hoverClose(); }}>
      <ul className="flex items-center">
        {m.nav.map((n) => {
          if (!isPanel(n)) {
            const current = isActive(m.path, n.href);
            return (
              <li key={n.id}>
                <Link
                  href={n.href}
                  data-mm-top
                  aria-current={current ? "page" : undefined}
                  onPointerEnter={(e) => { if (e.pointerType === "mouse") m.hoverClose(); }}
                  className={cx("mm-top", current && "is-current")}
                >
                  {n.label}
                </Link>
              </li>
            );
          }
          const expanded = m.open === n.id;
          const current = n.groups.some((g) => g.links.some((l) => isActive(m.path, l.href))) || isActive(m.path, n.overview.href);
          return (
            <li key={n.id} className={cx(n.wide && "hidden xl:block")}>
              <button
                type="button"
                id={`mm-t-${n.id}`}
                data-mm-top
                aria-expanded={expanded}
                aria-controls={`mm-p-${n.id}`}
                onPointerEnter={(e) => { if (e.pointerType === "mouse") m.hoverOpen(n.id); }}
                onClick={(e) => m.press(n.id, e.detail === 0)}
                onKeyDown={(e) => {
                  if (e.key === "ArrowDown") { e.preventDefault(); if (m.open !== n.id) m.press(n.id, true); else m.focusFirst(n.id); }
                  else if (expanded) tabBetween(m, e, n.id);
                }}
                className={cx("mm-top", (expanded || current) && "is-current")}
              >
                {n.label}
              </button>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

/** The flyout sheet: one surface whose height follows the active panel; panels cross-fade inside it. */
export function MegaSheet({ m, tone }: { m: MegaMenu; tone?: "dark" }) {
  const [heights, setHeights] = useState<Record<string, number>>({});
  const inner = useRef<Record<string, HTMLDivElement | null>>({});

  useLayoutEffect(() => {
    const ro = new ResizeObserver(() => {
      const next: Record<string, number> = {};
      for (const [id, el] of Object.entries(inner.current)) if (el) next[id] = el.offsetHeight;
      setHeights(next);
    });
    for (const el of Object.values(inner.current)) if (el) ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const h = m.open ? heights[m.open] ?? 0 : 0;
  return (
    <div
      ref={m.sheetRef}
      data-theme={tone}
      data-open={m.open ? "" : undefined}
      className="mm-sheet hidden lg:block"
      style={{ height: h } as CSSProperties}
      onPointerEnter={(e) => { if (e.pointerType === "mouse") m.keep(); }}
      onPointerLeave={(e) => { if (e.pointerType === "mouse") m.hoverClose(); }}
    >
      {m.nav.filter(isPanel).map((p) => {
        const active = m.open === p.id;
        return (
          <div
            key={p.id}
            id={`mm-p-${p.id}`}
            role="region"
            aria-labelledby={`mm-t-${p.id}`}
            data-active={active ? "" : undefined}
            inert={!active}
            className="mm-panel"
            onKeyDown={(e) => tabBetween(m, e, p.id)}
          >
            <div ref={(el) => { inner.current[p.id] = el; }} className="container-wide pb-11 pt-8">
              <PanelBody p={p} />
            </div>
          </div>
        );
      })}
    </div>
  );
}

/** Dims and softly blurs the page behind an open sheet; a click on it closes the menu. */
export function MegaScrim({ m }: { m: MegaMenu }) {
  return <div aria-hidden data-open={m.open ? "" : undefined} className="mm-scrim hidden lg:block" onClick={() => m.close()} onPointerEnter={(e) => { if (e.pointerType === "mouse") m.hoverClose(); }} />;
}

/* ---------- panel content ---------- */

/** Stagger index for the items' entrance (CSS: 60 ms + i × 22 ms). Columns start one step apart. */
const st = (i: number): CSSProperties => ({ "--i": i } as CSSProperties);

function PanelBody({ p }: { p: NavPanel }) {
  if (p.apps) return <AppsPanel p={p} />;
  if (p.id === "download") return <DownloadPanel p={p} />;
  if (p.id === "use-cases") return <UseCasesPanel p={p} />;
  return (
    <div>
      <div className={cx("grid gap-12 xl:gap-16", p.groups.length === 1 && p.groups[0].twoCol ? "grid-cols-[minmax(0,1fr)_minmax(0,300px)]" : "grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)_minmax(0,300px)]")}>
        {p.groups.map((g, c) => <LinkColumn key={g.title} g={g} col={c} />)}
        {p.feature && <FeatureCard f={p.feature} i={p.groups.length + 1} />}
      </div>
      {p.footer && <FooterRow p={p} i={p.groups.reduce((n, g) => n + g.links.length, 0) + 2} />}
    </div>
  );
}

function ColTitle({ children, i }: { children: string; i: number }) {
  return <p className="mm-i mb-3 text-[12.5px] font-medium tracking-[-0.003em] text-muted" style={st(i)}>{children}</p>;
}

function LinkColumn({ g, col }: { g: NavGroup; col: number }) {
  return (
    <div>
      <ColTitle i={col}>{g.title}</ColTitle>
      <ul className={cx("-mx-3", g.twoCol ? "grid grid-flow-col grid-cols-2 grid-rows-4 gap-x-6 gap-y-0.5" : g.primary ? "space-y-0.5" : "space-y-0")}>
        {g.links.map((l, j) => (
          <li key={l.href + l.label} className="mm-i" style={st(col + j + 1)}>
            <Link href={l.href} className={cx("mm-link group rounded-xl px-3 py-2", l.glyph ? "flex items-center gap-3" : "block")}>
              {l.glyph && <NavTile glyph={l.glyph} />}
              <span className="min-w-0">
                <span className={cx("block text-ink", g.primary ? "font-display text-[19px] font-semibold leading-tight tracking-[-0.018em]" : "text-[15px] font-medium leading-snug tracking-[-0.01em]")}>{l.label}</span>
                {l.line && <span className="mt-0.5 block text-[13px] leading-snug text-muted">{l.line}</span>}
              </span>
            </Link>
            {l.sub && <SubChips links={l.sub} label={l.label} className="mb-1.5 mt-0.5 px-3" />}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** A Work-set glyph on a mist tile, like the use-case icons. */
export function NavTile({ glyph }: { glyph: NonNullable<NavLink["glyph"]> }) {
  return (
    <span aria-hidden className="icon-tile icon-tile-soft inline-flex size-9 shrink-0 items-center justify-center rounded-[11px] bg-mist text-ink">
      <Glyph name={glyph} className="size-[18px]" />
    </span>
  );
}

/** Quiet links under the columns, then the overview link at the end. */
function FooterRow({ p, i }: { p: NavPanel; i: number }) {
  return (
    <div className="mm-i mt-6 flex items-center justify-between gap-6 border-t border-line pt-5" style={st(i)}>
      <ul className="flex items-center gap-2">
        {p.footer!.map((l) => (
          <li key={l.href}><Link href={l.href} className="mm-chip">{l.label}</Link></li>
        ))}
      </ul>
      <OverviewLink p={p} i={0} className="!animate-none" />
    </div>
  );
}

/** Follow-on links as small chips; "Soon" ones carry a quiet iris tag. */
export function SubChips({ links, label, className }: { links: NavLink[]; label: string; className?: string }) {
  const t = useT("common");
  return (
    <ul aria-label={t("more", { label })} className={cx("flex flex-wrap gap-1.5", className)}>
      {links.map((s) => (
        <li key={s.href}>
          <Link href={s.href} className="mm-chip">
            {s.label}
          </Link>
        </li>
      ))}
    </ul>
  );
}

function FeatureCard({ f, i }: { f: NonNullable<NavPanel["feature"]>; i: number }) {
  return (
    <Link href={f.href} className="mm-i mm-card group relative flex min-h-[220px] flex-col justify-end self-start overflow-hidden rounded-[22px] p-5" style={st(i)}>
      {/* eslint-disable-next-line @next/next/no-img-element -- small, eager: it must be there the moment the sheet opens */}
      <MascotImg pose={f.pose} px={120} alt="" width={120} height={120} loading="lazy" decoding="async" className="mm-card-art pointer-events-none absolute end-4 top-3 size-[120px] select-none" draggable={false} />
      <span className="relative max-w-[200px] font-display text-[17px] font-semibold leading-[1.2] tracking-[-0.016em] text-ink">{f.title}</span>
      <span className="link-more relative mt-2 text-[14px]"><span>{f.cta}</span><Chevron /></span>
    </Link>
  );
}

function UseCasesPanel({ p }: { p: NavPanel }) {
  const t = useT();
  return (
    <div className="grid grid-cols-[repeat(3,minmax(0,1fr))_minmax(0,240px)] gap-12 xl:gap-16">
      {p.groups.map((g, c) => (
        <div key={g.title}>
          <ColTitle i={c}>{g.title}</ColTitle>
          <ul className="-mx-3">
            {g.links.map((l, j) => (
              <li key={l.href} className="mm-i" style={st(c + j + 1)}>
                <Link href={l.href} className="mm-link flex items-center gap-3 rounded-xl px-3 py-1.5">
                  <UseCaseIcon slug={l.icon!} className="size-8 rounded-[10px] [&>svg]:size-[17px]" />
                  <span className="text-[15px] font-medium tracking-[-0.01em] text-ink">{l.label}</span>
                  {l.status === "soon" && <Badge tone="soon" className="ms-auto">{t("common.status.soon")}</Badge>}
                </Link>
              </li>
            ))}
          </ul>
        </div>
      ))}
      <div className="flex flex-col">
        <ColTitle i={3}>{t("nav.useCases.every")}</ColTitle>
        <p className="mm-i text-[13px] leading-snug text-muted" style={st(4)}>{t("nav.useCases.everyLine")}</p>
        <OverviewLink p={p} i={5} className="mt-3" />
      </div>
    </div>
  );
}

function AppsPanel({ p }: { p: NavPanel }) {
  const t = useT();
  const a = p.apps!;
  return (
    <div>
      <div className="grid grid-cols-5 gap-8 xl:gap-12">
        {a.groups.map((g, c) => (
          <Link key={g.title} href={g.href} className="mm-i mm-link group -mx-3 block rounded-2xl px-3 py-2.5" style={st(c)}>
            <span className="block text-[15px] font-medium tracking-[-0.01em] text-ink">{g.title}</span>
            <span className="mt-3 flex gap-1.5" aria-hidden>
              {g.apps.map((id) => <AppGlyph key={id} app={id} size={34} decorative />)}
            </span>
            <span className="mt-2.5 block text-[12.5px] leading-snug text-muted">{g.apps.map((id) => appName(t, id)).join(t("marketing.listSeparator"))}</span>
          </Link>
        ))}
      </div>
      <div className="mm-i mt-6 flex items-center justify-between gap-6 border-t border-line pt-5" style={st(a.groups.length)}>
        <p className="flex items-center gap-2.5 text-[14px] text-muted">
          <AppGlyph app="browser" size={24} decorative />
          {a.note}
        </p>
        <OverviewLink p={p} i={0} className="!animate-none" />
      </div>
    </div>
  );
}

function DownloadPanel({ p }: { p: NavPanel }) {
  const links = p.groups[0].links;
  return (
    <div>
      <ColTitle i={0}>{p.groups[0].title}</ColTitle>
      <ul className="grid grid-cols-4 gap-4">
        {links.map((l, j) => (
          <li key={l.label} className="mm-i" style={st(j + 1)}>
            <Link href={l.href} className="mm-card flex h-full flex-col rounded-[20px] p-5">
              <StatusBadge s={l.status} />
              <span className="mt-6 font-display text-[19px] font-semibold tracking-[-0.018em] text-ink">{l.label}</span>
              <span className="mt-1 text-[13px] leading-snug text-muted">{l.line}</span>
            </Link>
          </li>
        ))}
      </ul>
      <div className="mt-5 flex justify-end"><OverviewLink p={p} i={links.length + 1} /></div>
    </div>
  );
}

export function StatusBadge({ s, className }: { s?: NavLink["status"]; className?: string }) {
  const t = useT("common.status");
  if (!s) return null;
  if (s === "soon") return <Badge tone="soon" className={cx("self-start", className)} />;
  if (s === "beta") return <Badge tone="preview" className={cx("self-start", className)}>{t("beta")}</Badge>;
  return <Badge tone="live" className={cx("self-start", className)}>{t("available")}</Badge>;
}

function OverviewLink({ p, i, className }: { p: NavPanel; i: number; className?: string }) {
  return (
    <Link href={p.overview.href} className={cx("mm-i link-more self-start text-[14px]", className)} style={st(i)}>
      <span>{p.overview.label}</span><Chevron />
    </Link>
  );
}
