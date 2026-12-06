"use client";
import { useEffect, useRef, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { LOCALES, LOCALE_INFO, type Locale } from "@/i18n/config";
import { cx } from "@/lib/cx";

/** The language menu. Lists every locale in i18n/config.ts (English today); the current one is checked. */
export function LanguageSwitcher({ variant = "header", className }: { variant?: "header" | "footer"; className?: string }) {
  const t = useTranslations("common.header");
  const locale = useLocale() as Locale;
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => { if (!root.current?.contains(e.target as Node)) setOpen(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("mousedown", onDown); document.removeEventListener("keydown", onKey); };
  }, [open]);
  const globe = (
    <svg viewBox="0 0 24 24" className="size-[17px]" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden>
      <circle cx="12" cy="12" r="8.5" /><path d="M3.5 12h17M12 3.5c2.4 2.3 3.6 5.1 3.6 8.5s-1.2 6.2-3.6 8.5c-2.4-2.3-3.6-5.1-3.6-8.5S9.6 5.8 12 3.5z" />
    </svg>
  );
  return (
    <div ref={root} className={cx("relative", className)}>
      <button
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={t("language", { name: LOCALE_INFO[locale].name })}
        onClick={() => setOpen((o) => !o)}
        className={variant === "header"
          ? "inline-flex size-11 items-center justify-center rounded-full text-ink/70 transition-colors hover:text-ink"
          : "inline-flex min-h-11 items-center gap-2 rounded-full px-3.5 text-[12.5px] text-muted ring-1 ring-line transition-colors hover:text-ink"}
      >
        {globe}
        {variant === "footer" && (
          <>
            {LOCALE_INFO[locale].name}
            <svg viewBox="0 0 12 12" className="size-2.5" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden><path d="m3 4.5 3 3 3-3" /></svg>
          </>
        )}
      </button>
      {open && (
        <div role="menu" className={cx(
          "absolute z-50 min-w-[200px] rounded-2xl bg-float p-1.5 shadow-[var(--e-3)]",
          variant === "header" ? "end-0 top-[calc(100%+8px)]" : "bottom-[calc(100%+8px)] start-0 sm:start-auto sm:end-0",
        )}>
          {LOCALES.map((l) => (
            <button key={l} type="button" role="menuitemradio" aria-checked={l === locale} onClick={() => setOpen(false)}
              className="flex w-full items-center justify-between gap-6 rounded-xl px-3 py-2.5 text-start text-[14px] text-ink hover:bg-[var(--hover)]">
              {LOCALE_INFO[l].name}
              {l === locale && <svg viewBox="0 0 16 16" className="size-3.5 text-iris" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden><path d="m3.5 8.4 2.9 2.9 6.1-6.6" /></svg>}
            </button>
          ))}
          <p className="px-3 pb-2 pt-1 text-[12px] text-muted">{t("moreLanguages")}</p>
        </div>
      )}
    </div>
  );
}
