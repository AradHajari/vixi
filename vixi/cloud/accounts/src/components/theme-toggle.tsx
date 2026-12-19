"use client";

import { useState, useSyncExternalStore } from "react";

type Theme = "light" | "dark" | "system";
const ORDER: Theme[] = ["system", "light", "dark"];
const LABEL: Record<Theme, string> = { system: "Theme: automatic", light: "Theme: light", dark: "Theme: dark" };

function apply(theme: Theme) {
  const root = document.documentElement;
  if (theme === "system") root.removeAttribute("data-theme");
  else root.setAttribute("data-theme", theme);
}

function readSaved(): Theme {
  const v = localStorage.getItem("vixi-theme");
  return v === "light" || v === "dark" ? v : "system";
}

function subscribe(onChange: () => void): () => void {
  window.addEventListener("storage", onChange);
  return () => window.removeEventListener("storage", onChange);
}

/** Cycles automatic → light → dark. The choice is kept in localStorage and applied before paint. */
export function ThemeToggle() {
  // The saved choice, read on the client only (the server renders "system").
  const saved = useSyncExternalStore(subscribe, readSaved, () => "system" as Theme);
  const [chosen, setChosen] = useState<Theme | null>(null);
  const theme = chosen ?? saved;
  const next = () => {
    const t = ORDER[(ORDER.indexOf(theme) + 1) % ORDER.length] ?? "system";
    setChosen(t);
    if (t === "system") localStorage.removeItem("vixi-theme");
    else localStorage.setItem("vixi-theme", t);
    apply(t);
  };
  return (
    <button type="button" onClick={next} className="btn btn-ghost" aria-label={LABEL[theme]} title={LABEL[theme]}>
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
        {theme === "dark" ? (
          <path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8Z" />
        ) : theme === "light" ? (
          <>
            <circle cx="12" cy="12" r="4" />
            <path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
          </>
        ) : (
          <>
            <circle cx="12" cy="12" r="9" />
            <path d="M12 3v18" />
            <path d="M12 3a9 9 0 0 1 0 18Z" fill="currentColor" />
          </>
        )}
      </svg>
    </button>
  );
}

/** Inline script for <head>: applies the saved theme before first paint (no flash). */
export const THEME_BOOT_SCRIPT = `try{var t=localStorage.getItem("vixi-theme");if(t==="light"||t==="dark")document.documentElement.setAttribute("data-theme",t)}catch(e){}`;
