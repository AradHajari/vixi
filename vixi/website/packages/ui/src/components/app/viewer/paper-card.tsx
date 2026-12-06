"use client";
// The collapsed header of a research paper in a chat answer: title, authors, a short abstract, the pages of the figures and
// tables the answer mentions (as thumbnails), and "Read here". It appears under the PDF's file card only when the PDF turns out
// to be a paper (an abstract plus references or numbered sections); any other PDF shows nothing extra. Loaded lazily with PDF.js.
import { useEffect, useMemo, useState } from "react";
import type { PDFDocumentProxy } from "pdfjs-dist/legacy/build/pdf.mjs";
import { useT } from "../../i18n/provider";
import { usePdfSource, type PreviewItem } from "../file-preview";
import { pdfAssetUrls, pdfjs, type PdfJs } from "./pdfjs";
import { Thumb } from "./inline-reader";
import { looksLikePaper, type PaperFigure } from "./paper";
import { usePaperText } from "./use-paper";
import type { PdfSource } from "./pdf-source";
import "./reader.css";

/** The figures and tables of the paper that the answer names, in page order (at most `max`). */
export function figuresMentioned(figures: readonly PaperFigure[], mentions: readonly string[], max = 4): PaperFigure[] {
  const out: PaperFigure[] = [];
  for (const label of mentions) {
    const f = figures.find((x) => x.label === label);
    if (f && !out.some((o) => o.page === f.page && o.label === f.label)) out.push(f);
    if (out.length >= max) break;
  }
  return out.sort((a, b) => a.page - b.page);
}

function usePdfDoc(source: PdfSource | null): PDFDocumentProxy | null {
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null);
  useEffect(() => {
    if (!source) return;
    let live = true;
    const ctrl = new AbortController();
    let task: { promise: Promise<PDFDocumentProxy>; destroy(): Promise<void> } | null = null;
    (async () => {
      const l: PdfJs = await pdfjs();
      if (!live) return;
      const params: Parameters<PdfJs["getDocument"]>[0] = { ...pdfAssetUrls(l.version, document.baseURI), cMapPacked: true, enableXfa: false, stopAtErrors: false, disableAutoFetch: true, disableStream: true };
      if (source.kind === "whole") (params as { data: Uint8Array }).data = source.data.slice();
      else {
        const t = new l.PDFDataRangeTransport(source.length, source.initial);
        t.requestDataRange = (begin, end) => { source.read(begin, end, ctrl.signal).then((chunk) => t.onDataRange(begin, chunk), () => undefined); };
        (params as { range: unknown }).range = t;
      }
      task = l.getDocument(params);
      const d = await task.promise;
      if (live) setDoc(d);
    })().catch(() => undefined);
    return () => { live = false; ctrl.abort(); void task?.destroy(); setDoc(null); };
  }, [source]);
  return doc;
}

export function PaperCard({ item, mentions, onRead }: { item: PreviewItem; mentions: readonly string[]; onRead: (page?: number) => void }) {
  const t = useT("app.files.preview.reader");
  const tp = useT("app.files.preview");
  const { state } = usePdfSource(item);
  const doc = usePdfDoc(state.k === "ready" ? state.source : null);
  const text = usePaperText(doc);
  const paper = text.done && text.paper && looksLikePaper(text.paper) ? text.paper : null;
  const figs = useMemo(() => (paper ? figuresMentioned(paper.figures, mentions) : []), [paper, mentions]);
  if (!paper) return null;
  return (
    <article className="pr-card pr-pcard" aria-label={paper.title} dir="auto">
      <div className="pr-pcard-head">
        <h3 className="pr-title">{paper.title}</h3>
        {paper.authors.length > 0 && <p className="pr-authors pr-clamp-1">{paper.authors.join(", ")}</p>}
        <p className="pr-meta">{t("pagesCount", { n: paper.pages })}</p>
        {paper.abstract && <p className="pr-abstract pr-clamp-3">{paper.abstract}</p>}
      </div>
      {figs.length > 0 && (
        <ul className="pr-pfigs">
          {figs.map((f) => (
            <li key={f.label}>
              {doc && <Thumb doc={doc} n={f.page} current={false} onPick={(p) => onRead(p)} label={`${f.label}, ${tp("pageLabel", { n: f.page })}`} w={200} />}
              <span className="pr-pfig-cap"><strong>{f.label}</strong><span dir="auto">{f.caption}</span></span>
            </li>
          ))}
        </ul>
      )}
      <div className="pr-pcard-foot">
        <button type="button" className="pr-expand" onClick={() => onRead()}>
          {t("readHere")}
          <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M6 9.5l6 6 6-6" /></svg>
        </button>
      </div>
    </article>
  );
}
