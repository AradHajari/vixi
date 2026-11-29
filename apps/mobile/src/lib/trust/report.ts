// "Report a problem" (pure): builds what is sent (or copied / emailed) when you shake the phone or tap Report a problem.
// Contains: your note, app version, device and OS, language, whether the phone was online, the screen you were on, and
// optionally a screenshot you can remove. Never tokens, passwords, chat text, files or your email address.
import { safeClip } from "./redact";

export const SUPPORT_EMAIL = "support@tavix.dev";
export const NOTE_MAX = 2000;
/** Screenshot payload cap (base64 characters, about 1.5 MB of image). */
export const SCREENSHOT_MAX_B64 = 2_000_000;

export interface ReportEnv {
  appVersion: string;
  build?: string | null;
  platform: "ios" | "android" | "web";
  osVersion: string;
  device: string;
  locale?: string;
  online: boolean;
  /** Route path only (e.g. "/session/abc" becomes "/session/:id"). */
  screen: string;
  signedIn: boolean;
  instanceStatus?: string | null;
}
export interface ReportScreenshot { mime: "image/jpeg" | "image/png"; base64: string }
export interface Report {
  /** Client-generated id: makes sending the same report twice a no-op (Idempotency-Key). */
  id: string;
  kind: "problem" | "content";
  /** Only for kind "content" (Report this answer): the id of the assistant message. Never its text. */
  messageId?: string;
  note: string;
  env: ReportEnv;
  at: string;
  screenshot?: ReportScreenshot;
}

/** Route path with ids, tokens and codes removed: "/session/ab12" is "/session/:id". */
export function scrubRoute(path: string): string {
  const [p] = path.split(/[?#]/);
  return (p || "/").split("/").map((seg) => (/^[0-9a-f-]{8,}$/i.test(seg) || /^[A-Za-z0-9_-]{16,}$/.test(seg) || /\d{3,}/.test(seg) ? ":id" : seg)).join("/") || "/";
}

/** Screens that must never be captured: sign-in, payments, secrets, pairing and approvals can show passwords, card numbers or codes. */
const NO_SCREENSHOT = /^\/(sign-in|auth|payments|billing|computers|activity|creating)(\/|$)/i;
export const screenshotAllowed = (screen: string) => !NO_SCREENSHOT.test(screen.trim() || "/");

/** What the sheet says is sent. It must match what `buildReport` attaches (note, facts, and only when present, the screenshot). */
export function reportDisclosure(env: Pick<ReportEnv, "appVersion" | "build" | "device" | "platform" | "osVersion" | "screen">, online: boolean, hasScreenshot: boolean): string {
  const os = env.platform === "ios" ? "iOS" : env.platform === "android" ? "Android" : "Web";
  const facts = `Vixi AI ${env.appVersion}${env.build ? ` (${env.build})` : ""} · ${env.device} · ${os} ${env.osVersion} · ${online ? "online" : "offline"} · screen ${env.screen}`;
  return hasScreenshot
    ? `Sent with: ${facts}, and the screenshot above. A screenshot can show anything on your screen, including chats, names and files, so remove it if it does. We do not send your password, chats or files themselves.`
    : `Sent with: ${facts}. No screenshot. We do not send your password, chats or files.`;
}

export function buildReport(p: { id: string; note: string; env: ReportEnv; now?: number; screenshot?: ReportScreenshot | null }): Report {
  const screenshot = p.screenshot && p.screenshot.base64.length <= SCREENSHOT_MAX_B64 ? p.screenshot : undefined;
  return {
    id: p.id, kind: "problem", note: safeClip(p.note, NOTE_MAX),
    env: { ...p.env, screen: scrubRoute(p.env.screen), device: safeClip(p.env.device, 80), osVersion: safeClip(p.env.osVersion, 40) },
    at: new Date(p.now ?? Date.now()).toISOString(), ...(screenshot ? { screenshot } : {}),
  };
}

/** "Report this answer" (App Store guideline 1.2): the message id only. The note is optional and is the user's own words. */
export function buildContentReport(p: { id: string; messageId: string; note?: string; env: ReportEnv; now?: number }): Report {
  return {
    id: p.id, kind: "content", messageId: safeClip(p.messageId, 128), note: safeClip(p.note ?? "", NOTE_MAX),
    env: { ...p.env, screen: scrubRoute(p.env.screen), device: safeClip(p.env.device, 80), osVersion: safeClip(p.env.osVersion, 40) },
    at: new Date(p.now ?? Date.now()).toISOString(),
  };
}

const envLines = (e: ReportEnv) => [
  `App: Vixi AI ${e.appVersion}${e.build ? ` (${e.build})` : ""}`,
  `Device: ${e.device} · ${e.platform === "ios" ? "iOS" : e.platform === "android" ? "Android" : "Web"} ${e.osVersion}`,
  e.locale ? `Language: ${e.locale}` : null,
  `Online: ${e.online ? "yes" : "no"}`,
  `Screen: ${e.screen}`,
  e.instanceStatus ? `Vixi: ${e.instanceStatus}` : null,
].filter((x): x is string => !!x);

/** Plain text for the clipboard and the email body. No screenshot (attach that yourself). */
export function reportText(r: Report): string {
  return [r.note || "(no description)", "", "— Details —", ...(r.messageId ? [`Answer: ${r.messageId}`] : []), ...envLines(r.env), `Sent: ${r.at}`, `Report: ${r.id}`].join("\n");
}

/** mailto: link, kept short enough for mail apps (long bodies get cut by some). */
export function mailtoUrl(r: Report, to = SUPPORT_EMAIL): string {
  const body = reportText(r);
  const clipped = body.length > 1500 ? body.slice(0, 1499) + "…" : body;
  return `mailto:${to}?subject=${encodeURIComponent("Problem report: Vixi AI " + r.env.appVersion)}&body=${encodeURIComponent(clipped)}`;
}

/** The JSON body for POST /v1/feedback. */
export function toPayload(r: Report) {
  return { kind: r.kind, note: r.note, env: r.env, at: r.at, ...(r.messageId ? { messageId: r.messageId } : {}), ...(r.screenshot ? { screenshot: r.screenshot } : {}) };
}
