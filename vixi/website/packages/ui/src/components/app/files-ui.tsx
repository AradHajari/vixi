"use client";
// Shared file UI (docs/FILES.md §5 Rendering): file cards that open the in-app preview, and the image viewer used by
// chat markdown. Data hooks live in file-data.ts, thumbnails in file-thumb.tsx, the overlay in file-preview.tsx; they
// are re-exported here for existing imports.
import { openSafe } from "../../lib/safe-open";
import { createContext, lazy, Suspense, useContext, useEffect, useMemo, useState } from "react";
import { fileKindOf, formatBytes, type FileKind } from "@hermes/client";
import { errorMessage } from "../../lib/hermes";
import { useT } from "../i18n/provider";
import { cx } from "../ui";
import { useApp } from "./app-root";
import type { FileLink } from "@hermes/protocol";
import { PublicPill, ShareLinkButton } from "./workspace/share-link";
import { downloadFile, useFileMeta } from "./file-data";
import { showsCode } from "./inline-code";
import { FilePreview, type PreviewItem } from "./file-preview-lazy";
import { DownloadGlyph, FileThumb, useKindLabel } from "./file-thumb";
import "./markdown.css";
import "./viewer/reader.css";
import { useBackClose } from "../../lib/back-stack";

export { downloadFile, useFileMeta, useFileMetaState, useFileUrl, useNearViewport, useResolvedFile } from "./file-data";
export { DownloadGlyph, FileThumb, KindBadge, KindGlyph, KIND_TINT, useKindLabel } from "./file-thumb";
export { FilePreview, type PreviewItem } from "./file-preview-lazy";

// The reader (PDF.js) loads only when a PDF card is expanded.
const InlineCode = lazy(async () => ({ default: (await import("./inline-code")).InlineCode }));
const InlineReader = lazy(async () => ({ default: (await import("./viewer/inline-reader")).InlineReader }));

const PaperCard = lazy(async () => ({ default: (await import("./viewer/paper-card")).PaperCard }));

/** Set around an assistant answer: the figures and tables it mentions. A PDF card in an answer then shows its paper header. */
export const ReplyCtx = createContext<{ mentions: string[] } | null>(null);

/** A page citation ("p. 4" in an answer) tells the file's card to open its reader at that page; `handled` says one did. */
export const FILE_PAGE_EVENT = "vixi:file-page";
export interface FilePageDetail { id: string; page: number; handled?: boolean }
export function citePage(id: string, page: number): boolean {
  const detail: FilePageDetail = { id, page };
  window.dispatchEvent(new CustomEvent<FilePageDetail>(FILE_PAGE_EVENT, { detail }));
  return !!detail.handled;
}

/**
 * A PDF the answer only names inside a sentence (a chip, not a card): if it turns out to be a paper, its header card (title,
 * authors, the figures and tables the answer mentions, "Read here") follows the paragraph, and the reader opens in its place.
 * Page citations of that file open the reader here too. Nothing shows for a PDF that is not a paper.
 */
export function PaperSlot({ id }: { id: string }) {
  const reply = useContext(ReplyCtx);
  const meta = useFileMeta(id);
  const [reading, setReading] = useState(false);
  const [page, setPage] = useState<number | undefined>(undefined);
  const [full, setFull] = useState(false);
  useEffect(() => {
    const on = (e: Event) => {
      const d = (e as CustomEvent<FilePageDetail>).detail;
      if (d.id !== id) return;
      d.handled = true; setReading(true); setPage(d.page);
    };
    window.addEventListener(FILE_PAGE_EVENT, on);
    return () => window.removeEventListener(FILE_PAGE_EVENT, on);
  }, [id]);
  if (!reply || !meta || fileKindOf(meta.name, meta.mime) !== "pdf" || (meta.size && meta.size > 40e6)) return null;
  const item = { id, name: meta.name, mime: meta.mime, size: meta.size, kind: "pdf" as const };
  return (
    <>
      {!reading && <Suspense fallback={null}><PaperCard item={item} mentions={reply.mentions} onRead={(p) => { setPage(p); setReading(true); }} /></Suspense>}
      {reading && (
        <Suspense fallback={null}>
          <InlineReader item={item} startPage={page} onClose={() => { setReading(false); setPage(undefined); }} onOpenFull={(p) => { setPage(p); setFull(true); }} />
        </Suspense>
      )}
      {full && <FilePreview items={[{ ...item, page }]} onClose={() => setFull(false)} />}
    </>
  );
}

export interface FileCardProps {
  id?: string; name: string; mime?: string; size?: number; kind?: string; url?: string;
  onOpen?: () => void;
  /** Inline chip (icon + name) for mentions inside a sentence. */
  compact?: boolean;
  /** Replaces the "PDF · 1.2 MB" line (e.g. "File deleted"); the card then doesn't open. */
  note?: string;
  className?: string;
  /** Offer "Share a public link" (stored files only; off where the Vixi has no links API). Default on. */
  shareLink?: boolean;
  /** Shows the "Public" pill. */
  isPublic?: boolean;
  onLinksChange?: (links: FileLink[]) => void;
}

/** A file: preview, name, "PDF · 1.2 MB", download. Built from spans so it may sit inside a paragraph. */
export function FileCard({ id, name, mime, size, kind: kindIn, url, onOpen, compact, note, className, shareLink = true, isPublic, onLinksChange }: FileCardProps) {
  const { client, toast } = useApp();
  const t = useT("app.files");
  const tr = useT("app.files.preview.reader");
  const kindLabel = useKindLabel();
  const kind = (kindIn ?? fileKindOf(name, mime)) as FileKind;
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState(false);
  const meta = note ?? [kindLabel(kind), formatBytes(size)].filter(Boolean).join(" · ");

  const download = async (e?: React.MouseEvent) => {
    e?.stopPropagation();
    if (busy) return;
    setBusy(true);
    try { await downloadFile(client, { id, url, name }); } catch (err) { toast(errorMessage(err), "error"); } finally { setBusy(false); }
  };
  const open = () => {
    if (note) return;
    if (onOpen) return onOpen();
    // A plain link (no stored file) that isn't an image opens where links open; everything else previews in the app.
    if (!id && url && kind !== "image") { openSafe(url); return; }
    if (id || url) setPreview(true);
  };
  const [previewPage, setPreviewPage] = useState<number | undefined>(undefined);
  const overlay = preview && (
    <FilePreview items={[{ id, src: id ? undefined : url, name, mime, size, kind, page: previewPage }]} onClose={() => { setPreview(false); setPreviewPage(undefined); }} />
  );
  // A PDF can be read right here, under the card (page strip, search, the paper view); "Open full preview" is the overlay.
  const readable = !compact && !!id && !url && !note && kind === "pdf";
  const reply = useContext(ReplyCtx);
  const [reading, setReading] = useState(false);
  const [readPage, setReadPage] = useState<number | undefined>(undefined);
  useEffect(() => {
    if (!readable) return;
    const on = (e: Event) => {
      const d = (e as CustomEvent<FilePageDetail>).detail;
      if (d.id !== id) return;
      d.handled = true;
      setReading(true);
      setReadPage(d.page);
    };
    window.addEventListener(FILE_PAGE_EVENT, on);
    return () => window.removeEventListener(FILE_PAGE_EVENT, on);
  }, [readable, id]);
  const codeable = !compact && !!id && !url && !note && showsCode(name, size);
  const [coding, setCoding] = useState(false);
  const code = codeable && coding && <Suspense fallback={null}><InlineCode id={id!} name={name} /></Suspense>;
  const reader = readable && reading && (
    <Suspense fallback={<span className="pr-card" aria-busy="true"><span className="pr-body"><span className="files-thumb-shimmer" style={{ flex: 1, opacity: 0.3 }} /></span></span>}>
      <InlineReader item={{ id, name, mime, size, kind }} startPage={readPage} onClose={() => { setReading(false); setReadPage(undefined); }}
        onOpenFull={(p) => { setPreviewPage(p); setPreview(true); }} />
    </Suspense>
  );

  const paperCard = readable && !reading && !!reply && (!size || size <= 40e6) && (
    <Suspense fallback={null}><PaperCard item={{ id, name, mime, size, kind }} mentions={reply.mentions} onRead={(p) => { setReadPage(p); setReading(true); }} /></Suspense>
  );

  if (compact) {
    return (
      <span className={cx("files-chip", className)}>
        <button type="button" className="files-chip-main" onClick={open} title={`${name}${meta ? ` · ${meta}` : ""}`} aria-disabled={!!note || undefined}>
          <FileThumb id={note ? undefined : id} url={url} name={name} mime={mime} className="files-chip-thumb" />
          <span className="files-chip-name">{name}</span>
        </button>
        {overlay}
      </span>
    );
  }
  return (
    <>
    <span className={cx("files-card", className)}>
      <button type="button" className="files-card-main" onClick={open} aria-label={t("open", { name })} aria-disabled={!!note || undefined}>
        <FileThumb id={note ? undefined : id} url={url} name={name} mime={mime} size={size} className="files-card-thumb" />
        <span className="files-card-text">
          <span className="files-card-name">{name}</span>
          {(meta || isPublic) && <span className="files-card-meta">{meta}{isPublic && <PublicPill className="ms-1.5" />}</span>}
        </span>
      </button>
      {readable && (
        <button type="button" className="pr-expand" aria-expanded={reading} onClick={(e) => { e.stopPropagation(); setReading((v) => !v); setReadPage(undefined); }}>
          {reading ? tr("hideHere") : tr("readHere")}
          <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M6 9.5l6 6 6-6" /></svg>
        </button>
      )}
      {codeable && (
        <button type="button" className="pr-expand" aria-expanded={coding} onClick={(e) => { e.stopPropagation(); setCoding((v) => !v); }}>
          {coding ? tr("hideCode") : tr("showCode")}
          <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M6 9.5l6 6 6-6" /></svg>
        </button>
      )}
      {id && !url && !note && shareLink && <ShareLinkButton file={{ id, name }} className="files-card-dl" size={16} onChange={onLinksChange} />}
      {(id || url) && !note && (
        <button type="button" className="files-card-dl" onClick={download} aria-label={t("download", { name })} title={t("downloadTitle")} data-busy={busy || undefined}>
          <DownloadGlyph className="size-[17px]" />
        </button>
      )}
      {overlay}
    </span>
    {paperCard}
    {reader}
    {code}
    </>
  );
}

// ---------------------------------------------------------------- image viewer

/** `src` may be "" when `id` is set: the viewer then fetches that file as it is shown (no up-front loading). */
export interface ViewerImage { src: string; name?: string; id?: string }

/** Full-screen image viewer (chat markdown galleries): the file preview restricted to images. */
export function ImageViewer({ images, index = 0, onClose }: { images: ViewerImage[]; index?: number; onClose: () => void }) {
  const items = useMemo<PreviewItem[]>(() => images.map((i) => ({ id: i.id, src: i.src || undefined, name: i.name ?? "", kind: "image" })), [images]);
  return <FilePreview items={items} index={index} onClose={onClose} />;
}

/**
 * Screenshots Hermes' cloud browser saves on the instance (`screenshot_path`). The browser overwrites the same file on
 * every capture, so each step's image is registered (files/resolve) and fetched once, as soon as that step is the
 * newest screenshot, and cached by step: older steps keep the image they had. Fails soft (no image) where the
 * instance has no files store yet.
 */
const shotCache = new Map<string, Promise<string | null>>();
/** The instance has no files store yet (resolve keeps failing with 404/501): stop asking for this app session. */
let shotsUnavailable = false;
let shotMisses = 0;
const onShotError = (key: string, e: { status?: number }) => {
  if (e?.status === 404 || e?.status === 501) { if (++shotMisses >= 2 || e.status === 501) shotsUnavailable = true; }
  shotCache.delete(key); // retried later (unless the store is missing)
  return null;
};
/**
 * `live`: the turn is running. Only then is a not-yet-cached screenshot looked up: after the run (or a reload) the
 * file has been overwritten by later captures, so older steps show the page outline instead of a wrong image.
 */
export function useResolvedShots<F extends { image?: string; imagePath?: string; imageCallId?: string }>(frames: F[], live: boolean): F[] {
  const { client } = useApp();
  const [urls, setUrls] = useState<Record<string, string>>({});
  const latest = [...frames].reverse().find((f) => f.imagePath && f.imageCallId);
  const wanted = useMemo(
    () => [...new Set(frames.map((f) => f.imageCallId).filter((k): k is string => !!k && (shotCache.has(k) || (live && k === latest?.imageCallId))))],
    [frames, latest?.imageCallId, live],
  );
  useEffect(() => {
    let live = true;
    for (const key of wanted) {
      let p = shotCache.get(key);
      if (!p) {
        const path = frames.find((f) => f.imageCallId === key)?.imagePath;
        if (!path || shotsUnavailable) continue;
        p = client.resolveFile(path)
          .then((info) => client.fetchFile(info.id))
          .then((res) => res.blob())
          .then((b) => { shotMisses = 0; return URL.createObjectURL(b); })
          .catch((e: { status?: number }) => onShotError(key, e));
        shotCache.set(key, p);
      }
      void p.then((u) => { if (live && u) setUrls((m) => (m[key] === u ? m : { ...m, [key]: u })); });
    }
    return () => { live = false; };
  }, [client, wanted]); // eslint-disable-line react-hooks/exhaustive-deps
  return useMemo(
    () => frames.map((f) => (!f.image && f.imageCallId && urls[f.imageCallId] ? { ...f, image: urls[f.imageCallId] } : f)),
    [frames, urls],
  );
}
