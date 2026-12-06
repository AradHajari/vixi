// "Continue with Google / Apple" in the site-login sheet (QA-160): the sheet closes at once, so the chat page must open the
// browser view itself and say what to do. The sheet lives above the chat page (and the Connections page is not the chat),
// so the request travels as an event plus a sessionStorage entry the chat reads on mount.

export const SIGNIN_EVENT = "vixi:site-signin";
const KEY = "vixi:site-signin";
/** A pending sign-in older than this is forgotten (a stale entry must not reopen the browser view on a later visit). */
export const SIGNIN_TTL_MS = 2 * 60_000;

export interface PendingSignIn {
  site: string;
  provider: string;
  /** From the Connections card there is no page yet: the chat sends this to Vixi so it opens the site and hands it over. */
  ask?: string;
  at: number;
}

/** Records the sign-in and tells a mounted chat page. */
export function startSignIn(p: Omit<PendingSignIn, "at">, now = Date.now()): PendingSignIn {
  const full = { ...p, at: now };
  try { window.sessionStorage.setItem(KEY, JSON.stringify(full)); } catch { /* storage blocked: the event still reaches a mounted chat */ }
  try { window.dispatchEvent(new CustomEvent(SIGNIN_EVENT, { detail: full })); } catch { /* no window */ }
  return full;
}

/** The pending sign-in, once (cleared on read); null when none or too old. */
export function takeSignIn(now = Date.now()): PendingSignIn | null {
  try {
    const raw = window.sessionStorage.getItem(KEY);
    if (!raw) return null;
    window.sessionStorage.removeItem(KEY);
    const o = JSON.parse(raw) as Partial<PendingSignIn>;
    if (!o || typeof o.site !== "string" || !o.site || typeof o.at !== "number" || now - o.at > SIGNIN_TTL_MS) return null;
    return { site: o.site, provider: typeof o.provider === "string" ? o.provider : "", ask: typeof o.ask === "string" ? o.ask : undefined, at: o.at };
  } catch { return null; }
}
