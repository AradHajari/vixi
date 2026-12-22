export type Theme = "light" | "dark";

/** Blume's key, so the docs at /docs and the rest of the site always show the same theme. */
export const THEME_KEY = "blume-theme";

/**
 * Inlined in <head> so the saved theme applies before first paint. `js` hides what scroll reveals will
 * show, so it goes away again if `scripts/page-motion.ts` never ran.
 */
export const THEME_SCRIPT = `(()=>{const h=document.documentElement;h.classList.add("js");let s=null;try{s=localStorage.getItem("${THEME_KEY}")}catch{}h.dataset.theme=s==="dark"||(s!=="light"&&matchMedia("(prefers-color-scheme: dark)").matches)?"dark":"light";addEventListener("DOMContentLoaded",()=>{if(!h.dataset.motion)h.classList.remove("js")})})()`;

export const currentTheme = (): Theme =>
  document.documentElement.dataset.theme === "dark" ? "dark" : "light";

export function subscribeToTheme(onChange: () => void): () => void {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["data-theme"],
  });
  return () => observer.disconnect();
}

/** Saves the choice and cross-fades the page to it in one composited step. */
export function applyTheme(theme: Theme): void {
  try {
    localStorage.setItem(THEME_KEY, theme);
  } catch {}
  const apply = () => {
    document.documentElement.dataset.theme = theme;
  };
  const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (still || !document.startViewTransition) apply();
  else document.startViewTransition(apply);
}
