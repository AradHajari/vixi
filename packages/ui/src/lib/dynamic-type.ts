// iOS Dynamic Type for the WebView (an iPhone/iPad app is a WKWebView: its CSS pixels ignore Settings > Text Size).
// `font: -apple-system-body` is the one font WebKit sizes by the person's text size, so measure it, divide by the default
// body size (17 pt) and publish the ratio as --type-scale; every --fs-* token multiplies by it (styles/globals.css).
// Up to AX3 (about 1.94x): chat text and chrome grow together, bigger than that is capped.
const BODY_PT = 17;
export const TYPE_SCALE_MAX = 1.94;

/** The ratio for a measured body size (pt). Never below 1: smaller sizes keep the designed look. */
export function typeScaleFor(bodyPx: number): number {
  if (!Number.isFinite(bodyPx) || bodyPx <= 0) return 1;
  const s = bodyPx / BODY_PT;
  return Math.round(Math.min(TYPE_SCALE_MAX, Math.max(1, s)) * 100) / 100;
}

/** iPhone, iPad and iPadOS desktop-class Safari (reports "Macintosh" with a touch screen). */
function onIos(): boolean {
  const ua = navigator.userAgent;
  return /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
}

function measure(): number {
  const probe = document.createElement("span");
  probe.style.cssText = "position:absolute;visibility:hidden;pointer-events:none;font:-apple-system-body;-webkit-text-size-adjust:none";
  probe.textContent = "A";
  document.body.appendChild(probe);
  const px = parseFloat(getComputedStyle(probe).fontSize);
  probe.remove();
  return px;
}

/** Sets --type-scale on <html> now and whenever the app comes back to the foreground (the size changes in Settings). Returns the release. */
export function startDynamicType(): () => void {
  if (typeof document === "undefined" || !document.body || !onIos()) return () => undefined;
  const apply = () => {
    const scale = typeScaleFor(measure());
    const root = document.documentElement;
    if (scale === 1) { root.style.removeProperty("--type-scale"); root.removeAttribute("data-type-scaled"); }
    else { root.style.setProperty("--type-scale", String(scale)); root.setAttribute("data-type-scaled", ""); }
  };
  apply();
  document.addEventListener("visibilitychange", apply);
  addEventListener("focus", apply);
  addEventListener("resize", apply);
  return () => { document.removeEventListener("visibilitychange", apply); removeEventListener("focus", apply); removeEventListener("resize", apply); };
}
