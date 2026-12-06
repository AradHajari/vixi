// The composer's offline outbox (drafts live in ./drafts.ts). When the browser is offline a Send is parked in the outbox and goes out, in order, once it is
// back online. Text only: attachments are uploaded on pick, so with files attached we refuse to queue and say why.
// Storage is injected so this is unit tested without a DOM.

export interface KV { getItem(k: string): string | null; setItem(k: string, v: string): void; removeItem(k: string): void }
export interface Queued { id: string; sessionKey: string; text: string; at: number }

const BOX = "tavix:outbox";
export const MAX_QUEUED = 20;
/**
 * The storage key for a chat's draft / queued messages. Always includes the account id: on a shared browser a second
 * account must never see (or send) the first one's drafts and queued messages (security review M16).
 */
export const sessionKey = (userId: string, sessionId: string | null) => `${userId}:${sessionId ?? "new"}`;
/** The session id in a sessionKey (null for a new chat). Session ids never contain ":". */
export const sessionOfKey = (key: string): string | null => { const s = key.slice(key.lastIndexOf(":") + 1); return s && s !== "new" ? s : null; };

/** localStorage prefixes holding one account's data. Removed on sign-out (UI preferences like the sidebar state stay). */
export const ACCOUNT_STORAGE_PREFIXES = [
  "tavix:draft:", "tavix:outbox", "tavix:edu-chat:", "tavix:notes", "tavix:workspace:", "tavix:work:", "tavix:time",
  // Personalised starter prompts and workspace names (lib/starters.ts, workspaces/use-workspaces.ts). The per-account
  // onboarding flags (vixi:onboarding-*) hold no content and stay, so onboarding is not shown again on the next sign-in.
  "vixi:starters:", "vixi:workspaces:",
] as const;

/** Removes every account-scoped key. `store` is a Storage (localStorage) or anything with length/key/removeItem. */
export function clearAccountStorage(store: Pick<Storage, "length" | "key" | "removeItem">): number {
  let n = 0;
  try {
    const keys: string[] = [];
    for (let i = 0; i < store.length; i++) { const k = store.key(i); if (k) keys.push(k); }
    for (const k of keys) if (ACCOUNT_STORAGE_PREFIXES.some((p) => k.startsWith(p))) { store.removeItem(k); n++; }
  } catch { /* storage blocked */ }
  return n;
}

const safe = <T>(f: () => T, fallback: T): T => { try { return f(); } catch { return fallback; } };

export function readOutbox(kv: KV): Queued[] {
  return safe(() => {
    const raw = JSON.parse(kv.getItem(BOX) ?? "[]") as unknown;
    if (!Array.isArray(raw)) return [];
    return raw.filter((q): q is Queued => !!q && typeof q.id === "string" && typeof q.text === "string" && typeof q.sessionKey === "string" && typeof q.at === "number");
  }, [] as Queued[]);
}
const write = (kv: KV, list: Queued[]) => safe(() => (list.length ? kv.setItem(BOX, JSON.stringify(list)) : kv.removeItem(BOX)), undefined);

/** Parks a message. Returns false when the box is full or the text is empty. */
export function enqueue(kv: KV, item: Omit<Queued, "at"> & { at?: number }): boolean {
  const list = readOutbox(kv);
  if (!item.text.trim() || list.length >= MAX_QUEUED) return false;
  write(kv, [...list, { ...item, text: item.text.trim(), at: item.at ?? Date.now() }]);
  return true;
}
/** Puts a message back at the front of its chat's line (a send that found the instance still waking: it goes first next time). */
export function requeue(kv: KV, item: Omit<Queued, "at"> & { at?: number }): boolean {
  const list = readOutbox(kv);
  if (!item.text.trim() || list.length >= MAX_QUEUED) return false;
  const first = list.findIndex((q) => q.sessionKey === item.sessionKey);
  const entry = { ...item, text: item.text.trim(), at: item.at ?? Date.now() };
  write(kv, first < 0 ? [...list, entry] : [...list.slice(0, first), entry, ...list.slice(first)]);
  return true;
}
export function remove(kv: KV, id: string): void { write(kv, readOutbox(kv).filter((q) => q.id !== id)); }
/** The next message for this chat, oldest first. */
export function nextFor(kv: KV, key: string): Queued | null { return readOutbox(kv).find((q) => q.sessionKey === key) ?? null; }
export function countFor(kv: KV, key: string): number { return readOutbox(kv).filter((q) => q.sessionKey === key).length; }
