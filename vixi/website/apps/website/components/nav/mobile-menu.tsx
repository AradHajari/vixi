"use client";
import Link from "@vixi/ui/components/i18n/link";
import { useEffect, useState, type CSSProperties } from "react";
import { AppGlyph, Chevron } from "@/components/marketing";
import { UseCaseIcon } from "@/components/use-cases/use-case-icon";
import { cx } from "@vixi/ui/lib/cx";
import { MascotImg } from "@vixi/ui/components/brand/responsive";
import { useT } from "@vixi/ui/components/i18n/provider";
import { NavTile, StatusBadge, SubChips, useNav } from "./mega-menu";
import { isActive, isPanel, type NavPanel } from "./nav-data";

/**
 * The phone / tablet menu: a full-screen sheet under the bar that slides and fades in (360 ms). Each top item
 * with a panel is an accordion with the same groups as the desktop flyout; its height eases open (grid rows
 * 0fr → 1fr), so nothing jumps. Pricing is a plain link. One accordion open at a time.
 */
export function MobileMenu({ open, path, onClose }: { open: boolean; path: string; onClose: () => void }) {
  const [section, setSection] = useState<string | null>(null);
  const nav = useNav();
  const t = useT("header");
  useEffect(() => { if (!open) setSection(null); }, [open]);

  return (
    <div id="mobile-nav" inert={!open} aria-hidden={!open} data-open={open ? "" : undefined} className="mob-sheet lg:hidden">
      <nav aria-label={t("mobileNav")} className="container-wide flex min-h-full flex-col pb-[max(24px,env(safe-area-inset-bottom))] pt-3">
        <ul className="flex flex-col">
          {nav.map((n, i) => {
            const style = { "--i": i } as CSSProperties;
            if (!isPanel(n)) {
              return (
                <li key={n.id} className="mob-i border-b border-line/70" style={style}>
                  <Link href={n.href} onClick={onClose} aria-current={isActive(path, n.href) ? "page" : undefined} className="mob-row">
                    {n.label}
                  </Link>
                </li>
              );
            }
            const expanded = section === n.id;
            return (
              <li key={n.id} className="mob-i border-b border-line/70" style={style}>
                <button
                  type="button"
                  className="mob-row w-full"
                  aria-expanded={expanded}
                  aria-controls={`mob-p-${n.id}`}
                  onClick={() => setSection(expanded ? null : n.id)}
                >
                  <span>{n.label}</span>
                  <svg viewBox="0 0 16 16" aria-hidden className="mob-chev ms-auto size-4 text-muted" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="m3.5 6 4.5 4.5L12.5 6" /></svg>
                </button>
                <div id={`mob-p-${n.id}`} className="mob-acc" data-open={expanded ? "" : undefined} inert={!expanded}>
                  <div className="min-h-0 overflow-hidden">
                    <Accordion p={n} path={path} onClose={onClose} />
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
        <div className="mob-i mt-8 grid grid-cols-2 gap-3" style={{ "--i": nav.length } as CSSProperties}>
          <Link href="https://app.tavix.dev/sign-in" onClick={onClose} className="btn-pill btn-pill-secondary">{t("signIn")}</Link>
          <Link href="https://app.tavix.dev/sign-up" onClick={onClose} className="btn-pill btn-pill-primary">{t("getTuti")}</Link>
        </div>
      </nav>
    </div>
  );
}

function Accordion({ p, path, onClose }: { p: NavPanel; path: string; onClose: () => void }) {
  return (
    <div className="space-y-6 pb-6 pt-1">
      {p.groups.map((g) => (
        <div key={g.title}>
          <p className="mb-1 text-[12.5px] font-medium text-muted">{g.title}</p>
          <ul>
            {g.links.map((l) => (
              <li key={l.label + l.href}>
                <Link href={l.href} onClick={onClose} aria-current={isActive(path, l.href) ? "page" : undefined} className="flex items-center gap-3 py-2.5">
                  {l.icon && <UseCaseIcon slug={l.icon} className="size-8 rounded-[10px] [&>svg]:size-[17px]" />}
                  {l.glyph && <NavTile glyph={l.glyph} />}
                  <span className="min-w-0 flex-1">
                    <span className="block text-[17px] font-medium tracking-[-0.012em] text-ink">{l.label}</span>
                    {l.line && <span className="mt-0.5 block text-[13.5px] leading-snug text-muted">{l.line}</span>}
                  </span>
                  <StatusBadge s={l.status === "live" ? undefined : l.status} className="!self-center" />
                </Link>
                {l.sub && <SubChips links={l.sub} label={l.label} className="pb-2.5" />}
              </li>
            ))}
          </ul>
        </div>
      ))}
      {p.apps && (
        <ul className="space-y-1">
          {p.apps.groups.map((g) => (
            <li key={g.title}>
              <Link href={g.href} onClick={onClose} className="flex items-center justify-between gap-3 py-2.5">
                <span className="text-[17px] font-medium tracking-[-0.012em] text-ink">{g.title}</span>
                <span className="flex gap-1" aria-hidden>{g.apps.slice(0, 3).map((id) => <AppGlyph key={id} app={id} size={28} decorative />)}</span>
              </Link>
            </li>
          ))}
          <li className="pt-1 text-[13.5px] text-muted">{p.apps.note}</li>
        </ul>
      )}
      {p.footer && (
        <ul className="flex flex-wrap gap-2">
          {p.footer.map((l) => <li key={l.href}><Link href={l.href} onClick={onClose} className="mm-chip">{l.label}</Link></li>)}
        </ul>
      )}
      {p.feature && (
        <Link href={p.feature.href} onClick={onClose} className="flex items-center gap-4 rounded-[20px] bg-mist p-4">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <MascotImg pose={p.feature.pose} px={56} alt="" width={56} height={56} loading="lazy" decoding="async" className="size-14 shrink-0 select-none" draggable={false} />
          <span className="text-[15px] font-semibold leading-snug tracking-[-0.012em] text-ink">{p.feature.title}</span>
        </Link>
      )}
      <Link href={p.overview.href} onClick={onClose} className="link-more text-[16px]"><span>{p.overview.label}</span><Chevron /></Link>
    </div>
  );
}
