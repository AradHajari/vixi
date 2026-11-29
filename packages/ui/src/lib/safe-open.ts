// window.open allow-list for the web app (security review M9): a URL that came from the server, a model or a page may only
// open as http, https or mailto. Never javascript:, data:, blob:, file:, smb:, vnc:, x-apple.*, custom app schemes.

/** `window.open` allow-list used by the web app: http, https and mailto only. */
export function safeOpenUrl(raw: string | undefined | null, base?: string): string | null {
  try {
    const u = new URL((raw ?? "").trim(), base);
    return u.protocol === "http:" || u.protocol === "https:" || u.protocol === "mailto:" ? u.href : null;
  } catch { return null; }
}

/** `window.open` with the allow-list, `noopener` always. Returns false (and opens nothing) for a refused URL. */
export function openSafe(raw: string | undefined | null, target = "_blank", features = "noopener,noreferrer"): Window | null | false {
  const href = safeOpenUrl(raw, typeof location === "undefined" ? undefined : location.href);
  if (!href) return false;
  return window.open(href, target, features);
}
