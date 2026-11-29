// Before first paint: the saved theme (same rule as packages/ui/src/lib/theme-script.ts). That file ships as a string for the
// website's hashed inline script; here it is a plain function because the app's CSP forbids eval / new Function.
// Nothing (or anything unknown) saved means "system": the OS appearance, so a first launch in dark mode opens a dark sign-in
// (it was always light until a choice was saved). VixiShell's useThemeSync follows live OS switches after this.
const root = document.documentElement;
root.classList.add("js");
let dark = false;
try {
  const t = localStorage.getItem("hermes:theme");
  dark = t === "dark" || (t !== "light" && matchMedia("(prefers-color-scheme: dark)").matches);
} catch { /* storage blocked: light */ }
root.dataset.theme = dark ? "dark" : "light";
// The form controls and scrollbars too (index.html says "light dark", which is the OS's, not a saved choice).
document.querySelector<HTMLMetaElement>('meta[name="color-scheme"]')?.setAttribute("content", dark ? "dark" : "light");
export {}; // a module (index.html loads it as one), so the test can import it
