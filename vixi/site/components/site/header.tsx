"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { Logo } from "@/components/brand/logo";
import { Mascot } from "@/components/brand/mascot";
import { Chevron } from "@/components/marketing/section";
import { Icon } from "@/components/marketing/icons";
import { REPO_URL, SIGN_IN_URL, SIGN_UP_URL } from "@/lib/site";
import { cx } from "@/lib/cx";
import { LanguageSwitcher } from "./language-switcher";
import { NAV, isPanel, type NavLink, type NavPanel } from "./nav-data";
import { ThemeToggle } from "./theme";

/** True while the header's midline sits over a section marked data-header-tone="dark". */
function useOverDark(path: string) {
  const [over, setOver] = useState(false);
  useEffect(() => {
    const bands = [...document.querySelectorAll<HTMLElement>('[data-header-tone="dark"]')];
    let raf = 0;
    const check = () => {
      raf = 0;
      setOver(bands.some((b) => { const r = b.getBoundingClientRect(); return r.top < 28 && r.bottom > 28; }));
    };
    const onScroll = () => { if (!raf) raf = requestAnimationFrame(check); };
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll, { passive: true });
    return () => { window.removeEventListener("scroll", onScroll); window.removeEventListener("resize", onScroll); cancelAnimationFrame(raf); };
  }, [path]);
  return over;
}

function PanelLink({ link, primary, onNavigate }: { link: NavLink; primary?: boolean; onNavigate: () => void }) {
  const t = useTranslations("common.nav");
  const hasLine = !link.useCase && t.has(`${link.key}.line`);
  const label = link.useCase ? t(`${link.key}`) : t(`${link.key}.label`);
  return (
    <Link href={link.href} onClick={onNavigate} className="group flex items-center gap-3 rounded-xl py-1.5 outline-offset-4">
      {link.icon && (
        <span className="icon-tile size-10 rounded-[12px] bg-mist text-ink">
          <Icon name={link.icon} className="size-[17px]" />
        </span>
      )}
      <span className="min-w-0">
        <span className={cx("flex items-center gap-2 text-ink group-hover:underline group-hover:underline-offset-4", primary ? "font-display text-[19px] font-semibold tracking-[-0.02em]" : "text-[16px] font-medium")}>
          {label}
          {link.soon && <span className="rounded-full bg-accent-soft px-1.5 py-px text-[11px] font-medium text-iris-ink dark:text-iris">{t("soon")}</span>}
        </span>
        {hasLine && <span className="mt-0.5 block text-[14px] text-muted">{t(`${link.key}.line`)}</span>}
      </span>
    </Link>
  );
}

function Flyout({ panel, onNavigate }: { panel: NavPanel; onNavigate: () => void }) {
  const t = useTranslations("common.nav");
  return (
    <div className={cx("container-wide grid gap-10 pb-12 pt-7", panel.groups.length === 2 ? "grid-cols-[minmax(0,1fr)_minmax(0,1fr)_300px]" : "grid-cols-[repeat(3,minmax(0,1fr))_300px]")}>
      {panel.groups.map((g) => (
        <div key={g.key}>
          <p className="mb-4 text-[13px] font-medium text-muted">{t(`${g.key}`)}</p>
          <ul className={cx("grid", g.primary ? "gap-4" : "gap-2")}>
            {g.links.map((l) => <li key={l.href}><PanelLink link={l} primary={g.primary} onNavigate={onNavigate} /></li>)}
          </ul>
        </div>
      ))}
      {panel.feature ? (
        <Link href={panel.feature.href} onClick={onNavigate} className="card-lift relative flex min-h-[220px] flex-col justify-end rounded-[24px] bg-mist p-5">
          <Mascot pose={panel.feature.pose} size={120} className="absolute end-4 top-3" />
          <span className="max-w-[200px] font-display text-[18px] font-semibold leading-[1.2] tracking-[-0.02em] text-ink">{t(`${panel.feature.key}.title`)}</span>
          <span className="link-more mt-2 text-[15px]">{t(`${panel.feature.key}.cta`)}<Chevron /></span>
        </Link>
      ) : (
        <div>
          <p className="mb-4 text-[13px] font-medium text-muted">{t(`${panel.overview.key}.title`)}</p>
          <p className="text-[14px] leading-[1.45] text-muted">{t(`${panel.overview.key}.line`)}</p>
          <Link href={panel.overview.href} onClick={onNavigate} className="link-more mt-4 text-[15px]">{t(`${panel.overview.key}.label`)}<Chevron /></Link>
        </div>
      )}
    </div>
  );
}

export function SiteHeader() {
  const t = useTranslations("common");
  const path = usePathname();
  const overDark = useOverDark(path);
  const [scrolled, setScrolled] = useState(false);
  const [menu, setMenu] = useState(false);
  const [flyout, setFlyout] = useState<string | null>(null);
  const [mobileOpen, setMobileOpen] = useState<string | null>(null);
  const closeTimer = useRef<number | undefined>(undefined);
  const close = useCallback(() => { setFlyout(null); setMenu(false); }, []);

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 4);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);
  // Close menus on navigation.
  useEffect(() => {
    const id = requestAnimationFrame(close);
    return () => cancelAnimationFrame(id);
  }, [path, close]);
  useEffect(() => {
    if (!menu && !flyout) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") close(); };
    window.addEventListener("keydown", onKey);
    let prev = "";
    if (menu) { prev = document.documentElement.style.overflow; document.documentElement.style.overflow = "hidden"; }
    const mq = matchMedia("(min-width: 1024px)");
    const onMq = () => { if (mq.matches) setMenu(false); };
    mq.addEventListener("change", onMq);
    return () => { window.removeEventListener("keydown", onKey); mq.removeEventListener("change", onMq); if (menu) document.documentElement.style.overflow = prev; };
  }, [menu, flyout, close]);

  const openFlyout = (id: string) => { window.clearTimeout(closeTimer.current); setFlyout(id); };
  const leave = () => { closeTimer.current = window.setTimeout(() => setFlyout(null), 140); };
  const active = NAV.find((n) => n.id === flyout);
  const tone = overDark && !menu && !flyout ? "dark" : undefined;
  const isCurrent = (href: string) => href !== "/" && (path === href || path.startsWith(href + "/"));

  return (
    <header className="sticky top-0 z-40" onMouseLeave={leave}>
      {flyout && <div aria-hidden className="fixed inset-0 top-14 z-0 bg-black/10 backdrop-blur-[6px]" onMouseEnter={leave} />}
      <div
        data-theme={tone}
        className={cx(
          "site-bar relative z-10 border-b",
          menu ? "border-transparent bg-paper" : flyout ? "border-transparent bg-[var(--mm-bg)]"
            : overDark ? "border-white/[.08] bg-[rgb(11_11_16/0.72)] backdrop-blur-xl"
            : scrolled ? "border-line/70 bg-[var(--header-bg)] backdrop-blur-xl backdrop-saturate-150" : "border-line/70 bg-[var(--header-bg)] backdrop-blur-xl",
        )}
      >
        <div className="container-wide grid h-14 grid-cols-[1fr_auto_1fr] items-center gap-2 lg:gap-6">
          <Link href="/" className="col-start-1 -ms-0.5 inline-flex min-h-11 items-center justify-self-start rounded-md" aria-label={t("header.home")}>
            <Logo size={20} />
          </Link>
          <nav aria-label={t("header.mainNav")} className="col-start-2 hidden lg:block">
            <ul className="flex items-center gap-1">
              {NAV.map((item) => (
                <li key={item.id}>
                  {isPanel(item) ? (
                    <button
                      type="button"
                      aria-expanded={flyout === item.id}
                      onMouseEnter={() => openFlyout(item.id)}
                      onClick={() => setFlyout((f) => (f === item.id ? null : item.id))}
                      className={cx("rounded-full px-3 py-2 text-[14px] transition-colors hover:text-ink", flyout === item.id || isCurrent(item.overview.href) ? "text-ink" : "text-ink/75")}
                    >
                      {t(`nav.${item.key}.label`)}
                    </button>
                  ) : (
                    <Link href={item.href} onMouseEnter={leave} aria-current={isCurrent(item.href) ? "page" : undefined}
                      className={cx("rounded-full px-3 py-2 text-[14px] transition-colors hover:text-ink", isCurrent(item.href) ? "text-ink" : "text-ink/75")}>
                      {t(`nav.${item.key}.label`)}
                    </Link>
                  )}
                </li>
              ))}
            </ul>
          </nav>
          <div className="col-start-3 flex items-center justify-self-end gap-1 sm:gap-2">
            <a href={REPO_URL} aria-label="GitHub" className="hidden size-11 items-center justify-center rounded-full text-ink/70 hover:text-ink sm:inline-flex lg:hidden xl:inline-flex">
              <Icon name="github" className="size-[19px]" />
            </a>
            <LanguageSwitcher />
            <ThemeToggle />
            <a href={SIGN_IN_URL} className="btn-pill btn-pill-ghost btn-pill-sm hidden text-ink/80 sm:inline-flex">{t("header.signIn")}</a>
            <a href={SIGN_UP_URL} className="btn-pill btn-pill-primary btn-pill-sm ms-1 hidden sm:inline-flex">{t("header.getVixi")}</a>
            <button
              type="button"
              className="-me-2 ms-1 inline-flex size-11 items-center justify-center rounded-full text-ink transition hover:bg-mist lg:hidden"
              aria-expanded={menu}
              aria-controls="mobile-nav"
              aria-label={menu ? t("header.closeMenu") : t("header.openMenu")}
              onClick={() => setMenu((o) => !o)}
            >
              <svg viewBox="0 0 24 24" className="size-[22px]" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden>
                <path className="origin-center transition-transform duration-300 [transform-box:fill-box]" style={{ transform: menu ? "translateY(3.5px) rotate(45deg)" : "none" }} d="M5 8.5h14" />
                <path className="origin-center transition-transform duration-300 [transform-box:fill-box]" style={{ transform: menu ? "translateY(-3.5px) rotate(-45deg)" : "none" }} d="M5 15.5h14" />
              </svg>
            </button>
          </div>
        </div>
      </div>

      {active && isPanel(active) && (
        <div className="absolute inset-x-0 top-14 z-10 hidden bg-[var(--mm-bg)] shadow-[0_24px_48px_-24px_rgb(11_11_16/0.25)] backdrop-blur-xl lg:block" onMouseEnter={() => openFlyout(active.id)}>
          <Flyout panel={active} onNavigate={close} />
        </div>
      )}

      {menu && (
        <nav id="mobile-nav" aria-label={t("header.mobileNav")} className="fixed inset-x-0 bottom-0 top-14 z-30 overflow-y-auto bg-paper lg:hidden">
          <ul className="container-wide pt-2">
            {NAV.map((item) => (
              <li key={item.id} className="border-b border-line">
                {isPanel(item) ? (
                  <>
                    <button type="button" aria-expanded={mobileOpen === item.id} onClick={() => setMobileOpen((o) => (o === item.id ? null : item.id))}
                      className="flex min-h-14 w-full items-center justify-between font-display text-[24px] font-semibold tracking-[-0.025em] text-ink">
                      {t(`nav.${item.key}.label`)}
                      <svg viewBox="0 0 16 16" className={cx("size-4 text-muted transition-transform", mobileOpen === item.id && "rotate-180")} fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden><path d="m4 6 4 4 4-4" /></svg>
                    </button>
                    {mobileOpen === item.id && (
                      <ul className="grid gap-1 pb-4">
                        <li><Link href={item.overview.href} onClick={close} className="flex min-h-11 items-center text-[17px] font-medium text-ink">{t(`nav.${item.overview.key}.label`)}</Link></li>
                        {item.groups.flatMap((g) => g.links).map((l) => (
                          <li key={l.href}>
                            <Link href={l.href} onClick={close} className="flex min-h-11 items-center gap-2 text-[17px] text-muted hover:text-ink">
                              {l.useCase ? t(`nav.${l.key}`) : t(`nav.${l.key}.label`)}
                              {l.soon && <span className="rounded-full bg-accent-soft px-1.5 py-px text-[11px] font-medium text-iris-ink dark:text-iris">{t("nav.soon")}</span>}
                            </Link>
                          </li>
                        ))}
                      </ul>
                    )}
                  </>
                ) : (
                  <Link href={item.href} onClick={close} className="flex min-h-14 items-center font-display text-[24px] font-semibold tracking-[-0.025em] text-ink">
                    {t(`nav.${item.key}.label`)}
                  </Link>
                )}
              </li>
            ))}
          </ul>
          <div className="container-wide mt-8 grid grid-cols-2 gap-3 pb-10">
            <a href={SIGN_IN_URL} className="btn-pill btn-pill-secondary">{t("header.signIn")}</a>
            <a href={SIGN_UP_URL} className="btn-pill btn-pill-primary">{t("header.getVixi")}</a>
          </div>
        </nav>
      )}
    </header>
  );
}

/** "Skip to content": first stop on every page, visible only when focused. */
export function SkipLink({ label }: { label: string }) {
  return (
    <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:start-4 focus:top-4 focus:z-50 focus:rounded-full focus:bg-fill focus:px-4 focus:py-2.5 focus:text-[14px] focus:font-medium focus:text-fill-fg">
      {label}
    </a>
  );
}
