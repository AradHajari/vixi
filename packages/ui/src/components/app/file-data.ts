"use client";
// File data for the UI (docs/FILES.md §5): bearer-authenticated blob URLs with a small cache (useFileUrl), thumbnails
// that never fall back to a big file and are fetched lazily with a concurrency cap, file meta, MEDIA:/path resolves and
// downloads that use the host's save dialog in the installed apps.
import { useEffect, useState, type RefObject } from "react";
import type { FileInfo, HermesClient } from "@hermes/client";
import { errorMessage } from "../../lib/hermes";
import { getHost } from "../../platform/host";
import { useApp } from "./app-root";
import { RETRY_AFTER_MS, codeOf, shouldLoad } from "./files-page-logic";

// ---------------------------------------------------------------- blob URL cache

interface Entry {
  url: string | null;
  error: string | null;
  /** HTTP status of the failure (404 = deleted / no thumbnail). */
  status: number;
  /** A settled miss that must not be retried on every render (no thumbnail for this file). */
  final: boolean;
  /** A transient failure (5xx, network) is not asked again before this time (ms epoch). */
  retryAt: number;
  promise: Promise<void> | null;
  subs: Set<() => void>;
}
const MAX_URLS = 160;

const cache = new Map<string, Entry>();

function touch(key: string, e: Entry) {
  cache.delete(key);
  cache.set(key, e);
  if (cache.size <= MAX_URLS) return;
  for (const [k, v] of cache) {
    if (cache.size <= MAX_URLS) break;
    if (v.subs.size || !v.url) continue; // never revoke a URL someone is showing
    URL.revokeObjectURL(v.url);
    cache.delete(k);
  }
}

/** Thumbnails cost the instance real work (first-page renders, LibreOffice): at most this many requests at once. */
const THUMB_CONCURRENCY = 6;
let thumbsActive = 0;
const thumbQueue: Array<() => void> = [];
async function gated<T>(fn: () => Promise<T>): Promise<T> {
  if (thumbsActive >= THUMB_CONCURRENCY) await new Promise<void>((r) => thumbQueue.push(r));
  thumbsActive++;
  try { return await fn(); } finally { thumbsActive--; thumbQueue.shift()?.(); }
}

const statusOf = (e: unknown) => (e && typeof e === "object" && "status" in e ? Number((e as { status: unknown }).status) || 0 : 0);

async function blobUrl(client: HermesClient, id: string, thumb: boolean, allowFull: boolean, width = 0): Promise<string> {
  if (width) {
    // A cached rendition at the width the box needs; a file without one (SVG, an older instance) shows as it is.
    try { return await gated(async () => URL.createObjectURL(await (await client.fetchFile(id, { width })).blob())); }
    catch (e) { if (allowFull && statusOf(e) === 404) return blobUrl(client, id, false, false); throw e; }
  }
  if (!thumb) return URL.createObjectURL(await (await client.fetchFile(id)).blob());
  try {
    return await gated(async () => URL.createObjectURL(await (await client.fetchFile(id, { thumb: true })).blob()));
  } catch (e) {
    // No thumbnail yet/ever: images may show the file itself; never pull a whole PDF or video into an <img>.
    if (allowFull && statusOf(e) === 404) return blobUrl(client, id, false, false);
    throw e;
  }
}

function load(client: HermesClient, id: string, thumb: boolean, allowFull: boolean, width = 0): Entry {
  const key = `${id}${width ? `#w${width}` : thumb ? "#thumb" : ""}`;
  let e = cache.get(key);
  if (!e || shouldLoad(e, Date.now())) {
    const entry: Entry = e ?? { url: null, error: null, status: 0, final: false, retryAt: 0, promise: null, subs: new Set() };
    entry.error = null;
    entry.promise = blobUrl(client, id, thumb, allowFull, width).then(
      (url) => { entry.url = url; },
      (err) => {
        entry.status = statusOf(err);
        entry.error = thumb && entry.status === 404 ? "no_thumbnail" : errorMessage(err);
        entry.final = thumb && entry.status === 404; // a miss is cached: tiles don't ask again on every render
        entry.retryAt = entry.final ? 0 : Date.now() + RETRY_AFTER_MS; // anything else: back off, then ask once more
      },
    ).finally(() => { entry.promise = null; entry.subs.forEach((f) => f()); });
    e = entry;
  }
  touch(key, e);
  return e;
}

export interface FileUrlState { url: string | null; error: string | null; status: number; loading: boolean }

/**
 * A blob: URL for a stored file (fetched once with the bearer, cached per id). `thumb`: the 512 px thumbnail; with
 * `allowFull` (images) a missing thumbnail falls back to the file itself. An empty id loads nothing (lazy tiles).
 */
export function useFileUrl(id: string, opts: { thumb?: boolean; allowFull?: boolean; width?: number } = {}): FileUrlState {
  const { client } = useApp();
  const thumb = !!opts.thumb;
  const [, bump] = useState(0);
  const entry = id ? load(client, id, thumb || !!opts.width, thumb || opts.width ? opts.allowFull ?? true : false, opts.width ?? 0) : null;
  useEffect(() => {
    if (!entry) return;
    const f = () => bump((n) => n + 1);
    entry.subs.add(f);
    if (!entry.promise) f(); // settled between render and subscribe
    // After the back-off a failed file is asked for again (nothing else would re-render the tile).
    const retry = entry.error && !entry.final ? setTimeout(f, Math.max(0, entry.retryAt - Date.now()) + 50) : null;
    return () => { entry.subs.delete(f); if (retry) clearTimeout(retry); };
  }, [entry]);
  if (!entry) return { url: null, error: null, status: 0, loading: false };
  return { url: entry.url, error: entry.error, status: entry.status, loading: !entry.url && !entry.error };
}

/** True once `ref` is within `rootMargin` of the viewport (stays true). No IntersectionObserver: true at once. */
export function useNearViewport(ref: RefObject<Element | null>, rootMargin = "400px", enabled = true): boolean {
  const [near, setNear] = useState(false);
  useEffect(() => {
    if (!enabled || near) return;
    const el = ref.current;
    if (!el || typeof IntersectionObserver === "undefined") { setNear(true); return; }
    const io = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) { setNear(true); io.disconnect(); } }, { rootMargin });
    io.observe(el);
    return () => io.disconnect();
  }, [ref, rootMargin, enabled, near]);
  return near;
}

// ---------------------------------------------------------------- meta + resolve

const metaCache = new Map<string, Promise<FileInfo>>();
const forgetSubs = new Set<(id: string) => void>();

/**
 * A file was deleted or restored here: drop what this session knows about it (its meta, blob URL and thumbnail) and tell
 * the cards and previews showing it, which ask the instance again (a deleted file is then a calm "File deleted").
 */
export function forgetFile(id: string): void {
  metaCache.delete(id);
  for (const key of [id, `${id}#thumb`]) {
    const e = cache.get(key);
    if (!e) continue;
    cache.delete(key);
    if (e.url && !e.subs.size) URL.revokeObjectURL(e.url);
    e.subs.forEach((f) => f()); // re-render: the next render loads a fresh entry
  }
  forgetSubs.forEach((f) => f(id));
}
/** FileInfo for an id (cached) plus whether it is gone (404: deleted). */
export function useFileMetaState(id: string | null | undefined): { info: FileInfo | null; missing: boolean } {
  const { client } = useApp();
  const [state, setState] = useState<{ info: FileInfo | null; missing: boolean }>({ info: null, missing: false });
  const [version, setVersion] = useState(0);
  useEffect(() => {
    if (!id) return;
    const f = (gone: string) => { if (gone === id) setVersion((n) => n + 1); };
    forgetSubs.add(f);
    return () => { forgetSubs.delete(f); };
  }, [id]);
  useEffect(() => {
    if (!id) return;
    let p = metaCache.get(id);
    if (!p) { p = client.fileMeta(id); metaCache.set(id, p); p.catch(() => metaCache.delete(id)); }
    let live = true;
    p.then((info) => live && setState({ info, missing: false }), (e) => live && setState({ info: null, missing: statusOf(e) === 404 }));
    return () => { live = false; };
  }, [client, id, version]);
  return state;
}
/** FileInfo for an id (cached), e.g. for an image's width/height before it loads. */
export function useFileMeta(id: string | null | undefined): FileInfo | null {
  return useFileMetaState(id).info;
}

const resolveCache = new Map<string, Promise<FileInfo>>();
/**
 * Registers an upstream `MEDIA:/path` file (client.resolveFile) once per path. A file the agent is still writing (not on
 * disk yet, or 0 bytes: 404 / 400 `empty_file`) is `pending`: asked again every 3 s for a minute, then it is an error.
 */
export function useResolvedFile(path: string | null): { info: FileInfo | null; error: string | null; pending: boolean } {
  const { client } = useApp();
  const [state, setState] = useState<{ info: FileInfo | null; error: string | null; pending: boolean }>({ info: null, error: null, pending: false });
  useEffect(() => {
    if (!path) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const started = Date.now();
    const ask = () => {
      let p = resolveCache.get(path);
      if (!p) { p = client.resolveFile(path); resolveCache.set(path, p); p.catch(() => resolveCache.delete(path)); }
      p.then((info) => live && setState({ info, error: null, pending: false }), (e: unknown) => {
        if (!live) return;
        const st = statusOf(e), code = codeOf(e);
        const writing = (st === 404 || code === "empty_file") && Date.now() - started < 60_000;
        setState({ info: null, error: errorMessage(e), pending: writing });
        if (writing) timer = setTimeout(ask, 3000);
      });
    };
    ask();
    return () => { live = false; clearTimeout(timer); };
  }, [client, path]);
  return state;
}

// ---------------------------------------------------------------- download

/** Downloads a stored file with the bearer (or a plain URL) under its own name. */
export async function downloadFile(client: HermesClient, f: { id?: string; url?: string; name: string }): Promise<void> {
  let href = f.url ?? "";
  let revoke = false;
  const save = getHost().saveFile; // installed apps: the OS save dialog / Files app (a webview cannot download)
  if (save) {
    const blob = f.id ? await (await client.fetchFile(f.id, { download: true })).blob() : await (await fetch(href)).blob();
    await save(f.name || "file", blob);
    return;
  }
  if (f.id) {
    const res = await client.fetchFile(f.id, { download: true });
    href = URL.createObjectURL(await res.blob());
    revoke = true;
  }
  if (!href) return;
  const a = document.createElement("a");
  a.href = href;
  a.download = f.name || "file";
  a.rel = "noopener";
  document.body.appendChild(a);
  a.click();
  a.remove();
  if (revoke) setTimeout(() => URL.revokeObjectURL(href), 30_000);
}
