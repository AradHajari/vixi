"use client";
// Who the composer talks to = the chat on screen (docs/handoffs/subagent-tree/ui.md §3.3, §6). The main chat is
// ROOT_KEY; a helper's chat is `?helper=<runId>:<memberId>` next to `?s=<root session>`, so browser Back, the Android
// Back button (the shell goes back in history when no layer is open) and deep links all work the same way.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef } from "react";
import { memberKey, parseMemberKey, ROOT_KEY, type MemberKey } from "@hermes/client";
import type { RouterActions } from "../../../../platform/router";

export const HELPER_PARAM = "helper";

export interface TeamFocus {
  /** ROOT_KEY = the main chat. */
  focus: MemberKey;
  /** Opens that chat (ROOT_KEY = back to the main chat). `originEl`: the row it opens from (the zoom starts there). */
  open(key: MemberKey, originEl?: Element | null): void;
  /** One level up the tree (a helper's parent; the main chat from a top helper). */
  up(): void;
  /** Back to the main chat. */
  close(): void;
  /** Where the last `open` started (viewport rect), for the zoom; null when opened by a link or the keyboard without a row. */
  origin: DOMRect | null;
}

const NOOP_FOCUS: TeamFocus = { focus: ROOT_KEY, open: () => undefined, up: () => undefined, close: () => undefined, origin: null };
export const TeamFocusContext = createContext<TeamFocus>(NOOP_FOCUS);
export const useTeamFocus = (): TeamFocus => useContext(TeamFocusContext);

// Swarm run ids (`run_<hex>`), plus the synthetic ones older instances produce (`d_<delegation>`, `run_live`).
const RUN_ID = /^(run_[0-9a-f]{6,}|d_[\w.-]{1,80}|run_live)$/i;
/** `?helper=` → a member key, or null (absent, malformed, or not a swarm run id). */
export function parseHelperParam(v: string | null | undefined): MemberKey | null {
  if (!v) return null;
  let raw = v;
  try { raw = decodeURIComponent(v); } catch { /* already decoded */ }
  const k = parseMemberKey(raw);
  if (!k || !RUN_ID.test(k.runId) || k.memberId.length > 200) return null;
  return memberKey(k.runId, k.memberId);
}
export const formatHelperParam = (key: MemberKey): string => encodeURIComponent(key);
/** The URL of a chat (`key` ROOT_KEY or null = the main chat). */
export function chatHref(sessionId: string | null, key: MemberKey | null = null): string {
  const q: string[] = [];
  if (sessionId) q.push(`s=${encodeURIComponent(sessionId)}`);
  if (sessionId && key && key !== ROOT_KEY) q.push(`${HELPER_PARAM}=${formatHelperParam(key)}`);
  return q.length ? `/app?${q.join("&")}` : "/app";
}

/**
 * Whether Back may go back in history: only while the current entry is the helper entry THIS tab pushed from the main
 * chat (helper → helper moves replace it, so the entry below is still that main chat). A push, notification or deep link
 * that lands on another helper or chat (or pushes the same helper again) makes the entry someone else's, and Back then
 * replaces with the main chat instead of walking into an unrelated entry.
 */
export class PushedEntry {
  private own: { sid: string; key: MemberKey; len: number | null } | null = null;
  /** open() pushed `key` from the main chat. */
  pushed(sid: string, key: MemberKey): void { this.own = { sid, key, len: null }; }
  /** open() replaced the entry with another helper: still ours if it was. */
  replaced(sid: string, key: MemberKey): void { if (this.own && this.own.sid === sid) this.own = { ...this.own, key }; }
  /**
   * The page's URL now shows (sid, focus); `len` = history.length. Ours while it shows our helper (the push landing
   * records the length); anything else ends it, except the main chat before our push lands.
   */
  landed(sid: string | null, focus: MemberKey, prev: MemberKey, len: number | null): void {
    const o = this.own;
    if (!o) return;
    if (focus === ROOT_KEY) { if (prev !== ROOT_KEY) this.own = null; return; }
    if (sid !== o.sid || focus !== o.key) { this.own = null; return; }
    if (o.len === null) this.own = { ...o, len };
  }
  /** Back may go back in history (else replace with the main chat). Forgets the entry either way. */
  takeBack(len: number | null): boolean {
    const o = this.own;
    this.own = null;
    return !!o && (o.len === null || len === null || o.len === len);
  }
  get active(): boolean { return this.own !== null; }
}
const historyLength = (): number | null => (typeof window !== "undefined" && window.history ? window.history.length : null);

/**
 * The page's focus controller (chat.tsx provides it through TeamFocusContext). Opening a helper from the main chat
 * pushes a history entry; moving between helpers replaces it, so Back always returns to the main chat you came from
 * instead of walking every hop. Closing goes back in history when this tab pushed, else replaces (a deep link).
 */
export function useTeamFocusController({ router, sessionId, helper, parentOf }: {
  router: RouterActions; sessionId: string | null; helper: string | null;
  /** A helper's parent in the tree (ROOT_KEY for a top helper or an unknown one). */
  parentOf: (key: MemberKey) => MemberKey;
}): TeamFocus {
  const focus = (sessionId && parseHelperParam(helper)) || ROOT_KEY;
  const origin = useRef<DOMRect | null>(null);
  const pushed = useRef(new PushedEntry());
  const focusRef = useRef(focus);
  focusRef.current = focus;
  const parentRef = useRef(parentOf);
  parentRef.current = parentOf;
  // "This tab pushed the helper entry" ends when a helper chat really closed (helper → main chat), or when the page shows
  // a helper or chat it did not put there (a push or notification tap, another chat). Not on a render at the main chat
  // before router.push lands: a render in between (a streamed token) must not forget it.
  const prev = useRef(focus);
  useEffect(() => {
    pushed.current.landed(sessionId, focus, prev.current, historyLength());
    prev.current = focus;
  }, [focus, sessionId]);

  const close = useCallback(() => {
    if (focusRef.current === ROOT_KEY) return;
    origin.current = null;
    if (pushed.current.takeBack(historyLength())) router.back();
    else router.replace(chatHref(sessionId), { scroll: false });
  }, [router, sessionId]);
  const open = useCallback((key: MemberKey, originEl?: Element | null) => {
    if (key === ROOT_KEY) { close(); return; }
    if (!sessionId || key === focusRef.current) return;
    origin.current = originEl && typeof originEl.getBoundingClientRect === "function" ? originEl.getBoundingClientRect() : null;
    const href = chatHref(sessionId, key);
    if (focusRef.current === ROOT_KEY) { pushed.current.pushed(sessionId, key); router.push(href, { scroll: false }); }
    else { pushed.current.replaced(sessionId, key); router.replace(href, { scroll: false }); }
  }, [router, sessionId, close]);
  const up = useCallback(() => {
    const cur = focusRef.current;
    if (cur === ROOT_KEY) return;
    const parent = parentRef.current(cur);
    if (parent === ROOT_KEY) close();
    else open(parent, document.querySelector(`[data-team-key="${CSS.escape(parent)}"]`));
  }, [close, open]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => ({ focus, open, up, close, get origin() { return origin.current; } }), [focus, open, up, close]);
}
