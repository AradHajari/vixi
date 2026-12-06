"use client";
// In-app EPUB reader (docs/MEDIA.md "Previews"): the book is fetched once with the bearer, unzipped in the page
// (viewer/epub.ts) and shown a chapter at a time in a sandboxed iframe (no scripts; the book's links are handled here).
// Chapter list, previous / next, text size; the place is remembered per file on this device.
import { useCallback, useEffect, useRef, useState } from "react";
import { openSafe } from "../../../lib/safe-open";
import { useApp } from "../app-root";
import { chapterDoc, chapterLabel, openBook, resolvePath, type Book } from "./epub";

const READER_CSS = (size: number) => `
:root { color-scheme: light dark; }
html { -webkit-text-size-adjust: 100%; }
body { max-width: 40em; margin: 0 auto; padding: 24px 20px 64px; font: ${size}%/1.6 Georgia, "Iowan Old Style", "Times New Roman", serif;
  color: CanvasText; background: Canvas; overflow-wrap: break-word; }
img, svg, video { max-width: 100%; height: auto; }
pre { white-space: pre-wrap; }
a { color: LinkText; }
@media (prefers-color-scheme: dark) { body { color: #e8e6e3; background: #16161a; } a { color: #9ab8ff; } }`;

const posKey = (id: string) => `vixi.epub.${id}`;
const loadPos = (id: string) => { try { return Number(localStorage.getItem(posKey(id)) ?? "0") || 0; } catch { return 0; } };
const savePos = (id: string, n: number) => { try { localStorage.setItem(posKey(id), String(n)); } catch { /* private mode */ } };

export interface EpubLabels { previous: string; next: string; chapter: (n: number) => string; contents: string; smaller: string; larger: string; loading: string }

export function EpubViewer({ id, labels, onFail }: { id: string; labels: EpubLabels; onFail: (why: "failed" | "deleted") => void }) {
  const { client } = useApp();
  const [book, setBook] = useState<Book | null>(null);
  const [index, setIndex] = useState(() => loadPos(id));
  const [doc, setDoc] = useState<string | null>(null);
  const [size, setSize] = useState(110);
  const frame = useRef<HTMLIFrameElement>(null);
  const failRef = useRef(onFail);
  failRef.current = onFail;

  useEffect(() => {
    const ctrl = new AbortController();
    (async () => {
      try {
        const res = await client.fetchFile(id, { signal: ctrl.signal });
        const b = await openBook(new Uint8Array(await res.arrayBuffer()));
        if (!ctrl.signal.aborted) { setBook(b); setIndex((i) => Math.min(Math.max(0, i), b.pkg.spine.length - 1)); }
      } catch (e) {
        if (!ctrl.signal.aborted) failRef.current((e as { status?: number } | null)?.status === 404 ? "deleted" : "failed");
      }
    })();
    return () => ctrl.abort();
  }, [client, id]);

  useEffect(() => {
    if (!book) return;
    let live = true;
    savePos(id, index);
    chapterDoc(book, index, READER_CSS(size)).then((d) => { if (live) setDoc(d); }, () => { if (live) failRef.current("failed"); });
    return () => { live = false; };
  }, [book, index, size, id]);

  const go = useCallback((d: number) => setIndex((i) => (book ? Math.min(book.pkg.spine.length - 1, Math.max(0, i + d)) : i)), [book]);

  // Links inside the book: another chapter opens here, a web link opens outside, anything else does nothing.
  const onLoad = () => {
    const w = frame.current?.contentWindow, d = frame.current?.contentDocument;
    if (!w || !d || !book) return;
    w.scrollTo(0, 0);
    d.addEventListener("click", (e) => {
      const a = (e.target as Element | null)?.closest?.("a");
      if (!a) return;
      e.preventDefault();
      const href = a.getAttribute("href") ?? "";
      if (/^https?:/i.test(href)) { openSafe(href); return; }
      const target = resolvePath(book.pkg.spine[index]!, href);
      const n = book.pkg.spine.indexOf(target);
      if (n >= 0) setIndex(n);
    });
    d.addEventListener("keydown", (e) => { if (e.key === "ArrowRight") go(1); else if (e.key === "ArrowLeft") go(-1); });
  };

  if (!book) return <span className="files-thumb-shimmer files-viewer-loading" aria-label={labels.loading} />;
  const n = book.pkg.spine.length;
  return (
    <div className="epub-reader" onClick={(e) => e.stopPropagation()}>
      <div className="epub-bar">
        <button type="button" className="files-viewer-btn" onClick={() => go(-1)} disabled={index === 0} aria-label={labels.previous} title={labels.previous}>‹</button>
        <select className="epub-toc" value={index} onChange={(e) => setIndex(Number(e.target.value))} aria-label={labels.contents}>
          {book.pkg.spine.map((_, i) => <option key={i} value={i}>{chapterLabel(book, i) ?? labels.chapter(i + 1)}</option>)}
        </select>
        <button type="button" className="files-viewer-btn" onClick={() => go(1)} disabled={index >= n - 1} aria-label={labels.next} title={labels.next}>›</button>
        <span className="epub-size">
          <button type="button" className="files-viewer-btn" onClick={() => setSize((s) => Math.max(80, s - 10))} aria-label={labels.smaller} title={labels.smaller}>A−</button>
          <button type="button" className="files-viewer-btn" onClick={() => setSize((s) => Math.min(200, s + 10))} aria-label={labels.larger} title={labels.larger}>A+</button>
        </span>
      </div>
      {doc
        ? <iframe ref={frame} className="epub-page" title={chapterLabel(book, index) ?? labels.chapter(index + 1)} sandbox="allow-same-origin" srcDoc={doc} onLoad={onLoad} />
        : <span className="files-thumb-shimmer files-viewer-loading" />}
    </div>
  );
}
