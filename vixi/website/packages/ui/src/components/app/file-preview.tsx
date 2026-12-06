"use client";
// One in-app preview for every file (docs/FILES.md §5): images, PDFs and Office files as pages (PDF.js on the
// instance's `/preview`), text/code/Markdown, audio and video, and a Download fallback for the rest. Never a new tab:
// webviews (Capacitor, Tauri) block blob tabs, and browsers only download Office files.
import { lazy, Suspense, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { fileKindOf, fileMediaPath, formatBytes, type FileKind } from "@hermes/client";
import { errorMessage } from "../../lib/hermes";
import { useBackClose } from "../../lib/back-stack";
import { useRouter } from "../../platform/router";
import { useT } from "../i18n/provider";
import { useApp } from "./app-root";
import { downloadFile, useFileUrl } from "./file-data";
import { DownloadGlyph, FileThumb, useKindLabel } from "./file-thumb";
import { Icon } from "./icons";
import { MAX_TEXT_BYTES, codeOf, locatePreview, prettyJson, previewBody, previewKey, statusOf, tooBig } from "./files-page-logic";
import { PdfViewer, ZOOM_MAX, ZOOM_MIN, type PdfFailure } from "./viewer/pdf-viewer";
import { loadPosition, stepZoom } from "./viewer/layout";
import { ZIP_TAIL, listZip, type ZipList } from "./viewer/zip-list";
import { openPdfSource, type FetchRange, type PdfSource } from "./viewer/pdf-source";
import { ImageViewer } from "./viewer/image-viewer";
import { VideoViewer } from "./viewer/video-viewer";
import { EpubViewer } from "./viewer/epub-viewer";
import { PagedText } from "./viewer/paged-text";
import "./markdown.css";
import "./viewer/reader.css"; // the viewer's Soft overrides

// Markdown imports the file cards, which open this overlay: load it lazily to keep the module graph acyclic.
const Markdown = lazy(async () => ({ default: (await import("./markdown")).Markdown }));

export interface PreviewItem {
  /** Stored file id (fetched with the bearer). */
  id?: string;
  /** A ready URL (blob:/data:/https image in chat markdown) when there is no id, or to show it without refetching. */
  src?: string;
  name: string;
  mime?: string;
  size?: number;
  kind?: FileKind;
  sessionId?: string | null;
  /** Open a PDF or document at this 1-based page (a page citation in an answer). */
  page?: number;
}

const reducedMotion = () => typeof matchMedia !== "undefined" && matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * The overlay shell shared by every preview: fades/scales in, Esc closes, `onKey` for other keys, body scroll lock,
 * focus moves to the close button and returns to where it was.
 */
export function useOverlay(onClose: () => void, onKey?: (e: KeyboardEvent) => void) {
  const [shown, setShown] = useState(false);
  const [closing, setClosing] = useState(false);
  const closeRef = useRef<HTMLButtonElement>(null);
  const rootRef = useRef<HTMLElement | null>(null);
  const keyRef = useRef(onKey);
  keyRef.current = onKey;
  const closeCb = useRef(onClose);
  closeCb.current = onClose;
  // Stable for the overlay's life: callers pass inline callbacks, and re-running the effect below on every render would
  // steal focus back to the close button and toggle the scroll lock while the user reads.
  const close = useCallback(() => {
    setClosing(true);
    setTimeout(() => closeCb.current(), reducedMotion() ? 0 : 180);
  }, []);
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    const raf = requestAnimationFrame(() => setShown(true));
    closeRef.current?.focus({ preventScroll: true });
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(); return; }
      if (e.key === "Tab") trapTab(e, rootRef.current);
      keyRef.current?.(e);
    };
    window.addEventListener("keydown", key, true);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("keydown", key, true);
      document.body.style.overflow = overflow;
      prev?.focus?.({ preventScroll: true });
    };
  }, [close]);
  // Back (phone button, browser, Esc on a stack) closes the preview, not the page behind it.
  useBackClose(true, close);
  return { open: shown && !closing, close, closeRef, rootRef };
}

/** Tab stays inside the dialog: from the last control to the first, and back. */
function trapTab(e: KeyboardEvent, root: HTMLElement | null) {
  if (!root) return;
  const items = [...root.querySelectorAll<HTMLElement>('button:not([disabled]), [href], input:not([disabled]), select, textarea, [tabindex]:not([tabindex="-1"])')].filter((el) => el.offsetParent !== null || el === document.activeElement);
  if (!items.length) return;
  const first = items[0]!, last = items[items.length - 1]!, at = document.activeElement as HTMLElement | null;
  if (!at || !root.contains(at)) { e.preventDefault(); first.focus(); }
  else if (e.shiftKey && at === first) { e.preventDefault(); last.focus(); }
  else if (!e.shiftKey && at === last) { e.preventDefault(); first.focus(); }
}

function Btn({ label, title, onClick, children, disabled, refEl }: { label: string; title?: string; onClick: () => void; children: ReactNode; disabled?: boolean; refEl?: React.Ref<HTMLButtonElement> }) {
  return (
    <button ref={refEl} type="button" className="files-viewer-btn" onClick={onClick} aria-label={label} title={title ?? label} disabled={disabled}>{children}</button>
  );
}
const Svg = ({ d, className = "size-[18px]" }: { d: string; className?: string }) => (
  <svg viewBox="0 0 24 24" className={className} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d={d} /></svg>
);

/** A sideways flick of one finger, as far as the walk through the files cares: quick, mostly level, and long enough. */
const SWIPE = { min: 56, ms: 700 };

/** Whether something under the finger scrolls sideways and still has room that way (then the flick is a scroll, not a step). */
function scrollsSideways(from: EventTarget | null, root: HTMLElement | null, dx: number): boolean {
  for (let el = from as HTMLElement | null; el && el !== root; el = el.parentElement) {
    if (el.scrollWidth <= el.clientWidth + 1) continue;
    const ox = getComputedStyle(el).overflowX;
    if (ox !== "auto" && ox !== "scroll") continue;
    const at = Math.abs(el.scrollLeft), max = el.scrollWidth - el.clientWidth;
    const rtl = getComputedStyle(el).direction === "rtl";
    // A finger moving towards the start edge asks for content further on.
    if ((dx < 0) !== rtl ? at < max - 1 : at > 1) return true;
  }
  return false;
}

/**
 * Full-screen preview of `items[index]`; ←/→, the side arrows and a sideways swipe walk the list. `openChat`: show
 * "Open chat" for files that belong to a chat (the Files page, where the chat is not on screen). `onDelete`: the list's
 * own delete (it owns the Undo); the preview stays open on the file that takes the place. `onClose` gets the file last
 * shown, so the list can put the focus there.
 */
export function FilePreview({ items, index: start = 0, onClose, openChat = false, onDelete }: { items: PreviewItem[]; index?: number; onClose: (last?: PreviewItem) => void; openChat?: boolean; onDelete?: (item: PreviewItem) => void }) {
  const { client, toast } = useApp();
  const t = useT("app.files");
  const tp = useT("app.files.preview");
  const tf = useT("app.filesPage");
  const tc = useT("app.common");
  const router = useRouter();
  // The open file is tracked by its identity, not its position: the list behind it refreshes while the overlay is open
  // (a new file lands at the top) and the position would then point at a different file.
  const [openKey, setOpenKey] = useState(() => previewKey(items[Math.min(Math.max(0, start), Math.max(0, items.length - 1))]));
  const hint = useRef(start);
  const index = locatePreview(items, openKey, hint.current);
  if (index >= 0) hint.current = index;
  const many = items.length > 1;
  const step = useCallback((d: number) => {
    const next = (index + d + items.length) % items.length;
    hint.current = next;
    setOpenKey(previewKey(items[next]));
  }, [items, index]);
  const [zoom, setZoom] = useState(1);
  const [page, setPage] = useState<{ n: number; total: number } | null>(null);
  const item = index >= 0 ? items[index] : undefined;
  const kind = item ? item.kind ?? fileKindOf(item.name, item.mime) : "other";
  const body = item ? (item.src && !item.id ? "image" : previewBody(kind, item.name, item.size)) : "fallback";
  const zoomBy = useCallback((f: number) => setZoom((z) => stepZoom(z, f)), []);
  const shown = useRef(item);
  if (item) shown.current = item;
  const canDelete = !!onDelete && !!item?.id;
  // Delete moves on to the file that takes the place (the one before, at the end); the last file closes the preview.
  const remove = () => {
    if (!item || !canDelete) return;
    const heir = items[index + 1] ?? items[index - 1];
    if (heir) { hint.current = Math.min(index, items.length - 2); setOpenKey(previewKey(heir)); }
    onDelete!(item);
  };

  const { open, close, closeRef, rootRef } = useOverlay(() => onClose(shown.current), (e) => {
    const typing = (e.target as HTMLElement | null)?.closest?.("input, textarea, [contenteditable=true]");
    if (typing) return;
    const rtl = document.dir === "rtl";
    if (many && e.key === "ArrowRight") { e.preventDefault(); step(rtl ? -1 : 1); }
    else if (many && e.key === "ArrowLeft") { e.preventDefault(); step(rtl ? 1 : -1); }
    else if (canDelete && (e.key === "Delete" || e.key === "Backspace") && !e.metaKey && !e.ctrlKey && !e.altKey) { e.preventDefault(); remove(); }
    else if (body === "pdf" && (e.metaKey || e.ctrlKey) && (e.key === "=" || e.key === "+")) { e.preventDefault(); zoomBy(1.25); }
    else if (body === "pdf" && (e.metaKey || e.ctrlKey) && e.key === "-") { e.preventDefault(); zoomBy(0.8); }
    else if (body === "pdf" && (e.metaKey || e.ctrlKey) && e.key === "0") { e.preventDefault(); setZoom(1); }
  });
  // A new file starts fitted, without a stale page count.
  useEffect(() => { setZoom(loadPosition(openKey)?.zoom ?? 1); setPage(null); }, [openKey]);
  // The file is gone from the list (deleted, or filtered out): close, which also frees the scroll lock.
  const gone = index < 0;
  useEffect(() => { if (gone) onClose(); }, [gone]); // eslint-disable-line react-hooks/exhaustive-deps

  // One finger, a quick level flick: next or previous. Two fingers (a pinch) and anything that scrolls sideways are left alone.
  const touch = useRef<{ x: number; y: number; at: number; target: EventTarget | null } | null>(null);
  const onTouchStart = (e: React.TouchEvent) => {
    const p = e.touches[0];
    touch.current = many && e.touches.length === 1 && p ? { x: p.clientX, y: p.clientY, at: e.timeStamp, target: e.target } : null;
  };
  const onTouchMove = (e: React.TouchEvent) => { if (e.touches.length > 1) touch.current = null; };
  const onTouchEnd = (e: React.TouchEvent) => {
    const from = touch.current, p = e.changedTouches[0];
    touch.current = null;
    if (!from || !p) return;
    const dx = p.clientX - from.x, dy = p.clientY - from.y;
    if (Math.abs(dx) < SWIPE.min || Math.abs(dx) < 2 * Math.abs(dy) || e.timeStamp - from.at > SWIPE.ms) return;
    if ((from.target as HTMLElement | null)?.closest?.("input, textarea, video, audio, [contenteditable=true], .files-viewer-bar")) return;
    if (scrollsSideways(from.target, rootRef.current, dx)) return;
    step((dx < 0) !== (document.dir === "rtl") ? 1 : -1);
  };

  if (typeof document === "undefined" || !item) return null;
  const save = async () => {
    try { await downloadFile(client, { id: item.id, url: item.id ? undefined : item.src, name: item.name || t("image") }); }
    catch (e) { toast(errorMessage(e), "error"); }
  };
  const chat = openChat && item.sessionId ? item.sessionId : null;
  const [backKey, onKey] = document.dir === "rtl" ? ["→", "←"] : ["←", "→"];
  return createPortal(
    <div
      ref={rootRef as React.Ref<HTMLDivElement>} className="files-viewer files-preview" data-open={open || undefined} data-body={body} role="dialog" aria-modal="true" aria-label={item.name || t("image")} onClick={close}
      onTouchStart={onTouchStart} onTouchMove={onTouchMove} onTouchEnd={onTouchEnd} onTouchCancel={() => { touch.current = null; }}
    >
      <div className="files-viewer-bar" onClick={(e) => e.stopPropagation()}>
        <span className="files-viewer-title">
          <span className="files-viewer-name">{item.name}</span>
          {body === "pdf" && page && <span className="files-viewer-count">{tp("page", { n: page.n, total: page.total })}</span>}
          {many && <span className="files-viewer-count" aria-live="polite">{tp("reader.hit", { i: index + 1, n: items.length })}</span>}
        </span>
        <span className="flex shrink-0 items-center gap-1">
          {body === "pdf" && page && (
            <span className="files-preview-zoom max-sm:!hidden">
              <Btn label={tp("zoomOut")} onClick={() => zoomBy(0.8)} disabled={zoom <= ZOOM_MIN}><Svg d="M5 12h14" /></Btn>
              <button type="button" className="files-preview-fit" onClick={() => setZoom(1)} title={tp("fit")}>{Math.round(zoom * 100)}%</button>
              <Btn label={tp("zoomIn")} onClick={() => zoomBy(1.25)} disabled={zoom >= ZOOM_MAX}><Svg d="M12 5v14M5 12h14" /></Btn>
            </span>
          )}
          {chat && (
            <button type="button" className="files-preview-chat" onClick={() => { onClose(); router.push(`/app?s=${encodeURIComponent(chat)}`); }}>{tp("openChat")}</button>
          )}
          {(item.id || item.src) && <Btn label={t("download", { name: item.name })} title={t("downloadTitle")} onClick={save}><DownloadGlyph className="size-[18px]" /></Btn>}
          {canDelete && (
            <button type="button" className="files-viewer-btn files-preview-delete" onClick={remove} aria-label={tf("delete")} title={`${tf("delete")} (⌫)`} aria-keyshortcuts="Delete" data-testid="preview-delete"><Icon name="trash" className="size-[18px]" /></button>
          )}
          <Btn refEl={closeRef} label={tc("close")} title={t("closeTitle")} onClick={close}><Svg d="M6 6l12 12M18 6L6 18" /></Btn>
        </span>
      </div>
      <PreviewBody key={openKey} item={item} kind={kind} body={body} zoom={zoom} onZoom={zoomBy} onPage={setPage} onDownload={save} goto={item.page ? { page: item.page, nonce: 1 } : undefined} />
      {many && (
        <>
          <button type="button" className="files-viewer-nav" data-side="left" aria-label={tp("previousFile")} title={`${tp("previousFile")} (${backKey})`} onClick={(e) => { e.stopPropagation(); step(-1); }}>
            <Svg d="M14.5 6l-6 6 6 6" className="size-5" />
          </button>
          <button type="button" className="files-viewer-nav" data-side="right" aria-label={tp("nextFile")} title={`${tp("nextFile")} (${onKey})`} onClick={(e) => { e.stopPropagation(); step(1); }}>
            <Svg d="M9.5 6l6 6-6 6" className="size-5" />
          </button>
        </>
      )}
    </div>,
    document.body,
  );
}

type BodyProps = { item: PreviewItem; kind: FileKind; body: ReturnType<typeof previewBody>; zoom: number; onZoom: (f: number) => void; onPage: (p: { n: number; total: number } | null) => void; onDownload: () => void; goto?: { page: number; nonce: number } };

function PreviewBody({ item, kind, body, zoom, onZoom, onPage, onDownload, goto }: BodyProps) {
  if (body === "image") return <ImageBody item={item} />;
  if (!item.id) return <Fallback item={item} kind={kind} onDownload={onDownload} />;
  if (body === "pdf") return <DocBody item={item} kind={kind} zoom={zoom} onZoom={onZoom} onPage={onPage} onDownload={onDownload} goto={goto} />;
  if (body === "text" || body === "markdown" || body === "html") return <TextBody item={item} kind={kind} markdown={body === "markdown"} html={body === "html"} onDownload={onDownload} />;
  if (body === "audio" || body === "video") return <MediaBody item={item} kind={kind} video={body === "video"} onDownload={onDownload} />;
  if (body === "epub") return <EpubBody item={item} kind={kind} onDownload={onDownload} />;
  if (body === "archive") return <ArchiveBody item={item} kind={kind} onDownload={onDownload} />;
  return <Fallback item={item} kind={kind} why={tooBig(kind, item.name, item.size) ? "big" : "none"} onDownload={onDownload} />;
}

/** Why a fetch of the file failed: a deleted file (404 `not_found`) is not "no preview for this kind of file". */
function failureWhy(e: unknown, notFound: "none" | "failed"): Why {
  const s = statusOf(e);
  if (codeOf(e) === "no_preview") return "none";
  if (s === 404) return codeOf(e) === "not_found" ? "deleted" : notFound;
  return "failed";
}

function ImageBody({ item }: { item: PreviewItem }) {
  return <ImageViewer id={item.id} src={item.src} name={item.name} fallback={(why) => <Fallback item={item} kind="image" why={why} />} />;
}

export type Why = "none" | "deleted" | "big" | PdfFailure;
export type DocState = { k: "loading"; slow: boolean; stuck?: boolean } | { k: "ready"; source: PdfSource } | { k: "fallback"; why: Why };

/**
 * The PDF bytes of a stored file (the file itself, or the Office file the instance converted), by ranges. Shared by the
 * full-screen preview and the inline reader in chat. `slow`: still loading after 1.2 s ("Preparing…").
 */
export function usePdfSource(item: { id?: string; kind?: FileKind; size?: number }, enabled = true): { state: DocState; retry: () => void; fail: (why: Why) => void } {
  const { client } = useApp();
  const [state, setState] = useState<DocState>({ k: "loading", slow: false });
  const [tries, setTries] = useState(0);
  useEffect(() => {
    if (!enabled || !item.id) return;
    setState({ k: "loading", slow: false });
    const ctrl = new AbortController();
    const slow = setTimeout(() => setState((s) => (s.k === "loading" ? { k: "loading", slow: true } : s)), 1200);
    // Still nothing after 15 s: say so and offer Retry (the range reads keep trying in the background meanwhile).
    const stuck = setTimeout(() => setState((s) => (s.k === "loading" ? { k: "loading", slow: true, stuck: true } : s)), 15_000);
    (async () => {
      // A long LibreOffice run can outlast the edge's timeout (502/504): the instance keeps converting, so ask again.
      const fetchRange: FetchRange = async (b, e, signal) => {
        for (let attempt = 0; ; attempt++) {
          try {
            const res = await client.fetchFile(item.id!, { preview: true, signal, headers: b == null ? undefined : { range: `bytes=${b}-${(e ?? 0) - 1}` } });
            return { status: res.status, contentRange: res.headers.get("content-range"), bytes: new Uint8Array(await res.arrayBuffer()) };
          } catch (err) {
            if (signal.aborted) throw err;
            const s = statusOf(err);
            if ((s === 0 || s === 502 || s === 503 || s === 504) && attempt < 2) continue;
            throw err;
          }
        }
      };
      try {
        const source = await openPdfSource(fetchRange, ctrl.signal, item.kind === "pdf" ? item.size : undefined);
        if (!ctrl.signal.aborted) setState({ k: "ready", source });
      } catch (e) {
        if (!ctrl.signal.aborted) setState({ k: "fallback", why: failureWhy(e, "none") });
      }
    })();
    return () => { ctrl.abort(); clearTimeout(slow); clearTimeout(stuck); };
  }, [client, item.id, item.kind, item.size, tries, enabled]);
  // Back online: whatever was waiting or failed asks again at once.
  useEffect(() => {
    if (!enabled) return;
    const on = () => setState((s) => { if (s.k !== "ready") setTries((n) => n + 1); return s; });
    window.addEventListener("online", on);
    return () => window.removeEventListener("online", on);
  }, [enabled]);
  return { state, retry: () => setTries((n) => n + 1), fail: (why) => setState({ k: "fallback", why }) };
}

/** "Preparing…", then "taking longer" with Retry, or "You're offline" (it loads by itself when the connection is back). */
export function LoadNote({ state, onRetry, className = "files-preview-note" }: { state: { slow: boolean; stuck?: boolean }; onRetry: () => void; className?: string }) {
  const tp = useT("app.files.preview");
  const tc = useT("app.common");
  const [online, setOnline] = useState(() => typeof navigator === "undefined" || navigator.onLine !== false);
  useEffect(() => {
    const up = () => setOnline(true), down = () => setOnline(false);
    window.addEventListener("online", up); window.addEventListener("offline", down);
    return () => { window.removeEventListener("online", up); window.removeEventListener("offline", down); };
  }, []);
  const offline = !online;
  if (!state.slow && !offline) return null;
  return (
    <>
      <p className={className} role="status">{offline ? tp("offline") : state.stuck ? tp("slow") : tp("preparing")}</p>
      {(state.stuck || offline) && <button type="button" className="files-preview-dl" onClick={onRetry}>{tc("retry")}</button>}
    </>
  );
}

/** PDFs and converted Office files. The first open of an Office file waits for the conversion (thumb + "Preparing"). */
function DocBody({ item, kind, zoom, onZoom, onPage, onDownload, goto }: { item: PreviewItem; kind: FileKind; zoom: number; onZoom: (f: number) => void; onPage: BodyProps["onPage"]; onDownload: () => void; goto?: { page: number; nonce: number } }) {
  const tp = useT("app.files.preview");
  const { state, retry, fail } = usePdfSource(item);
  const total = useRef(0);
  const setTries = retry;
  if (state.k === "fallback") return <Fallback item={item} kind={kind} why={state.why} onDownload={onDownload} onRetry={() => setTries()} />;
  if (state.k === "loading") {
    return (
      <div className="files-preview-center" onClick={(e) => e.stopPropagation()} aria-busy="true">
        <FileThumb id={item.id} name={item.name} mime={item.mime} kind={kind} className="files-preview-bigthumb" />
        <LoadNote state={state} onRetry={retry} />
      </div>
    );
  }
  return (
    <PdfViewer
      id={item.id!} source={state.source} zoom={zoom} onZoom={onZoom}
      onReady={(n) => { total.current = n; onPage({ n: 1, total: n }); }}
      onPage={(n) => total.current && onPage({ n, total: total.current })}
      onError={fail}
      pageLabel={(n) => tp("pageLabel", { n })}
      goto={goto}
    />
  );
}

function TextBody({ item, kind, markdown, html = false, onDownload }: { item: PreviewItem; kind: FileKind; markdown: boolean; html?: boolean; onDownload: () => void }) {
  const { client } = useApp();
  const tp = useT("app.files.preview");
  const [state, setState] = useState<{ text: string; truncated: boolean } | "loading" | "failed" | "deleted">("loading");
  useEffect(() => {
    const ctrl = new AbortController();
    const big = (item.size ?? 0) > MAX_TEXT_BYTES;
    client.fetchFile(item.id!, { signal: ctrl.signal, headers: big ? { range: `bytes=0-${MAX_TEXT_BYTES - 1}` } : undefined })
      .then((r) => r.arrayBuffer())
      .then((buf) => {
        const bytes = new Uint8Array(buf).subarray(0, MAX_TEXT_BYTES);
        setState({ text: new TextDecoder("utf-8", { fatal: false }).decode(bytes), truncated: big || buf.byteLength > MAX_TEXT_BYTES });
      }, (e) => { if (!ctrl.signal.aborted) setState(failureWhy(e, "failed") === "deleted" ? "deleted" : "failed"); });
    return () => ctrl.abort();
  }, [client, item.id, item.size]);
  if (state === "failed" || state === "deleted") return <Fallback item={item} kind={kind} why={state} onDownload={onDownload} />;
  if (state === "loading") return <span className="files-thumb-shimmer files-viewer-loading" />;
  if (html && !state.truncated) {
    // The page runs nothing: an empty sandbox (no scripts, forms, popups or same-origin access), the text as srcdoc.
    return <iframe className="files-preview-html" sandbox="" srcDoc={state.text} title={item.name} referrerPolicy="no-referrer" onClick={(e) => e.stopPropagation()} />;
  }
  const shown = /\.json$/i.test(item.name) && !state.truncated ? prettyJson(state.text) : state.text;
  return (
    <div className="files-preview-text" onClick={(e) => e.stopPropagation()}>
      {state.truncated && <p className="files-preview-trunc">{tp("truncated")}</p>}
      {markdown
        ? <Suspense fallback={<pre>{shown}</pre>}><div className="files-preview-md"><Markdown text={shown} document /></div></Suspense>
        : <PagedText text={shown} csv={/\.csv$/i.test(item.name) ? "," : /\.tsv$/i.test(item.name) ? "\t" : undefined} />}
    </div>
  );
}

function MediaBody({ item, kind, video, onDownload }: { item: PreviewItem; kind: FileKind; video: boolean; onDownload: () => void }) {
  const tc = useT("app.common");
  const tp = useT("app.files.preview");
  const [gone, setGone] = useState(false);
  if (video) {
    return gone
      ? <Fallback item={item} kind={kind} why="deleted" onDownload={onDownload} />
      : <VideoViewer id={item.id!} size={item.size} labels={{ play: tp("play"), retry: tc("retry"), loading: tc("loading") }} onDeleted={() => setGone(true)} />;
  }
  return <AudioBody item={item} kind={kind} onDownload={onDownload} />;
}

function AudioBody({ item, kind, onDownload }: { item: PreviewItem; kind: FileKind; onDownload: () => void }) {
  const { client } = useApp();
  // Streamed from a signed edge URL (an hour-long audiobook starts at once); the whole-file blob is the fallback.
  const [streamUrl, setStreamUrl] = useState<string | null | false>(null);
  useEffect(() => {
    let live = true;
    client.mediaUrl(fileMediaPath(item.id!)).then((u) => { if (live) setStreamUrl(u); }, () => { if (live) setStreamUrl(false); });
    return () => { live = false; };
  }, [client, item.id]);
  const blob = useFileUrl(streamUrl === false ? item.id! : "");
  const { error, status } = blob;
  const url = streamUrl || blob.url;
  const [broken, setBroken] = useState(false);
  if (error || (broken && streamUrl === false)) return <Fallback item={item} kind={kind} why={error ? (status === 404 ? "deleted" : "failed") : "none"} onDownload={onDownload} />;
  if (!url) return <span className="files-thumb-shimmer files-viewer-loading" />;
  return (
    <div className="files-preview-center" onClick={(e) => e.stopPropagation()}>
      <FileThumb id={item.id} name={item.name} mime={item.mime} kind={kind} className="files-preview-bigthumb" />
      <audio src={url} controls className="files-preview-audio" onError={() => { if (streamUrl) setStreamUrl(false); else setBroken(true); }} />
    </div>
  );
}

/** A zip's file list, read from the end of the archive (one small range request), never the whole file. */
function ArchiveBody({ item, kind, onDownload }: { item: PreviewItem; kind: FileKind; onDownload: () => void }) {
  const { client } = useApp();
  const tp = useT("app.files.preview");
  const [state, setState] = useState<ZipList | "loading" | "failed" | "deleted">("loading");
  useEffect(() => {
    const ctrl = new AbortController();
    const size = item.size ?? 0;
    const from = Math.max(0, size - ZIP_TAIL);
    client.fetchFile(item.id!, { signal: ctrl.signal, headers: size ? { range: `bytes=${from}-${size - 1}` } : undefined })
      .then((r) => r.arrayBuffer())
      .then((buf) => setState(listZip(new Uint8Array(buf)) ?? "failed"), (e) => { if (!ctrl.signal.aborted) setState(failureWhy(e, "failed") === "deleted" ? "deleted" : "failed"); });
    return () => ctrl.abort();
  }, [client, item.id, item.size]);
  if (state === "failed" || state === "deleted") return <Fallback item={item} kind={kind} why={state === "failed" ? "none" : state} onDownload={onDownload} />;
  if (state === "loading") return <span className="files-thumb-shimmer files-viewer-loading" />;
  return (
    <div className="files-preview-text files-preview-zip" onClick={(e) => e.stopPropagation()}>
      <p className="files-preview-trunc">{tp("zipCount", { n: state.total })}</p>
      <ul>
        {state.entries.map((e) => (
          <li key={e.name} data-dir={e.dir || undefined}><span dir="auto">{e.name}</span>{!e.dir && <span className="files-preview-zip-size">{formatBytes(e.size)}</span>}</li>
        ))}
      </ul>
      {state.truncated && <p className="files-preview-trunc">{tp("zipMore")}</p>}
    </div>
  );
}

function EpubBody({ item, kind, onDownload }: { item: PreviewItem; kind: FileKind; onDownload: () => void }) {
  const tp = useT("app.files.preview");
  const tc = useT("app.common");
  const [why, setWhy] = useState<"failed" | "deleted" | null>(null);
  if (why) return <Fallback item={item} kind={kind} why={why} onDownload={onDownload} />;
  return (
    <EpubViewer id={item.id!} onFail={setWhy} labels={{
      previous: tp("epub.previous"), next: tp("epub.next"), chapter: (n) => tp("epub.chapter", { n }), contents: tp("epub.contents"),
      smaller: tp("epub.smaller"), larger: tp("epub.larger"), loading: tc("loading"),
    }} />
  );
}

/** No preview for this file (kind, size, a failed conversion, a locked PDF): what it is, and Download. */
function Fallback({ item, kind, why = "none", onDownload, onRetry }: { item: PreviewItem; kind: FileKind; why?: Why; onDownload?: () => void; onRetry?: () => void }) {
  const t = useT("app.files");
  const tc = useT("app.common");
  const tp = useT("app.files.preview");
  const label = useKindLabel();
  const meta = [label(kind), formatBytes(item.size)].filter(Boolean).join(" · ");
  return (
    <div className="files-preview-center files-preview-fallback" onClick={(e) => e.stopPropagation()} role="group" aria-label={item.name}>
      <FileThumb id={item.id} name={item.name} mime={item.mime} kind={kind} className="files-preview-bigthumb" />
      <p className="files-preview-name">{item.name}</p>
      {meta && <p className="files-preview-meta">{meta}</p>}
      <p className="files-preview-note">{why === "locked" ? tp("locked") : why === "failed" ? tp("failed") : why === "deleted" ? tp("deleted") : why === "big" ? tp("tooBig") : tp("noPreview")}</p>
      {onRetry && why === "failed" && <button type="button" className="files-preview-dl" onClick={onRetry}>{tc("retry")}</button>}
      {onDownload && why !== "deleted" && (item.id || item.src) && (
        <button type="button" className="files-preview-dl" onClick={onDownload}><DownloadGlyph className="size-[17px]" />{t("downloadTitle")}</button>
      )}
    </div>
  );
}
