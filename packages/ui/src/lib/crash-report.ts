// A screen that failed to render (pure): the report the crash screen's Report button sends to POST /v1/feedback, the
// same endpoint and env shape as "Report a problem" (report-problem.ts), with the error, its stack and React's component
// stack in the note. Auth is optional on that route, so a crash before sign-in can still be reported. Never tokens,
// query strings or chat text: stacks are file:line frames, URLs keep only their path, and everything (message, frames,
// Copy details, the email) goes through the shared redactSecrets (@hermes/protocol, the phone's rules), so a credential
// in an error message never reaches the server, the clipboard or a mailto.
import { redactSecrets } from "@hermes/protocol/redact"; // not the barrel: the crash screen is also the website's error page
import { NOTE_MAX, SUPPORT_EMAIL, newReportId, scrubPath, shortBrowser, shortOs, type WebReportEnv } from "./report-problem";

export interface Crash {
  /** Which boundary caught it ("route:/app/devices", "app", "node-banner"). */
  boundary: string;
  message: string;
  stack?: string;
  componentStack?: string;
}

export interface CrashEnvInput {
  version: string;
  /** "web" (a browser tab), "desktop" or "mobile". */
  shell: string;
  platform: string;
  path: string;
  userAgent: string;
  locale?: string | null;
  online: boolean;
  signedIn?: boolean;
}

export interface CrashReport { id: string; payload: { kind: "problem"; note: string; env: WebReportEnv; at: string } }

/** The thrown value as an Error (React can throw strings, promises or anything else). */
export function toError(e: unknown): Error {
  if (e instanceof Error) return e;
  try { return new Error(typeof e === "string" ? e : JSON.stringify(e)); } catch { return new Error(String(e)); }
}

const ENV_MAX = 200;
const clip = (s: string, n = ENV_MAX) => (s.length > n ? s.slice(0, n) : s);
/** URLs keep scheme, host and path (query strings and hashes can carry codes); long ids in paths become :id. */
const scrubUrls = (s: string) => s.replace(/\b([a-z][a-z0-9+.-]*:\/\/[^\s?#)]*)[?#][^\s)]*/gi, "$1");
/** Stack frames: any query string or hash on a file or URL goes ("chunk.js?v=1&t=…:1:2" is "chunk.js:1:2"). */
const scrubFrames = (s: string) => s.replace(/(\S)[?#][^\s):]*/g, "$1");
const lines = (s: string | undefined, n: number) => (s ?? "").split("\n").map((l) => l.trim()).filter(Boolean).slice(0, n);

/** The note: what broke first, then as many stack and component-stack frames as fit in the server's 2000 characters. */
export function crashNote(c: Crash, max = NOTE_MAX): string {
  const message = redactSecrets(scrubUrls(c.message));
  const head = `Screen crashed (${redactSecrets(c.boundary)}): ${message.slice(0, 400)}`;
  // Chrome stacks repeat the message on their first line.
  const stack = lines(redactSecrets(scrubFrames(c.stack ?? "")), 14).filter((l, i) => !(i === 0 && l.includes(message.slice(0, 60))));
  const comp = lines(redactSecrets(scrubFrames(c.componentStack ?? "")), 14);
  const parts = [head];
  if (stack.length) parts.push("", "Stack:", ...stack);
  if (comp.length) parts.push("", "Component stack:", ...comp);
  let note = parts.join("\n");
  while (note.length > max && parts.length > 1) { parts.splice(parts.length - 1, 1); note = parts.join("\n"); }
  return note.slice(0, max);
}

export function crashEnv(o: CrashEnvInput): WebReportEnv {
  return {
    appVersion: clip(o.version || "dev"),
    platform: clip(o.platform),
    shell: clip(o.shell),
    device: clip(shortBrowser(o.userAgent)),
    osVersion: clip(shortOs(o.userAgent)),
    locale: o.locale ? clip(o.locale) : null,
    online: o.online,
    screen: clip(scrubPath(o.path)),
    signedIn: o.signedIn ?? false,
    instanceStatus: null,
  };
}

export function buildCrashReport(p: { crash: Crash; env: CrashEnvInput; id?: string; now?: number }): CrashReport {
  return {
    id: p.id ?? newReportId(),
    payload: { kind: "problem", note: crashNote(p.crash), env: crashEnv(p.env), at: new Date(p.now ?? Date.now()).toISOString() },
  };
}

/** Plain text for Copy details and the email fallback (redacted again: the report may not come from crashNote). */
export function crashText(r: CrashReport): string {
  const e = r.payload.env;
  return redactSecrets([
    r.payload.note, "", "— Details —",
    `App: Vixi AI ${e.appVersion} (${e.shell}, ${e.platform})`, `Browser: ${e.device} · ${e.osVersion}`,
    ...(e.locale ? [`Language: ${e.locale}`] : []), `Online: ${e.online ? "yes" : "no"}`, `Page: ${e.screen}`,
    `Time: ${r.payload.at}`, `Report: ${r.id}`,
  ].join("\n"));
}

export function crashMailto(r: CrashReport): string {
  const body = crashText(r);
  const clipped = body.length > 1500 ? body.slice(0, 1499) + "…" : body;
  return `mailto:${SUPPORT_EMAIL}?subject=${encodeURIComponent("Vixi AI crash report")}&body=${encodeURIComponent(clipped)}`;
}
