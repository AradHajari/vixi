import { useEffect, useRef, useState } from "react";

import { GITHUB_REPOSITORY_URL } from "../../lib/site";
import { useT, withIslandI18n } from "../../ui/i18n/provider";
import { cx } from "../../ui/cx";
import { Link } from "../../ui/link";
import { ThemeToggle } from "../../ui/theme-toggle";
import { LanguageSwitcher } from "./language-switcher";
import { SiteLogo } from "./site-logo";
import { MegaNav, MegaScrim, MegaSheet, useMegaMenu } from "./mega-menu";
import { MobileMenu } from "./mobile-menu";

/** The bar's vertical midline, where it decides which section it is sitting over. */
const BAR_MIDLINE = 28;

/** True while the bar sits over a section marked `data-header-tone="dark"`. */
function useOverDark() {
  const [over, setOver] = useState(false);
  useEffect(() => {
    const bands = [...document.querySelectorAll<HTMLElement>('[data-header-tone="dark"]')];
    if (bands.length === 0) return;
    let frame = 0;
    const check = () => {
      frame = 0;
      setOver(
        bands.some((band) => {
          const rect = band.getBoundingClientRect();
          return rect.top < BAR_MIDLINE && rect.bottom > BAR_MIDLINE;
        }),
      );
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(check);
    };
    check();
    window.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule, { passive: true });
    return () => {
      window.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
      cancelAnimationFrame(frame);
    };
  }, []);
  return over;
}

function Bar() {
  const t = useT("header");
  const [open, setOpen] = useState(false);
  const toggle = useRef<HTMLButtonElement>(null);
  const overDark = useOverDark();
  const menu = useMegaMenu();
  const flyout = menu.open !== null && !open;

  useEffect(() => {
    if (!open) return;
    const root = document.documentElement;
    const overflow = root.style.overflow;
    root.style.overflow = "hidden";
    const behind = [...document.querySelectorAll<HTMLElement>("[data-behind-menu]")];
    for (const element of behind) element.inert = true;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setOpen(false);
      toggle.current?.focus();
    };
    const desktop = matchMedia("(min-width: 1024px)");
    const onDesktop = () => {
      if (desktop.matches) setOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    desktop.addEventListener("change", onDesktop);
    return () => {
      for (const element of behind) element.inert = false;
      root.style.overflow = overflow;
      window.removeEventListener("keydown", onKeyDown);
      desktop.removeEventListener("change", onDesktop);
    };
  }, [open]);

  const tone = overDark && !open ? "dark" : undefined;
  return (
    <header className="site-header sticky top-0 z-40">
      <MegaScrim m={menu} />
      <div
        data-theme={tone}
        className={cx(
          "site-bar relative z-10 border-b backdrop-blur-xl backdrop-saturate-150 transition-[background-color,border-color] duration-200 ease-out",
          open
            ? "border-transparent bg-paper"
            : flyout
              ? "border-transparent bg-[var(--mm-bg)]"
              : overDark
                ? "border-white/[.08] bg-[rgba(11,11,16,0.72)]"
                : "border-line/70 bg-[var(--header-bg)]",
        )}
      >
        <div className="container-wide grid h-14 grid-cols-[1fr_auto_1fr] items-center gap-2 lg:gap-6">
          <SiteLogo className="col-start-1 -ms-0.5 justify-self-start" />
          <MegaNav m={menu} className="col-start-2 hidden lg:block" />
          <div
            className="col-start-3 flex items-center gap-1 justify-self-end sm:gap-2"
            data-mm-after
          >
            <a
              href={GITHUB_REPOSITORY_URL}
              target="_blank"
              rel="noopener noreferrer"
              aria-label="GitHub"
              className="hidden size-11 items-center justify-center rounded-full text-ink/70 hover:text-ink sm:inline-flex"
            >
              <svg viewBox="0 0 16 16" className="size-[18px]" fill="currentColor" aria-hidden>
                <path d="M8 0a8 8 0 0 0-2.53 15.59c.4.07.55-.17.55-.38v-1.49c-2.23.48-2.7-.95-2.7-.95-.36-.92-.89-1.17-.89-1.17-.73-.5.05-.49.05-.49.8.06 1.23.83 1.23.83.72 1.22 1.87.87 2.33.66.07-.52.28-.87.5-1.07-1.77-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.01.08-2.11 0 0 .67-.21 2.2.82a7.6 7.6 0 0 1 4 0c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.91.08 2.11.51.56.82 1.28.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48v2.2c0 .21.15.46.55.38A8 8 0 0 0 8 0Z" />
              </svg>
            </a>
            <LanguageSwitcher />
            <ThemeToggle className="text-ink/70 hover:text-ink" />
            <Link
              href="/download"
              className="btn-pill btn-pill-primary btn-pill-sm ms-1 hidden sm:inline-flex"
            >
              {t("download")}
            </Link>
            <button
              ref={toggle}
              type="button"
              className="-me-2 ms-1 inline-flex size-11 items-center justify-center rounded-full text-ink transition hover:bg-mist lg:hidden"
              aria-expanded={open}
              aria-controls="mobile-nav"
              aria-label={open ? t("closeMenu") : t("openMenu")}
              onClick={() => setOpen(!open)}
            >
              <svg
                viewBox="0 0 24 24"
                className="size-[22px]"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.6"
                strokeLinecap="round"
                aria-hidden
              >
                <path
                  className="origin-center transition-transform duration-300 ease-[var(--ease-tavix)] [transform-box:fill-box]"
                  style={{ transform: open ? "translateY(3.5px) rotate(45deg)" : "none" }}
                  d="M5 8.5h14"
                />
                <path
                  className="origin-center transition-transform duration-300 ease-[var(--ease-tavix)] [transform-box:fill-box]"
                  style={{ transform: open ? "translateY(-3.5px) rotate(-45deg)" : "none" }}
                  d="M5 15.5h14"
                />
              </svg>
            </button>
          </div>
        </div>
      </div>
      <MegaSheet m={menu} tone={tone} />
      <MobileMenu open={open} onClose={() => setOpen(false)} />
    </header>
  );
}

export const SiteHeader = withIslandI18n(Bar);
