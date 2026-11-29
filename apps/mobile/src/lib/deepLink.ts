// Every incoming link in one place: a URL the OS opened Vixi with -> an in-app route, or null when it is not ours.
// vixi://chat?q=… (also open, new; schemes vixi|tavix|hermes) opens Home with the composer prefilled. A link NEVER sends:
// `send`, `qn` and every other param are ignored (same rule as the desktop app's deeplink.ts).
import { askPathFor, cleanAsk } from "./ask";
import { pairPathFor } from "./computers";
import { workPathFor } from "./work";

const SCHEME = /^(?:vixi|tavix|hermes):/i;
const CHAT_HOSTS = new Set(["chat", "open", "new"]);
const SESSION_ID = /^[A-Za-z0-9_-]{1,128}$/;

/** True for a vixi:// / tavix:// / hermes:// URL (any case). */
export const isAppScheme = (url: string): boolean => SCHEME.test(url.trim());

/** Host (first path part) and query of a custom-scheme link or a bare `/chat?q=…` path; null when neither. */
function parts(url: string): { host: string; query: URLSearchParams } | null {
  const m = /^(?:(?:vixi|tavix|hermes):\/{0,3}|\/)([^/?#]*)[^?#]*(?:\?([^#]*))?/i.exec(url.trim());
  return m ? { host: m[1]!.toLowerCase(), query: new URLSearchParams(m[2] ?? "") } : null;
}

export function appPathFor(url: string): string | null {
  const p = parts(url);
  if (p && CHAT_HOSTS.has(p.host)) {
    const q = cleanAsk(p.query.get("q"));
    if (q) return `/?ask=${encodeURIComponent(q)}`;
    const s = p.query.get("session");
    return s && SESSION_ID.test(s) ? `/session/${s}` : "/";
  }
  // vixi://w/<id> (also workspace/<id>) opens that Workspace (app/w/[id].tsx).
  const w = /^(?:(?:vixi|tavix|hermes):\/{0,3}|\/)(?:w|workspace)\/([A-Za-z0-9_-]{1,128})\/?(?:[?#]|$)/i.exec(url.trim());
  if (w) return `/w/${w[1]}`;
  return askPathFor(url) ?? workPathFor(url) ?? pairPathFor(url);
}
