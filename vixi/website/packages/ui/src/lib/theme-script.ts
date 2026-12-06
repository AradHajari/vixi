// Light-first: apply the saved theme before first paint (no flash). A missing or unknown value means "system" (follows the OS).
// Also sets meta color-scheme + theme-color and flags JS for reveals.
// Shared with proxy.ts, whose CSP allows exactly this inline script by hash (lib/root-document.tsx renders it).
export const themeScript = `var h=document.documentElement;h.classList.add("js");var d=false;try{var t=localStorage.getItem("hermes:theme");d=t==="dark"||(t!=="light"&&matchMedia("(prefers-color-scheme: dark)").matches)}catch(e){}var r=d?"dark":"light";h.dataset.theme=r;var m=function(n,c){var e=document.querySelector('meta[name="'+n+'"]');if(!e){e=document.createElement("meta");e.name=n;document.head.appendChild(e)}e.content=c};m("color-scheme",r);m("theme-color",d?"#000000":"#ffffff")`;

/** Direct TypeScript equivalent of `themeScript` for CSP-strict hosts (no `eval` / `new Function`). */
export function applyBootTheme(): "light" | "dark" {
  const h = document.documentElement;
  h.classList.add("js");
  let dark = false;
  try {
    const t = localStorage.getItem("hermes:theme");
    dark = t === "dark" || (t !== "light" && matchMedia("(prefers-color-scheme: dark)").matches);
  } catch { /* storage blocked: light */ }
  const r: "light" | "dark" = dark ? "dark" : "light";
  h.dataset.theme = r;
  const setMeta = (name: string, content: string) => {
    let el = document.querySelector<HTMLMetaElement>(`meta[name="${name}"]`);
    if (!el) {
      el = document.createElement("meta");
      el.name = name;
      document.head.appendChild(el);
    }
    el.content = content;
  };
  setMeta("color-scheme", r);
  setMeta("theme-color", dark ? "#000000" : "#ffffff");
  return r;
}
