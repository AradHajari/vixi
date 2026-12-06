// The composer's draft per chat: the text and the attached files (uploads start at once, with progress/abort/retry).
// A draft belongs to a chat (sessionKey), not to the mounted composer: it lives in this module-level store, so Back, a
// chat switch or a remount never loses it, and an upload keeps running into the chat it was started for. The durable
// part (text + uploaded files) is written to localStorage through lib/drafts.ts, so a reload or the OS killing the app
// keeps it too. docs/FILES.md: client.uploadFile.
import { useEffect, useMemo, useSyncExternalStore } from "react";
import { fileKindOf, formatBytes, inferMime, type ContentMismatch, type HermesClient } from "@hermes/client";
import { MAX_FILE_BYTES, acceptFiles, emptyFileMessage, pastedName, rejectionMessage, truncateMiddle, type UploadStatus } from "../../../lib/composer";
import { readDraft, removeDraft, writeDraft, type DraftFile } from "../../../lib/drafts";
import { errorMessage } from "../../../lib/hermes";
import type { Translator } from "../../../lib/i18n/format";
import { sessionOfKey, type KV } from "../../../lib/outbox";

export interface PendingFile {
  key: string;
  /** The local file while it uploads (absent for a done file restored from storage). */
  file?: File;
  name: string;
  mime: string;
  size: number;
  /** Object URL for images (kept alive after send so the user bubble can show it). */
  thumb?: string;
  status: UploadStatus;
  /** 0..1 bytes sent (1 while the server finishes the upload). */
  progress: number;
  /** The part on the wire right now, as fractions `[from, to]` of the file (set once the upload has started). */
  inFlight?: [number, number];
  /** The first bytes don't match the name (advisory; the file still uploads and sends). */
  warning?: ContentMismatch;
  id?: string;
  error?: string;
  /** Collapsing out (removal animation). */
  leaving?: boolean;
}

export interface DraftEntry { text: string; items: PendingFile[] }

export interface DraftDeps {
  client: Pick<HermesClient, "uploadFile" | "fetchFile">;
  toast: (text: string, kind?: "info" | "success" | "error") => void;
  /** Namespace app.chat.attachments. */
  t: Translator | ((key: string, vars?: Record<string, string | number>) => string);
}

const LEAVE_MS = 220;
const TEXT_DEBOUNCE_MS = 300;
const EMPTY: DraftEntry = Object.freeze({ text: "", items: [] }) as DraftEntry;
const THUMB_MIME = /^image\/(png|jpe?g|gif|webp|avif|bmp|svg\+xml)$/i;
const thumbable = (name: string, mime: string) => fileKindOf(name, mime) === "image" && THUMB_MIME.test(mime);
const revoke = (url?: string) => { if (url && typeof URL !== "undefined") try { URL.revokeObjectURL(url); } catch { /* ignore */ } };
const browserKV = (): KV | null => { try { return localStorage; } catch { return null; } };

let seq = 0;

export class DraftStore {
  private entries = new Map<string, DraftEntry>();
  /** Which draft an item belongs to now (rebind moves items, so a running upload finishes into the new key). */
  private owner = new Map<string, string>();
  private ctrls = new Map<string, AbortController>();
  private timers = new Map<string, ReturnType<typeof setTimeout>>();
  private thumbsAsked = new Set<string>();
  private listeners = new Set<() => void>();
  deps: DraftDeps | null = null;

  constructor(private kv: () => KV | null = browserKV) {
    if (typeof window !== "undefined" && typeof document !== "undefined") {
      document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") this.flush(); });
      window.addEventListener("pagehide", () => this.flush());
    }
  }

  subscribe = (fn: () => void) => { this.listeners.add(fn); return () => { this.listeners.delete(fn); }; };
  private emit() { this.listeners.forEach((fn) => fn()); }

  /** The live draft for `key`; the first read hydrates it from storage (uploaded files come back as done chips). */
  get = (key: string): DraftEntry => {
    let e = this.entries.get(key);
    if (e) return e;
    const kv = this.kv();
    const d = kv ? readDraft(kv, key) : null;
    e = d && (d.text || d.files.length)
      ? { text: d.text, items: d.files.map((f) => { const k = `att${++seq}`; this.owner.set(k, key); return { key: k, name: f.name, mime: f.mime, size: f.size, id: f.id, status: "done" as const, progress: 1 }; }) }
      : EMPTY;
    this.entries.set(key, e);
    return e;
  };

  private set(key: string, e: DraftEntry) { this.entries.set(key, e); this.emit(); }
  private patch(itemKey: string, p: Partial<PendingFile>): string | null {
    const key = this.owner.get(itemKey);
    if (!key) return null;
    const e = this.get(key);
    this.set(key, { ...e, items: e.items.map((x) => (x.key === itemKey ? { ...x, ...p } : x)) });
    return key;
  }

  // ---- persistence ----
  private persist(key: string) {
    const tm = this.timers.get(key);
    if (tm) { clearTimeout(tm); this.timers.delete(key); }
    const kv = this.kv(); if (!kv) return;
    const e = this.entries.get(key); if (!e) return;
    const files: DraftFile[] = e.items.filter((x) => x.status === "done" && x.id && !x.leaving).map((x) => ({ id: x.id!, name: x.name, mime: x.mime, size: x.size }));
    writeDraft(kv, key, { text: e.text, files });
  }
  private schedule(key: string) {
    const tm = this.timers.get(key);
    if (tm) clearTimeout(tm);
    this.timers.set(key, setTimeout(() => this.persist(key), TEXT_DEBOUNCE_MS));
  }
  /** Writes every pending text change now (page hidden / unloading). */
  flush() { for (const k of [...this.timers.keys()]) this.persist(k); }

  // ---- text ----
  setText(key: string, v: string | ((cur: string) => string)) {
    const e = this.get(key);
    const text = typeof v === "function" ? v(e.text) : v;
    if (text === e.text) return;
    this.set(key, { ...e, text });
    this.schedule(key);
  }

  // ---- files ----
  private start(it: PendingFile) {
    const deps = this.deps;
    if (!deps || !it.file) return;
    const key = this.owner.get(it.key);
    if (!key) return;
    const ctrl = new AbortController();
    this.ctrls.set(it.key, ctrl);
    let last = 0;
    deps.client.uploadFile({ data: it.file, name: it.name, mime: it.mime || undefined, size: it.size }, {
      sessionId: sessionOfKey(key) ?? undefined,
      signal: ctrl.signal,
      onContentCheck: (warning) => { this.patch(it.key, { warning: warning ?? undefined }); },
      onProgress: (sent, total, info) => {
        const p = total ? sent / total : 1;
        const fl = info?.inFlight && total ? [info.inFlight[0] / total, info.inFlight[1] / total] as [number, number] : undefined;
        // Throttle re-renders to ~1% steps, but always show the first non-zero value so the ring turns
        // determinate after the first (256 KiB) chunk even on big files. 1 = every byte sent: "Finishing…".
        // A new chunk on the wire always re-renders (the ring animates toward it).
        if ((last === 0 && p > 0) || p - last >= 0.01 || p >= 1 || fl) { last = p; this.patch(it.key, { progress: p, inFlight: fl }); }
      },
    }).then((info) => {
      this.ctrls.delete(it.key);
      if (ctrl.signal.aborted) return;
      // Lands in whichever draft owns the item now (it may have moved with rebindDraft), even if no composer shows it.
      const k = this.patch(it.key, { status: "done", progress: 1, id: info.id, mime: info.mime || it.mime, size: info.size ?? it.size });
      if (k) this.persist(k);
    }, (e: unknown) => {
      this.ctrls.delete(it.key);
      if (ctrl.signal.aborted) return;
      const t = (this.deps ?? deps).t;
      const offline = typeof navigator !== "undefined" && !navigator.onLine;
      const empty = (e as { code?: unknown } | null)?.code === "empty_file";
      const error = empty ? emptyFileMessage(it.name) : offline ? t("offlineRetry") : errorMessage(e) || t("uploadFailed");
      this.patch(it.key, { status: "error", error });
      (this.deps ?? deps).toast(empty ? error : t("didntUpload", { name: truncateMiddle(it.name, 32), error }), "error");
    });
  }

  add(key: string, files: File[], opts?: { pasted?: boolean }) {
    const deps = this.deps;
    if (!files.length || !deps) return;
    const e = this.get(key);
    const live = e.items.filter((x) => !x.leaving).length;
    const { accepted, rejected } = acceptFiles(files, live, { maxBytes: MAX_FILE_BYTES });
    const msg = rejectionMessage(rejected, { maxBytes: formatBytes(MAX_FILE_BYTES) });
    if (msg) deps.toast(msg, "error");
    if (!accepted.length) return;
    const next = accepted.map<PendingFile>((file) => {
      const mime = inferMime(file.name, file.type);
      const name = opts?.pasted ? pastedName(file.name, mime) : file.name || deps.t("fileFallback");
      const k = `att${++seq}`;
      this.owner.set(k, key);
      return {
        key: k, file, name, mime, size: file.size, status: "uploading", progress: 0,
        thumb: thumbable(name, mime) && typeof URL !== "undefined" && typeof URL.createObjectURL === "function" ? URL.createObjectURL(file) : undefined,
      };
    });
    this.set(key, { ...e, items: [...e.items, ...next] });
    next.forEach((it) => this.start(it));
  }

  remove(itemKey: string) {
    this.ctrls.get(itemKey)?.abort();
    this.ctrls.delete(itemKey);
    const key = this.patch(itemKey, { leaving: true });
    if (!key) return;
    this.persist(key);
    setTimeout(() => {
      const k = this.owner.get(itemKey);
      this.owner.delete(itemKey);
      if (!k) return;
      const e = this.get(k);
      revoke(e.items.find((x) => x.key === itemKey)?.thumb);
      this.set(k, { ...e, items: e.items.filter((x) => x.key !== itemKey) });
    }, LEAVE_MS);
  }

  retry(itemKey: string) {
    const key = this.owner.get(itemKey);
    const it = key ? this.get(key).items.find((x) => x.key === itemKey) : undefined;
    if (!it || it.status !== "error") return;
    this.patch(itemKey, { status: "uploading", progress: 0, inFlight: undefined, error: undefined });
    this.start({ ...it, status: "uploading", progress: 0, inFlight: undefined, error: undefined });
  }

  /** After a send: empties the draft and its stored copy. Thumbnails stay alive (the user bubble shows them). */
  clear(key: string) {
    for (const it of this.get(key).items) { this.ctrls.get(it.key)?.abort(); this.ctrls.delete(it.key); this.owner.delete(it.key); }
    const tm = this.timers.get(key);
    if (tm) { clearTimeout(tm); this.timers.delete(key); }
    this.set(key, EMPTY);
    const kv = this.kv(); if (kv) removeDraft(kv, key);
  }

  /**
   * A new chat got its session id: its draft (text typed meanwhile, chips, running uploads) moves to the new key.
   * A non-empty target keeps its text; files from both are kept.
   */
  rebind(from: string, to: string) {
    if (from === to) return;
    const src = this.get(from), dst = this.get(to);
    if (src === EMPTY) return;
    for (const it of src.items) this.owner.set(it.key, to);
    this.set(to, dst === EMPTY ? src : { text: dst.text.trim() ? dst.text : src.text, items: [...dst.items, ...src.items] });
    const tm = this.timers.get(from);
    if (tm) { clearTimeout(tm); this.timers.delete(from); }
    this.set(from, EMPTY);
    const kv = this.kv(); if (kv) removeDraft(kv, from);
    this.persist(to);
  }

  /** Restored image chips get a thumbnail from the server (fail-soft: the kind icon stays). A file deleted meanwhile drops out. */
  loadThumbs(key: string) {
    const deps = this.deps; if (!deps) return;
    if (typeof URL === "undefined" || typeof URL.createObjectURL !== "function") return;
    for (const it of this.get(key).items) {
      if (it.thumb || !it.id || it.file || this.thumbsAsked.has(it.key) || !thumbable(it.name, it.mime)) continue;
      this.thumbsAsked.add(it.key);
      deps.client.fetchFile(it.id, { thumb: true })
        .then((r) => r.blob())
        .then((b) => { if (this.owner.has(it.key)) this.patch(it.key, { thumb: URL.createObjectURL(b) }); }, (e: unknown) => {
          if ((e as { code?: string } | null)?.code !== "not_found") return;
          const k = this.owner.get(it.key); if (!k) return;
          this.owner.delete(it.key);
          const cur = this.get(k);
          this.set(k, { ...cur, items: cur.items.filter((x) => x.key !== it.key) });
          this.persist(k);
        });
    }
  }

  /** Sign-out: stop every upload, free every thumbnail, forget every draft in memory. */
  reset() {
    this.ctrls.forEach((c) => c.abort());
    this.ctrls.clear();
    this.timers.forEach((tm) => clearTimeout(tm));
    this.timers.clear();
    for (const e of this.entries.values()) for (const it of e.items) revoke(it.thumb);
    this.entries.clear();
    this.owner.clear();
    this.thumbsAsked.clear();
    this.emit();
  }
}

const store = new DraftStore();

/** Moves the live and stored draft from one chat key to another (new chat → its session). */
export const rebindDraft = (fromKey: string, toKey: string) => store.rebind(fromKey, toKey);
/** Puts text into a chat's draft (deep-link prefill). */
export const setDraftText = (key: string, text: string) => store.setText(key, text);
/** Sign-out: aborts uploads, revokes thumbnails, empties every draft in memory. */
export const resetDraftStore = () => store.reset();

/** The composer's view of one chat's draft. A key change simply shows that chat's own draft. */
export function useDraft(key: string, deps: DraftDeps) {
  store.deps = deps; // latest client/toast/t for uploads and toasts, also after this composer unmounts
  const entry = useSyncExternalStore(store.subscribe, () => store.get(key), () => store.get(key));
  useEffect(() => store.loadThumbs(key), [key, entry.items.length]);
  return useMemo(() => ({
    text: entry.text,
    items: entry.items,
    visible: entry.items.filter((x) => !x.leaving),
    setText: (v: string | ((cur: string) => string)) => store.setText(key, v),
    add: (files: File[], opts?: { pasted?: boolean }) => store.add(key, files, opts),
    remove: (itemKey: string) => store.remove(itemKey),
    retry: (itemKey: string) => store.retry(itemKey),
    clear: () => store.clear(key),
  }), [entry, key]);
}
