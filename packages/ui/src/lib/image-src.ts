// Which markdown images the chat may load by itself (security review H3). An image URL in an answer can come from a web page,
// an email or a document the agent read, so a request to an arbitrary host is a zero-click way to leak data in the URL.
// Allowed without a click: our own files (resolved separately), data: raster images, and our own hosts. Everything else
// shows a placeholder; the user can open the link themselves.

/** Hosts we own and serve images from (kept in step with `OWN_IMG_SOURCES` in csp.ts). */
export const OWN_IMAGE_HOST_SUFFIXES = [".tavix.dev"] as const;
export const OWN_IMAGE_HOSTS = ["tavix.dev"] as const;

const DATA_IMAGE = /^data:image\/(png|jpe?g|gif|webp|avif);base64,[a-z0-9+/=\s]+$/i;

export type ImageKind = "own" | "data" | "external" | "blocked";

/** `pageHost` is `location.host` (same-origin images are ours). */
export function classifyImageSrc(src: string | undefined | null, pageHost?: string): ImageKind {
  if (!src) return "blocked";
  const s = src.trim();
  if (DATA_IMAGE.test(s)) return "data";
  if (/^data:/i.test(s)) return "blocked";            // svg+xml, html, anything not a plain raster
  let u: URL;
  try { u = new URL(s); } catch { return s.startsWith("/") && !s.startsWith("//") ? "own" : "blocked"; }
  if (u.protocol !== "https:") return "blocked";
  const h = u.hostname.toLowerCase();
  if (pageHost && u.host.toLowerCase() === pageHost.toLowerCase()) return "own";
  if ((OWN_IMAGE_HOSTS as readonly string[]).includes(h) || OWN_IMAGE_HOST_SUFFIXES.some((x) => h.endsWith(x))) return "own";
  return "external";
}

/**
 * Screenshots in the workspace and tool cards. Real ones are `data:` rasters (inline in the tool result) or `blob:` URLs
 * (a saved screenshot fetched with the bearer from the API, see `useResolvedShots`): both are same-origin for the CSP.
 * An `https:` URL on someone else's host is never rendered (the CSP would block it, and a URL from a tool result must not
 * make the browser call out); the caller shows the page outline or a link instead. Returns null for those.
 */
export function shotSrc(src: string | undefined | null, pageHost: string | undefined = (globalThis as { location?: { host?: string } }).location?.host): string | null {
  if (!src) return null;
  if (src.startsWith("blob:")) return src;
  if (/^data:image\/svg\+xml[;,]/i.test(src)) return src;   // inert in <img> (no scripts, no loads); the demo fixtures use it
  const k = classifyImageSrc(src, pageHost);
  return k === "data" || k === "own" ? src : null;
}

/** A link the user may open for an external image: https only. */
export function safeExternalHref(src: string | undefined | null): string | null {
  try { const u = new URL((src ?? "").trim()); return u.protocol === "https:" ? u.href : null; } catch { return null; }
}
