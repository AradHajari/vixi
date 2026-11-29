// Pure utilities and constants extracted from chat.tsx (FE-006).
import { uid, type ContextMark, type UiMessage } from "../../../lib/chat";
import { QUICKASK_GLOBAL } from "../../learn/chat/logic";

/** Control's index answers at most this many chats per request (`GET /v1/sessions` clamps `limit`). */
export const MAX_SESSIONS = 500;
/** How long activity frames are kept to lay over a list fetch that was already on its way when they arrived. */
export const ACTIVITY_LOG_MS = 60_000;
/** A connect-first starter waiting for its app (per tab, so a full-page OAuth redirect still resumes it). */
export const PENDING_STARTER_KEY = "vixi:starter-pending";
/** How long a deleted chat can be brought back (Undo / ⌘Z) before the DELETE goes out. */
export const UNDO_MS = 5000;
/** The longest a followed run's replay is held back waiting for its last row (lib/chat.ts replayGate). */
export const REPLAY_HOLD_MS = 400;
/** The stuck-turn check: first look after STUCK_MIN_MS, then every STUCK_CHECK_MS. */
export const STUCK_MIN_MS = 30_000;
export const STUCK_CHECK_MS = 15_000;

export interface PendingStarter {
  key: string;
  connId: string;
  text: string;
  startedAt: number;
  sent?: boolean;
}

export function readPendingStarter(): PendingStarter | null {
  try {
    const v = JSON.parse(sessionStorage.getItem(PENDING_STARTER_KEY) ?? "null") as PendingStarter | null;
    return v && typeof v.connId === "string" && typeof v.text === "string" && typeof v.startedAt === "number" ? v : null;
  } catch {
    return null;
  }
}

export function writePendingStarter(p: PendingStarter | null): void {
  try {
    if (p) sessionStorage.setItem(PENDING_STARTER_KEY, JSON.stringify(p));
    else sessionStorage.removeItem(PENDING_STARTER_KEY);
  } catch {
    /* storage blocked: memory only */
  }
}

/** One idempotency key per user message (visible ASCII, unique across tabs and devices). */
export function newIdemKey(): string {
  try {
    const id = globalThis.crypto?.randomUUID?.();
    if (id) return id;
  } catch {
    /* no crypto here */
  }
  return `${uid("m")}${Math.random().toString(36).slice(2, 12)}`;
}

/** The stored transcript ends with this prompt answered (a finished assistant turn after it): nothing to send again. */
export function turnAnswered(ms: UiMessage[], prompt: string): boolean {
  let i = ms.length - 1;
  while (i >= 0 && ms[i]!.role !== "user") i--;
  if (i < 0 || ms[i]!.content.trim() !== prompt.trim()) return false;
  return ms
    .slice(i + 1)
    .some((m) => m.role === "assistant" && (m.status === "done" || m.status === "streaming") && (!!m.content || m.tools.length > 0));
}

/** Focus is in a text field: ⌘Z belongs to the field there. */
export function editingText(el: EventTarget | null): boolean {
  const n = el as HTMLElement | null;
  if (!n || typeof n.tagName !== "string") return false;
  return n.isContentEditable || n.tagName === "INPUT" || n.tagName === "TEXTAREA" || n.tagName === "SELECT";
}

/** The native quick-ask nonce (window-injected by the Mac app) and a per-tab record of the ones already used. */
export function takeQuickAskNonce(): { value: unknown; used: (n: string) => boolean; consume: () => void } {
  const KEY = "tavix:quickask:used";
  const w = typeof window === "undefined" ? undefined : (window as unknown as Record<string, { nonce?: unknown } | undefined>);
  const value = w?.[QUICKASK_GLOBAL]?.nonce;
  const read = (): string[] => {
    try {
      return JSON.parse(sessionStorage.getItem(KEY) ?? "[]") as string[];
    } catch {
      return [];
    }
  };
  return {
    value,
    used: (n) => read().includes(n),
    consume: () => {
      try {
        if (typeof value === "string") sessionStorage.setItem(KEY, JSON.stringify([...read(), value].slice(-20)));
      } catch {
        /* storage blocked: the property delete below still stops a replay */
      }
      try {
        if (w) delete w[QUICKASK_GLOBAL];
      } catch {
        /* frozen */
      }
    },
  };
}

/** A stable React key for a context divider: the same summary is the same divider across reloads. */
export function contextKey(mark: ContextMark, fallback: string): string {
  if (!mark.summary) return `ctx-${fallback}`;
  let h = 5381;
  for (let i = 0; i < mark.summary.length; i++) h = ((h << 5) + h + mark.summary.charCodeAt(i)) | 0;
  return `ctx-${mark.continued ? "c" : "s"}-${(h >>> 0).toString(36)}-${mark.summary.length}`;
}
