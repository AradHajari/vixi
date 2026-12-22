import { Link } from "../../ui/link";
import { useState, type CSSProperties } from "react";
import { AppGlyph, Chevron } from "../marketing";
import { LineIcon } from "../marketing/line-icon";
import { Mascot } from "../../ui/brand/mascot";
import { usePagePath, useT } from "../../ui/i18n/provider";
import { useNav } from "./mega-menu";
import { isActive, isPanel, type NavPanel } from "./nav-data";
import { WEB_APP_URL } from "../../lib/site";

/**
 * The phone / tablet menu: a full-screen sheet under the bar that slides and fades in (360 ms). Each top item
 * with a panel is an accordion with the same groups as the desktop flyout; its height eases open (grid rows
 * 0fr → 1fr), so nothing jumps. Pricing is a plain link. One accordion open at a time.
 */
export function MobileMenu({ open, onClose }: { open: boolean; onClose: () => void }) {
  const path = usePagePath();
  const [section, setSection] = useState<string | null>(null);
  const nav = useNav();
  const t = useT("header");

  return (
    <div
      id="mobile-nav"
      inert={!open}
      aria-hidden={!open}
      data-open={open ? "" : undefined}
      className="mob-sheet lg:hidden"
    >
      <nav
        aria-label={t("mobileNav")}
        className="container-wide flex min-h-full flex-col pb-[max(24px,env(safe-area-inset-bottom))] pt-3"
      >
        <ul className="flex flex-col">
          {nav.map((n, i) => {
            const style = { "--i": i } as CSSProperties;
            if (!isPanel(n)) {
              return (
                <li key={n.id} className="mob-i border-b border-line/70" style={style}>
                  <Link
                    href={n.href}
                    onClick={onClose}
                    aria-current={isActive(path, n.href) ? "page" : undefined}
                    className="mob-row"
                  >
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
                  <svg
                    viewBox="0 0 16 16"
                    aria-hidden
                    className="mob-chev ms-auto size-4 text-muted"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.8"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <path d="m3.5 6 4.5 4.5L12.5 6" />
                  </svg>
                </button>
                <div
                  id={`mob-p-${n.id}`}
                  className="mob-acc"
                  data-open={expanded ? "" : undefined}
                  inert={!expanded}
                >
                  <div className="min-h-0 overflow-hidden">
                    <Accordion p={n} path={path} onClose={onClose} />
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
        <div
          className="mob-i mt-8 grid grid-cols-2 gap-3"
          style={{ "--i": nav.length } as CSSProperties}
        >
          <a href={WEB_APP_URL} className="btn-pill btn-pill-secondary">
            {t("webApp")}
          </a>
          <Link href="/download" className="btn-pill btn-pill-primary">
            {t("download")}
          </Link>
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
                <Link
                  href={l.href}
                  onClick={onClose}
                  aria-current={isActive(path, l.href) ? "page" : undefined}
                  className="flex items-center gap-3 py-2.5"
                >
                  {l.icon && (
                    <LineIcon name={l.icon} className="size-8 rounded-[10px] [&>svg]:size-[17px]" />
                  )}
                  <span className="min-w-0 flex-1">
                    <span className="block text-[17px] font-medium tracking-[-0.012em] text-ink">
                      {l.label}
                    </span>
                    {l.line && (
                      <span className="mt-0.5 block text-[13.5px] leading-snug text-muted">
                        {l.line}
                      </span>
                    )}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </div>
      ))}
      {p.apps && (
        <ul className="space-y-1">
          {p.apps.groups.map((g) => (
            <li key={g.title}>
              <Link
                href={g.href}
                onClick={onClose}
                className="flex items-center justify-between gap-3 py-2.5"
              >
                <span className="text-[17px] font-medium tracking-[-0.012em] text-ink">
                  {g.title}
                </span>
                <span className="flex gap-1" aria-hidden>
                  {g.apps.slice(0, 3).map((id) => (
                    <AppGlyph key={id} app={id} size={28} decorative />
                  ))}
                </span>
              </Link>
            </li>
          ))}
          <li className="pt-1 text-[13.5px] text-muted">{p.apps.note}</li>
        </ul>
      )}
      {p.feature && (
        <Link
          href={p.feature.href}
          onClick={onClose}
          className="flex items-center gap-4 rounded-[20px] bg-mist p-4"
        >
          <Mascot pose={p.feature.pose} size={56} alt="" className="size-14 shrink-0" />
          <span className="text-[15px] font-semibold leading-snug tracking-[-0.012em] text-ink">
            {p.feature.title}
          </span>
        </Link>
      )}
      <Link href={p.overview.href} onClick={onClose} className="link-more text-[16px]">
        <span>{p.overview.label}</span>
        <Chevron />
      </Link>
    </div>
  );
}
