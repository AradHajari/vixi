// The one source of truth for download links (the downloads page, Connections' install guide and Chrome steps, /config.json).

/** Published installers (downloads nginx, /files on every website host; docs/runbooks/publish-installers.md). */
export const FILES = {
  android: "/files/vixi-ai.apk",
  mac: "/files/vixi-ai-mac.zip",
  windows: "/files/vixi-ai-windows-setup.exe",
  linux: "/files/vixi-ai-linux.AppImage",
  linuxDeb: "/files/vixi-ai-linux.deb",
} as const;

/** The published Chrome Web Store item (live since 2026-11-21, version 0.8.2; apps/browser-extension/store/listing.md). */
export const CHROME_STORE_URL = "https://chromewebstore.google.com/detail/pglmjjagngiikclccijlmpebfnapdblj";

/** Built per site by apps/website/app/dl/vixi-ai-chrome.zip (the by-hand install, and the only one for the staging server choice). */
export const CHROME_ZIP = "/dl/vixi-ai-chrome.zip";

/** Absolute when an origin is given (desktop/Capacitor shells, where a relative link resolves to the app bundle). */
export const downloadUrl = (path: string, origin?: string | null) => (origin ? origin.replace(/\/+$/, "") + path : path);
