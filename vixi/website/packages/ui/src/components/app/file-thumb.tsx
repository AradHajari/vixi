"use client";
// File thumbnails and glyphs (docs/FILES.md §5): the instance's 512 px thumbnail for every kind it can render (images,
// PDF / Office first pages, video frames, 3D, fonts), fetched only near the viewport; a kind glyph otherwise.
import { useRef, useState, type ReactNode } from "react";
import { THUMB_KINDS, fileKindOf, type FileKind } from "@hermes/client";
import { useT } from "../i18n/provider";
import { cx } from "../ui";
import { useFileUrl, useNearViewport } from "./file-data";
import "./markdown.css";

export const KIND_TINT: Record<string, string> = {
  pdf: "var(--danger)", spreadsheet: "var(--success)", presentation: "var(--warn)", document: "var(--p-sky)",
  image: "var(--iris)", video: "var(--iris)", audio: "var(--p-violet)", archive: "var(--muted)", code: "var(--iris)",
  data: "var(--p-mint)", text: "var(--muted)", font: "var(--muted)", model3d: "var(--p-peach)", other: "var(--muted)",
};

export function KindGlyph({ kind, className }: { kind: string; className?: string }) {
  const inner: Record<string, ReactNode> = {
    image: <><circle cx="9.5" cy="12.5" r="1.4" /><path d="M7 18l3.2-3.2 2 2 2.6-2.8L17 16.5" /></>,
    video: <path d="M10 12.2v4.6l4-2.3z" />,
    audio: <path d="M10.5 17.5a1.5 1.5 0 1 1-1.5-1.5h1.5V11l4-1v5.5a1.5 1.5 0 1 1-1.5-1.5" />,
    code: <path d="M10 12.5l-2 2 2 2M14 12.5l2 2-2 2" />,
    data: <path d="M10 11.5c-1 0-1.3.6-1.3 1.4v.7c0 .6-.4.9-.9.9.5 0 .9.3.9.9v.7c0 .8.3 1.4 1.3 1.4M14 11.5c1 0 1.3.6 1.3 1.4v.7c0 .6.4.9.9.9-.5 0-.9.3-.9.9v.7c0 .8-.3 1.4-1.3 1.4" />,
    spreadsheet: <path d="M8 11.5h8v6H8zM8 14.5h8M12 11.5v6" />,
    presentation: <path d="M8 11.5h8v4.5H8zM12 16v2" />,
    archive: <path d="M12 7v1.5M12 10v1.5M12 13v1.5M11 16h2v2h-2z" />,
    pdf: <path d="M8.5 13h7M8.5 15.5h7M8.5 18h4" />,
    document: <path d="M8.5 13h7M8.5 15.5h7M8.5 18h4" />,
    text: <path d="M8.5 13h7M8.5 15.5h7M8.5 18h4" />,
  };
  return (
    <svg viewBox="0 0 24 24" className={className} fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M6 3.5h8l4.5 4.5v11.5a1.5 1.5 0 0 1-1.5 1.5H6a1.5 1.5 0 0 1-1.5-1.5V5A1.5 1.5 0 0 1 6 3.5z" />
      <path d="M13.5 3.5V8h5" />
      {inner[kind] ?? null}
    </svg>
  );
}

export function DownloadGlyph({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M12 4v11M7.5 10.5L12 15l4.5-4.5M5 19.5h14" />
    </svg>
  );
}

/** The kind in the person's language ("PDF", "Spreadsheet"…): the label for badges and meta lines. */
export function useKindLabel(): (kind: FileKind | string | null | undefined) => string {
  const t = useT("app.files");
  return (kind) => t(`kind.${kind && kind in KIND_TINT ? kind : "other"}`);
}

/** The small "● PDF" pill on a thumbnail, so a document's first page doesn't read as a photo. */
export function KindBadge({ kind }: { kind: FileKind }) {
  const label = useKindLabel();
  return (
    <span className="files-thumb-badge" aria-hidden>
      <span className="files-thumb-badge-dot" style={{ background: KIND_TINT[kind] }} />{label(kind)}
    </span>
  );
}

/**
 * A square preview: the instance's thumbnail when it has one for this kind, else a kind glyph. `badge`: show the kind
 * pill on non-image thumbnails (tiles). The thumbnail is only fetched once the tile is near the viewport.
 */
export function FileThumb({ id, url, name, mime, kind: kindIn, badge, hasThumb, className }: {
  /** `false`: the instance has no thumbnail for this file (a csv, a video it could not frame): no request, the glyph shows. */
  hasThumb?: boolean; id?: string; url?: string; name: string; mime?: string; kind?: FileKind; size?: number; badge?: boolean; className?: string;
}) {
  const kind = kindIn ?? fileKindOf(name, mime);
  const isImage = kind === "image";
  const ref = useRef<HTMLSpanElement>(null);
  const wants = !url && !!id && THUMB_KINDS.includes(kind) && (isImage || hasThumb !== false);
  const near = useNearViewport(ref, "400px", wants);
  const remote = useFileUrl(wants && near ? id! : "", { thumb: true, allowFull: isImage });
  const src = url ?? remote.url;
  const [loaded, setLoaded] = useState(false);
  const [broken, setBroken] = useState(false);
  const show = !!src && (isImage || !!remote.url) && !broken;
  return (
    <span ref={ref} className={cx("files-thumb", className)} style={{ color: KIND_TINT[kind] }} data-kind={kind} data-thumb={show || undefined}>
      {show ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={src!} alt="" draggable={false} onLoad={() => setLoaded(true)} onError={() => setBroken(true)} data-loaded={loaded || undefined} />
      ) : wants && (!near || remote.loading) ? (
        <span className="files-thumb-shimmer" />
      ) : (
        <KindGlyph kind={kind} className="size-[58%]" />
      )}
      {show && badge && !isImage && <KindBadge kind={kind} />}
    </span>
  );
}
