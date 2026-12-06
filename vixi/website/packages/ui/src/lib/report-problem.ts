// "Report a problem" (pure): builds the report the web/desktop/Capacitor apps send to POST /v1/feedback (the same
// contract as the phone app's apps/mobile/src/lib/trust/report.ts). Contains: the user's note, app version, browser and
// OS, language, whether the device was online, the page path with ids removed, and optionally a screenshot the user
// picked. Never tokens, chats, files or the email address. The mailto helpers are only the "Email instead" fallback
// after a failed send.
export const SUPPORT_EMAIL = "support@tavix.dev";
export const NOTE_MAX = 2000;
/** Screenshot payload cap (base64 characters), the server's limit. */
export const SCREENSHOT_MAX_B64 = 2_000_000;
/** The server refuses any env string longer than this. */
const ENV_MAX = 200;
/** Window event other shells (Capacitor shake) fire to open the in-app dialog; preventDefault() means it was handled. */
export const REPORT_EVENT = "vixi:report-problem";

/** Shell side: asks the app to open its Report a problem dialog. True when the app took it; false means no dialog is mounted
 *  (splash, load error, signed out), so the caller falls back to its own flow. */
export function requestReportDialog(target: EventTarget = window): boolean {
  return !target.dispatchEvent(new CustomEvent(REPORT_EVENT, { cancelable: true }));
}

/** App side: `open()` returns true only when it actually showed the dialog; only then is the request claimed (preventDefault),
 *  so a request on a screen without the dialog falls through to the shell's fallback. Returns the unsubscribe. */
export function handleReportRequests(open: () => boolean, target: EventTarget = window): () => void {
  const on = (e: Event) => { if (open()) e.preventDefault(); };
  target.addEventListener(REPORT_EVENT, on);
  return () => target.removeEventListener(REPORT_EVENT, on);
}

export interface ReportContext { page: string; version: string; userAgent: string; at: string; language?: string; online?: boolean }

/** The path only (no query string or hash: those can carry codes or chat ids). */
export const safePage = (href: string): string => {
  try { return new URL(href, "https://x.invalid").pathname; } catch { return "/"; }
};

/** Path with ids, tokens and codes removed: "/app/learn/print/chat/ab12…" is "/app/learn/print/chat/:id" (port of the phone's scrubRoute). */
export function scrubPath(path: string): string {
  const [p] = path.split(/[?#]/);
  return (p || "/").split("/").map((seg) => (/^[0-9a-f-]{8,}$/i.test(seg) || /^[A-Za-z0-9_-]{16,}$/.test(seg) || /\d{3,}/.test(seg) ? ":id" : seg)).join("/") || "/";
}

const clip = (s: string, n = ENV_MAX) => (s.length > n ? s.slice(0, n) : s);

/** "Chrome 131", "Safari 18.1", "Firefox 133", "Edge 131" (or "Browser"). */
export function shortBrowser(ua: string): string {
  const m = (re: RegExp) => ua.match(re)?.[1];
  const edge = m(/Edg(?:e|A|iOS)?\/(\d+)/);
  if (edge) return `Edge ${edge}`;
  const ff = m(/(?:Firefox|FxiOS)\/(\d+)/);
  if (ff) return `Firefox ${ff}`;
  const chrome = m(/(?:Chrome|CriOS)\/(\d+)/);
  if (chrome) return `Chrome ${chrome}`;
  const safari = /Safari\//.test(ua) ? m(/Version\/(\d+(?:\.\d+)?)/) : undefined;
  if (safari) return `Safari ${safari}`;
  return "Browser";
}

/** "macOS 10.15", "Windows 10", "iOS 18.1", "Android 15", "Linux", "ChromeOS" (or "Unknown"). */
export function shortOs(ua: string): string {
  const ios = ua.match(/(?:iPhone|iPad|iPod).*? OS (\d+(?:_\d+)?)/);
  if (ios) return `iOS ${ios[1].replace("_", ".")}`;
  const android = ua.match(/Android (\d+(?:\.\d+)?)/);
  if (android) return `Android ${android[1]}`;
  const mac = ua.match(/Mac OS X (\d+(?:[_.]\d+)?)/);
  if (mac) return `macOS ${mac[1].replace("_", ".")}`;
  const win = ua.match(/Windows NT (\d+(?:\.\d+)?)/);
  if (win) return `Windows ${win[1] === "10.0" ? "10+" : win[1]}`;
  if (/CrOS/.test(ua)) return "ChromeOS";
  if (/Linux/.test(ua)) return "Linux";
  return "Unknown";
}

export interface WebReportEnv {
  appVersion: string;
  platform: string;
  /** "web" (a browser tab), "desktop" or "mobile" (the installed app's shell). */
  shell: string;
  device: string;
  osVersion: string;
  locale: string | null;
  online: boolean;
  screen: string;
  signedIn: boolean;
  instanceStatus: string | null;
}

export function webEnv(
  host: { kind: string; device: { platform: string } },
  o: { version: string; online: boolean; instanceStatus?: string | null; userAgent: string; locale?: string | null; path: string },
): WebReportEnv {
  return {
    appVersion: clip(o.version),
    platform: clip(host.kind === "web" ? "web" : host.device.platform),
    shell: clip(host.kind),
    device: clip(shortBrowser(o.userAgent)),
    osVersion: clip(shortOs(o.userAgent)),
    locale: o.locale ? clip(o.locale) : null,
    online: o.online,
    screen: clip(scrubPath(o.path)),
    signedIn: true,
    instanceStatus: o.instanceStatus ? clip(o.instanceStatus) : null,
  };
}

export interface ReportScreenshot { mime: "image/jpeg" | "image/png"; base64: string }
export interface WebReport { id: string; kind: "problem"; note: string; env: WebReportEnv; at: string; screenshot?: ReportScreenshot }

export function buildWebReport(p: { id: string; note: string; env: WebReportEnv; now?: number; screenshot?: ReportScreenshot | null }): WebReport {
  const screenshot = p.screenshot && p.screenshot.base64.length <= SCREENSHOT_MAX_B64 ? p.screenshot : undefined;
  return {
    id: p.id, kind: "problem", note: p.note.trim().slice(0, NOTE_MAX), env: p.env,
    at: new Date(p.now ?? Date.now()).toISOString(), ...(screenshot ? { screenshot } : {}),
  };
}

/** The JSON body for POST /v1/feedback (the id goes beside it, as the Idempotency-Key too). Same shape as the phone's toPayload. */
export function toFeedbackPayload(r: WebReport) {
  return { kind: r.kind, note: r.note, env: r.env, at: r.at, ...(r.screenshot ? { screenshot: r.screenshot } : {}) };
}

/** "rep_" + 16 base36 characters: matches the server's ^[A-Za-z0-9_-]{6,64}$. */
export function newReportId(rand: () => number = Math.random): string {
  let s = "";
  for (let i = 0; i < 16; i++) s += Math.floor(rand() * 36).toString(36);
  return `rep_${s}`;
}

/** Plain text for "Copy details" and the email fallback. No screenshot. */
export function webReportText(r: WebReport): string {
  const e = r.env;
  return [
    r.note || "(no description)", "", "— Details —",
    `App: Vixi AI ${e.appVersion} (${e.shell})`, `Browser: ${e.device} · ${e.osVersion}`,
    ...(e.locale ? [`Language: ${e.locale}`] : []), `Online: ${e.online ? "yes" : "no"}`, `Page: ${e.screen}`,
    ...(e.instanceStatus ? [`Vixi: ${e.instanceStatus}`] : []), `Time: ${r.at}`, `Report: ${r.id}`,
  ].join("\n");
}

export function reportBody(c: ReportContext, what = ""): string {
  return [
    what.trim() || "What happened:\n\n\nWhat I expected:\n",
    "",
    "---- Details (added by Vixi AI; delete anything you don't want to share) ----",
    `Page: ${c.page}`, `Vixi AI web version: ${c.version}`, `Time: ${c.at}`, `Browser: ${c.userAgent}`,
    ...(c.language ? [`Language: ${c.language}`] : []), ...(c.online === false ? ["Connection: offline"] : []),
  ].join("\n");
}

export function reportMailto(c: ReportContext, what = ""): string {
  return `mailto:${SUPPORT_EMAIL}?subject=${encodeURIComponent("Vixi AI problem report")}&body=${encodeURIComponent(reportBody(c, what))}`;
}

/** The email fallback for a report that could not be sent (kept short: some mail apps cut long bodies). */
export function webReportMailto(r: WebReport): string {
  const body = webReportText(r);
  const clipped = body.length > 1500 ? body.slice(0, 1499) + "…" : body;
  return `mailto:${SUPPORT_EMAIL}?subject=${encodeURIComponent("Vixi AI problem report")}&body=${encodeURIComponent(clipped)}`;
}
