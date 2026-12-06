// A chat's unsent draft: its text and the files already uploaded for it. Stored per chat (sessionKey) in localStorage so
// Back, a reload or the OS killing the app never loses it. Only uploaded files are kept (id + metadata), never local
// bytes. Storage is injected so this is unit tested without a DOM; every access is guarded (storage can be blocked).
import type { KV } from "./outbox";

export interface DraftFile { id: string; name: string; mime: string; size: number }
export interface Draft { text: string; files: DraftFile[]; at: number }

/** Covered by ACCOUNT_STORAGE_PREFIXES ("tavix:draft:"), so sign-out wipes it. */
export const DRAFT_PREFIX = "tavix:draft:";
/** A draft untouched this long is dropped. */
export const DRAFT_TTL_MS = 30 * 24 * 60 * 60 * 1000;

const safe = <T>(f: () => T, fallback: T): T => { try { return f(); } catch { return fallback; } };
const EMPTY = (at: number): Draft => ({ text: "", files: [], at });
export const isEmptyDraft = (d: Pick<Draft, "text" | "files">) => !d.text.trim() && !d.files.length;

const isFile = (f: unknown): f is DraftFile => {
  const x = f as Partial<DraftFile> | null;
  return !!x && typeof x.id === "string" && !!x.id && typeof x.name === "string" && typeof x.mime === "string" && typeof x.size === "number";
};

/** The stored draft for `key` (a sessionKey). A legacy plain-text value becomes a text-only draft. */
export function readDraft(kv: KV, key: string, now = Date.now()): Draft {
  const raw = safe(() => kv.getItem(DRAFT_PREFIX + key), null);
  if (!raw) return EMPTY(now);
  let v: unknown;
  try { v = JSON.parse(raw); } catch { v = null; }
  if (!v || typeof v !== "object" || Array.isArray(v) || !("v" in v)) return { text: raw, files: [], at: now };
  const o = v as { text?: unknown; files?: unknown; at?: unknown };
  const at = typeof o.at === "number" ? o.at : now;
  if (now - at > DRAFT_TTL_MS) { safe(() => kv.removeItem(DRAFT_PREFIX + key), undefined); return EMPTY(now); }
  const files = Array.isArray(o.files) ? o.files.filter(isFile).map(({ id, name, mime, size }) => ({ id, name, mime, size })) : [];
  return { text: typeof o.text === "string" ? o.text : "", files, at };
}

/** An empty draft (no text, no files) removes the key. */
export function writeDraft(kv: KV, key: string, d: Pick<Draft, "text" | "files"> & { at?: number }): void {
  safe(() => {
    if (isEmptyDraft(d)) kv.removeItem(DRAFT_PREFIX + key);
    else kv.setItem(DRAFT_PREFIX + key, JSON.stringify({ v: 1, text: d.text, files: d.files, at: d.at ?? Date.now() }));
  }, undefined);
}

export function removeDraft(kv: KV, key: string): void { safe(() => kv.removeItem(DRAFT_PREFIX + key), undefined); }

/** Moves the draft at `from` to `to`. A non-empty draft already at `to` wins; `from` is removed either way. */
export function moveDraft(kv: KV, from: string, to: string, now = Date.now()): void {
  if (from === to) return;
  const src = readDraft(kv, from, now);
  removeDraft(kv, from);
  if (!isEmptyDraft(readDraft(kv, to, now))) return;
  writeDraft(kv, to, src);
}
