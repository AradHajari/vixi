"use client";
import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { cx } from "@/lib/cx";

/**
 * Light is the default; dark follows the OS unless the visitor picked one (localStorage "vixi-theme").
 * THEME_SCRIPT runs before paint (in <head>) so the page never flashes the wrong theme, and also marks html.js
 * so reveal-on-scroll may hide content (without JS everything shows).
 */
export const THEME_SCRIPT = `(function(){try{var d=document.documentElement;d.classList.add('js');var s=localStorage.getItem('vixi-theme');var t=s==='dark'||s==='light'?s:(matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light');d.dataset.theme=t;}catch(e){}})();`;

type Theme = "light" | "dark";
const current = (): Theme => (document.documentElement.dataset.theme === "dark" ? "dark" : "light");

export function ThemeToggle({ className }: { className?: string }) {
  const t = useTranslations("common.header");
  const [theme, setTheme] = useState<Theme | null>(null);
  useEffect(() => {
    const id = requestAnimationFrame(() => setTheme(current()));
    // Follow a live OS switch unless the visitor chose a theme.
    const mq = matchMedia("(prefers-color-scheme: dark)");
    const onChange = () => {
      if (localStorage.getItem("vixi-theme")) return;
      const next: Theme = mq.matches ? "dark" : "light";
      document.documentElement.dataset.theme = next;
      setTheme(next);
    };
    mq.addEventListener("change", onChange);
    return () => { cancelAnimationFrame(id); mq.removeEventListener("change", onChange); };
  }, []);
  const toggle = () => {
    const next: Theme = current() === "dark" ? "light" : "dark";
    document.documentElement.dataset.theme = next;
    try { localStorage.setItem("vixi-theme", next); } catch {}
    setTheme(next);
  };
  const dark = theme === "dark";
  return (
    <button
      type="button"
      onClick={toggle}
      aria-label={dark ? t("lightMode") : t("darkMode")}
      className={cx("inline-flex size-11 items-center justify-center rounded-full text-ink/70 transition-colors hover:text-ink", className)}
    >
      {dark ? (
        <svg viewBox="0 0 24 24" className="size-[18px]" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden>
          <circle cx="12" cy="12" r="4" /><path d="M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M5.3 18.7l1.4-1.4M17.3 6.7l1.4-1.4" />
        </svg>
      ) : (
        <svg viewBox="0 0 24 24" className="size-[18px]" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          <path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z" />
        </svg>
      )}
    </button>
  );
}
