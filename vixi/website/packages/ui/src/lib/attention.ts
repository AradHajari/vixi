// "A chat needs you" in a browser tab that is in the background: the tab title flashes and the favicon gets a dot while a
// chat waits for an approval or just finished, until the tab is looked at again. Fed by the same session.activity frames
// the notifications use (device-notify.ts localNotice: the same transitions control pushes on).
import type { SessionActivity } from "@hermes/client";
import { localNotice } from "./device-notify";

/** The one "needs you" list (sidebar mark, phone badge): shared with the phone through @hermes/client. */
export { needsYou, type NeedsYouInput, type NeedsYouState } from "@hermes/client";

export type AttentionKind = "input" | "done";

/** Which chats want the user, by session id. Pure: the caller says whether the user is away (tab hidden or unfocused). */
export class AttentionTracker {
  private last = new Map<string, string>();
  readonly chats = new Map<string, AttentionKind>();

  /** Feeds one session.activity frame; true when what the tab should show changed. */
  note(a: SessionActivity, away: boolean): boolean {
    if (!a || typeof a.sessionId !== "string") return false;
    if (a.background === true) return false; // an agent's / background task's run chat never asks for the tab (docs/AGENTS.md)
    const prev = this.last.get(a.sessionId);
    this.last.set(a.sessionId, a.runState);
    const before = this.chats.get(a.sessionId);
    const n = localNotice(prev, a);
    if (n && away) this.chats.set(a.sessionId, n.kind === "session_input" ? "input" : "done");
    // Answered on another device, or a new turn started: that chat no longer waits for this tab.
    else if (before === "input" && a.runState !== "waiting_for_approval") this.chats.delete(a.sessionId);
    else if (before === "done" && (a.runState === "running" || a.runState === "waiting_for_approval") && !n) this.chats.delete(a.sessionId);
    return this.chats.get(a.sessionId) !== before;
  }

  clear(): boolean {
    const had = this.chats.size > 0;
    this.chats.clear();
    return had;
  }

  /** What the tab shows: the most urgent kind (an approval beats a finished chat) and how many chats want the user. */
  get state(): { kind: AttentionKind; count: number } | null {
    if (!this.chats.size) return null;
    const kinds = [...this.chats.values()];
    return { kind: kinds.includes("input") ? "input" : "done", count: kinds.length };
  }
}

/** The flashing title: every other beat the attention text ("(2) Vixi needs you"), else the page's own title. */
export function attentionTitle(base: string, state: { kind: AttentionKind; count: number } | null, beat: number, text: (kind: AttentionKind) => string): string {
  if (!state || beat % 2 === 1) return base;
  return `${state.count > 1 ? `(${state.count}) ` : ""}${text(state.kind)}`;
}

/** The favicon with a red dot in its top corner, as a PNG data URL (null when the page cannot draw: SSR, tests). */
export async function dottedFavicon(src: string, size = 64): Promise<string | null> {
  if (typeof document === "undefined") return null;
  try {
    const img = new Image();
    img.decoding = "async";
    img.src = src;
    await img.decode();
    const c = document.createElement("canvas");
    c.width = c.height = size;
    const g = c.getContext("2d");
    if (!g) return null;
    g.drawImage(img, 0, 0, size, size);
    const r = size * 0.22;
    g.beginPath();
    g.arc(size - r - 1, r + 1, r, 0, Math.PI * 2);
    g.fillStyle = "#e5484d";
    g.fill();
    g.lineWidth = size * 0.06;
    g.strokeStyle = "#ffffff";
    g.stroke();
    return c.toDataURL("image/png");
  } catch {
    return null;
  }
}

/** Swaps every `<link rel="icon">` to `href` (null = back to the page's own icons). */
export function setFavicon(href: string | null): void {
  if (typeof document === "undefined") return;
  const links = [...document.querySelectorAll<HTMLLinkElement>('link[rel~="icon"]')];
  for (const l of links) {
    if (!l.dataset.vixiHref) { l.dataset.vixiHref = l.href; l.dataset.vixiType = l.type; }
    if (href) { l.href = href; l.type = "image/png"; } else if (l.dataset.vixiHref) { l.href = l.dataset.vixiHref; l.type = l.dataset.vixiType ?? ""; }
  }
  if (href && !links.length) {
    const l = document.createElement("link");
    l.rel = "icon"; l.href = href; l.dataset.vixiHref = "/favicon.ico"; l.dataset.vixiAdded = "1";
    document.head.appendChild(l);
  }
}

/** The in-app path of a `{type: "vixi:open", url}` message from the service worker (a notification click), or null.
 *  Only this app's own pages: a same-origin path under /app. */
export function notificationPath(data: unknown): string | null {
  if (!data || typeof data !== "object") return null;
  const d = data as { type?: unknown; url?: unknown };
  if (d.type !== "vixi:open" || typeof d.url !== "string") return null;
  return /^\/app(?:[/?#]|$)/.test(d.url) && !d.url.startsWith("//") ? d.url : null;
}
