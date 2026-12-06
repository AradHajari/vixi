"use client";
/**
 * The language switcher: a globe button (header) or a labelled pill (footer) that opens a two-column list of the
 * languages in their own names, styled like the mega-menu sheet. Each entry is a real link to the same page in that
 * language (crawlable, hreflang), and choosing one also saves the choice in the `tavix-locale` cookie, which the
 * proxy honours over Accept-Language on later visits.
 *
 * Keyboard: Enter / Space / ↓ on the button opens the list and focuses the current language; ↑ ↓ move, ← → jump a
 * column (mirrored in RTL), Home / End, Esc closes and returns focus, Tab out closes.
 */
import { useEffect, useId, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent } from "react";
import { LOCALES, LOCALE_COOKIE, LOCALE_COOKIE_MAX_AGE, LOCALE_INFO, localizePath, type Locale } from "@vixi/ui/lib/i18n/config";
import { cx } from "@vixi/ui/lib/cx";
import { useLocale, usePathname, useT } from "@vixi/ui/components/i18n/provider";

const ROWS = Math.ceil(LOCALES.length / 2);

export function saveLocale(l: Locale) {
  try {
    document.cookie = `${LOCALE_COOKIE}=${l}; path=/; max-age=${LOCALE_COOKIE_MAX_AGE}; samesite=lax`;
  } catch { /* cookies blocked: the URL still carries the language */ }
}

function Globe({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <circle cx="12" cy="12" r="8.6" />
      <path d="M3.6 12h16.8M12 3.4c2.3 2.4 3.5 5.3 3.5 8.6s-1.2 6.2-3.5 8.6c-2.3-2.4-3.5-5.3-3.5-8.6S9.7 5.8 12 3.4z" />
    </svg>
  );
}

export function LanguageSwitcher({ variant = "header", className }: { variant?: "header" | "footer"; className?: string }) {
  const t = useT("common.language");
  const locale = useLocale();
  const path = usePathname();
  const [open, setOpen] = useState(false);
  const btn = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const id = useId();
  const current = LOCALE_INFO[locale].native;

  useEffect(() => {
    if (!open) return;
    const raf = requestAnimationFrame(() => panel.current?.querySelector<HTMLElement>('[aria-current="true"]')?.focus());
    const inside = (n: EventTarget | null) => !!n && (panel.current?.contains(n as Node) || btn.current?.contains(n as Node));
    const onDown = (e: PointerEvent) => { if (!inside(e.target)) setOpen(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { e.preventDefault(); setOpen(false); btn.current?.focus(); } };
    const onFocus = (e: FocusEvent) => { if (!inside(e.target)) setOpen(false); };
    document.addEventListener("pointerdown", onDown);
    window.addEventListener("keydown", onKey);
    document.addEventListener("focusin", onFocus);
    return () => {
      cancelAnimationFrame(raf);
      document.removeEventListener("pointerdown", onDown);
      window.removeEventListener("keydown", onKey);
      document.removeEventListener("focusin", onFocus);
    };
  }, [open]);

  const onListKey = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const items = [...(panel.current?.querySelectorAll<HTMLElement>("a[hreflang]") ?? [])];
    const i = items.indexOf(document.activeElement as HTMLElement);
    if (i < 0) return;
    const rtl = getComputedStyle(e.currentTarget).direction === "rtl";
    const col = (dir: 1 | -1) => Math.max(0, Math.min(items.length - 1, i + dir * ROWS));
    const next: Record<string, number> = {
      ArrowDown: Math.min(items.length - 1, i + 1),
      ArrowUp: Math.max(0, i - 1),
      ArrowRight: col(rtl ? -1 : 1),
      ArrowLeft: col(rtl ? 1 : -1),
      Home: 0,
      End: items.length - 1,
    };
    if (e.key in next) { e.preventDefault(); items[next[e.key]]?.focus(); }
  };

  const choose = (e: ReactMouseEvent<HTMLAnchorElement>, l: Locale) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
    e.preventDefault();
    saveLocale(l);
    setOpen(false);
    window.location.assign(`${localizePath(path, l)}${window.location.search}${window.location.hash}`);
  };

  const footer = variant === "footer";
  return (
    <div className={cx("relative", className)} data-language-switcher={variant}>
      <button
        ref={btn}
        type="button"
        aria-expanded={open}
        aria-controls={`${id}-list`}
        aria-label={footer ? undefined : t("button", { language: current })}
        title={footer ? undefined : t("label")}
        onClick={() => setOpen((o) => !o)}
        onKeyDown={(e) => { if (e.key === "ArrowDown" && !open) { e.preventDefault(); setOpen(true); } }}
        className={footer
          ? "hit inline-flex h-11 items-center gap-1.5 rounded-full border border-line px-3 text-[12.5px] text-muted transition-colors hover:text-ink"
          : "btn btn-ghost size-11 rounded-full p-0 text-ink/70 hover:text-ink"}
      >
        <Globe className={footer ? "size-[15px]" : "size-[18px]"} />
        {footer && (
          <>
            <span className="sr-only">{t("label")}: </span>
            <span>{current}</span>
            <svg viewBox="0 0 12 12" className={cx("size-2.5 transition-transform", open && "rotate-180")} fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden><path d="M2.5 4.5 6 8l3.5-3.5" /></svg>
          </>
        )}
      </button>
      <div
        ref={panel}
        id={`${id}-list`}
        hidden={!open}
        onKeyDown={onListKey}
        className={cx(
          "lang-panel z-50 rounded-[22px] border border-line/70 bg-[var(--mm-bg)] p-2 shadow-[0_18px_48px_-18px_rgb(11_11_16/0.28)] backdrop-blur-xl backdrop-saturate-150",
          footer
            ? "absolute bottom-full start-0 mb-2 w-[min(400px,calc(100vw-32px))]"
            : "fixed inset-x-4 top-[60px] sm:absolute sm:inset-x-auto sm:end-0 sm:top-full sm:mt-2 sm:w-[400px]",
        )}
      >
        <p className="px-3 pb-1.5 pt-2 text-[12px] font-semibold text-muted">{t("label")}</p>
        <ul className="grid grid-flow-col grid-cols-2 gap-x-1" style={{ gridTemplateRows: `repeat(${ROWS}, auto)` }}>
          {LOCALES.map((l) => {
            const active = l === locale;
            return (
              <li key={l}>
                <a
                  href={localizePath(path, l)}
                  hrefLang={l}
                  lang={l}
                  dir={LOCALE_INFO[l].dir}
                  aria-current={active ? "true" : undefined}
                  onClick={(e) => choose(e, l)}
                  className={cx(
                    "mm-link flex min-h-10 items-center justify-between gap-2 rounded-xl px-3 text-start text-[14px] tracking-[-0.005em] outline-none focus-visible:ring-2 focus-visible:ring-[var(--iris)]",
                    active ? "font-semibold text-ink" : "text-ink/80",
                  )}
                >
                  <span>{LOCALE_INFO[l].native}</span>
                  {active && (
                    <svg viewBox="0 0 16 16" className="size-3.5 shrink-0 text-[var(--iris)]" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="m3.5 8.5 3 3 6-7" /></svg>
                  )}
                </a>
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}
