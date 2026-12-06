"use client";
// A document read inside the chat (docs/FILES.md §5): the PDF viewer in a card under the answer, with page navigation, a
// page strip or outline, search, zoom and text selection, and, for a research paper, a structured "Paper" view (title,
// authors, abstract, sections, figures, references) that is read without leaving the chat. "Open full preview" hands the
// same file (and page) to the full-screen overlay. Loaded lazily: PDF.js costs nothing until a card is expanded.
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { PDFDocumentProxy } from "pdfjs-dist/legacy/build/pdf.mjs";
import { useT } from "../../i18n/provider";
import { LoadNote, usePdfSource, type PreviewItem } from "../file-preview";
import { PdfViewer, ZOOM_MAX, ZOOM_MIN } from "./pdf-viewer";
import { stepZoom } from "./layout";
import { looksLikePaper, searchPages, type Paper } from "./paper";
import { usePaperText } from "./use-paper";
import "./reader.css";

const Ico = ({ d, size = 16 }: { d: string; size?: number }) => (
  <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d={d} /></svg>
);
const I = {
  prev: "M14.5 6l-6 6 6 6", next: "M9.5 6l6 6-6 6", plus: "M12 5v14M5 12h14", minus: "M5 12h14", search: "M11 18a7 7 0 1 1 0-14 7 7 0 0 1 0 14zM20 20l-4-4",
  full: "M9 4H5a1 1 0 0 0-1 1v4M15 4h4a1 1 0 0 1 1 1v4M9 20H5a1 1 0 0 1-1-1v-4M15 20h4a1 1 0 0 0 1-1v-4", close: "M6 6l12 12M18 6L6 18",
  rail: "M4 5h16v14H4zM9 5v14",
};

type Pane = "pages" | "paper";
type Rail = "none" | "thumbs" | "outline";

export const InlineReader = memo(function InlineReader({ item, onOpenFull, onClose, startPage }: {
  item: PreviewItem; onOpenFull: (page: number) => void; onClose?: () => void; startPage?: number;
}) {
  const tp = useT("app.files.preview");
  const t = useT("app.files.preview.reader");
  const tc = useT("app.common");
  const { state, retry, fail } = usePdfSource(item);
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null);
  const text = usePaperText(doc);
  const [pane, setPane] = useState<Pane>("pages");
  const [rail, setRail] = useState<Rail>("none");
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [zoom, setZoom] = useState(1);
  const [goto, setGoto] = useState<{ page: number; nonce: number } | undefined>(startPage ? { page: startPage, nonce: 1 } : undefined);
  const nonce = useRef(1);
  const jump = useCallback((p: number) => {
    const n = Math.min(Math.max(1, Math.round(p)), Math.max(1, total || p));
    setPane("pages");
    setGoto({ page: n, nonce: ++nonce.current });
  }, [total]);
  // A page citation clicked while the card is open (startPage changes) jumps here instead of opening a second view.
  useEffect(() => { if (startPage) jump(startPage); }, [startPage]); // eslint-disable-line react-hooks/exhaustive-deps

  const paper = text.paper && looksLikePaper(text.paper) ? text.paper : null;
  const root = useRef<HTMLDivElement>(null);
  // Opening the reader brings it into view (it grows below the card, often behind the composer).
  useEffect(() => {
    const calm = typeof matchMedia !== "undefined" && matchMedia("(prefers-reduced-motion: reduce)").matches;
    root.current?.scrollIntoView({ block: "nearest", behavior: calm ? "auto" : "smooth" });
  }, []);

  // search
  const [find, setFind] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [at, setAt] = useState(0);
  const hits = useMemo(() => (find === null ? [] : searchPages(text.texts, q)), [find, q, text.texts]);
  useEffect(() => { setAt(0); }, [q]);
  useEffect(() => { const h = hits[at]; if (h) jump(h.page); }, [at, hits]); // eslint-disable-line react-hooks/exhaustive-deps
  const step = (d: number) => hits.length && setAt((a) => (a + d + hits.length) % hits.length);

  const onKey = (e: React.KeyboardEvent) => {
    const typing = (e.target as HTMLElement).closest("input");
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "f") { e.preventDefault(); setFind(q); return; }
    if (e.key === "Escape" && find !== null) { e.stopPropagation(); setFind(null); return; }
    if (typing) return;
    if (e.key === "PageDown" || (e.key === "ArrowRight" && e.altKey)) { e.preventDefault(); jump(page + 1); }
    else if (e.key === "PageUp" || (e.key === "ArrowLeft" && e.altKey)) { e.preventDefault(); jump(page - 1); }
    else if (e.key === "+" || e.key === "=") setZoom((z) => stepZoom(z, 1.25));
    else if (e.key === "-") setZoom((z) => stepZoom(z, 0.8));
    else if (e.key === "0") setZoom(1);
  };

  if (state.k === "fallback") {
    return (
      <div className="pr-card" data-state="error" role="group" aria-label={item.name}>
        <p className="pr-note">{state.why === "locked" ? tp("locked") : state.why === "deleted" ? tp("deleted") : tp("failed")}</p>
        {state.why === "failed" && <button type="button" className="pr-btn" onClick={retry}>{tc("retry")}</button>}
      </div>
    );
  }
  const ready = state.k === "ready";
  return (
    <div ref={root} className="pr-card" role="group" aria-label={item.name} onKeyDown={onKey} data-pane={pane}>
      <div className="pr-bar">
        {paper && (
          <div className="pr-seg" role="tablist" aria-label={item.name}>
            {(["pages", "paper"] as const).map((k) => (
              <button key={k} type="button" role="tab" aria-selected={pane === k} className="pr-seg-btn" onClick={() => setPane(k)}>{t(k)}</button>
            ))}
          </div>
        )}
        {pane === "pages" && (
          <>
            <button type="button" className="pr-btn" data-on={rail !== "none" || undefined} aria-label={t("sidebar")} title={t("sidebar")} aria-pressed={rail !== "none"} onClick={() => setRail((r) => (r === "none" ? (text.outline.length ? "outline" : "thumbs") : "none"))}><Ico d={I.rail} /></button>
            <span className="pr-pager">
              <button type="button" className="pr-btn" aria-label={t("prev")} title={t("prev")} disabled={!ready || page <= 1} onClick={() => jump(page - 1)}><Ico d={I.prev} /></button>
              <label className="pr-page">
                <input inputMode="numeric" aria-label={t("goTo")} value={page} disabled={!ready}
                  onChange={(e) => { const n = Number(e.target.value.replace(/\D/g, "")); if (n) setPage(n); }}
                  onKeyDown={(e) => { if (e.key === "Enter") jump(page); }} onBlur={(e) => { if (e.currentTarget.value) jump(page); }} />
                <span>/ {total || "–"}</span>
              </label>
              <button type="button" className="pr-btn" aria-label={t("next")} title={t("next")} disabled={!ready || page >= total} onClick={() => jump(page + 1)}><Ico d={I.next} /></button>
            </span>
            <span className="pr-zoom">
              <button type="button" className="pr-btn" aria-label={tp("zoomOut")} title={tp("zoomOut")} disabled={zoom <= ZOOM_MIN} onClick={() => setZoom((z) => stepZoom(z, 0.8))}><Ico d={I.minus} /></button>
              <button type="button" className="pr-fit" title={tp("fit")} onClick={() => setZoom(1)}>{Math.round(zoom * 100)}%</button>
              <button type="button" className="pr-btn" aria-label={tp("zoomIn")} title={tp("zoomIn")} disabled={zoom >= ZOOM_MAX} onClick={() => setZoom((z) => stepZoom(z, 1.25))}><Ico d={I.plus} /></button>
            </span>
          </>
        )}
        <span className="pr-spacer" />
        <button type="button" className="pr-btn" data-on={find !== null || undefined} aria-label={t("search")} title={t("search")} aria-pressed={find !== null} onClick={() => setFind((f) => (f === null ? q : null))}><Ico d={I.search} /></button>
        <button type="button" className="pr-btn pr-open" aria-label={t("openFull")} title={t("openFull")} onClick={() => onOpenFull(page)}><Ico d={I.full} /><span>{t("openFull")}</span></button>
        {onClose && <button type="button" className="pr-btn" aria-label={t("collapse")} title={t("collapse")} onClick={onClose}><Ico d={I.close} /></button>}
      </div>
      {find !== null && (
        <div className="pr-find" role="search">
          <input autoFocus type="search" value={q} placeholder={t("searchPlaceholder")} aria-label={t("search")} onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); step(e.shiftKey ? -1 : 1); } }} />
          <span className="pr-find-n" aria-live="polite">
            {q.trim().length < 2 ? "" : hits.length ? t("hit", { i: at + 1, n: hits.length }) : text.done ? t("noMatches") : t("searching")}
          </span>
          <button type="button" className="pr-btn" aria-label={t("prevHit")} disabled={!hits.length} onClick={() => step(-1)}><Ico d="M6 14.5l6-6 6 6" /></button>
          <button type="button" className="pr-btn" aria-label={t("nextHit")} disabled={!hits.length} onClick={() => step(1)}><Ico d="M6 9.5l6 6 6-6" /></button>
        </div>
      )}
      <div className="pr-body">
        {pane === "pages" && rail !== "none" && doc && (
          <nav className="pr-rail" aria-label={t("sidebar")}>
            <div className="pr-rail-tabs">
              <button type="button" aria-pressed={rail === "thumbs"} onClick={() => setRail("thumbs")}>{t("thumbs")}</button>
              <button type="button" aria-pressed={rail === "outline"} disabled={!text.outline.length} onClick={() => setRail("outline")}>{t("outline")}</button>
            </div>
            {rail === "thumbs"
              ? <Thumbs doc={doc} current={page} onPick={jump} label={(n) => tp("pageLabel", { n })} />
              : <OutlineList items={text.outline} current={page} onPick={jump} />}
          </nav>
        )}
        <div className="pr-stage" hidden={pane !== "pages"}>
          {state.k === "loading" && <div className="pr-loading" aria-busy="true"><span className="files-thumb-shimmer" /><LoadNote state={state} onRetry={retry} className="pr-note" /></div>}
          {ready && (
            <PdfViewer id={`${item.id}:inline`} source={state.source} zoom={zoom} inline
              onZoom={(f) => setZoom((z) => stepZoom(z, f))} onReady={setTotal} onPage={setPage} onError={fail} onDoc={setDoc}
              pageLabel={(n) => tp("pageLabel", { n })} goto={goto} highlight={find !== null && q.trim().length >= 2 ? q.trim() : undefined} />
          )}
        </div>
        {pane === "paper" && paper && <PaperView paper={paper} onJump={jump} doc={doc} label={(n) => tp("pageLabel", { n })} />}
      </div>
    </div>
  );
});

// ---------------------------------------------------------------- page strip + outline

function OutlineList({ items, current, onPick }: { items: { title: string; page: number; depth: number }[]; current: number; onPick: (p: number) => void }) {
  const t = useT("app.files.preview.reader");
  if (!items.length) return <p className="pr-note">{t("noOutline")}</p>;
  // The entry the reader is in: the last one that starts on or before the current page.
  let cur = -1;
  items.forEach((s, i) => { if (s.page <= current) cur = i; });
  return (
    <ol className="pr-outline">
      {items.map((s, i) => (
        <li key={i}><button type="button" aria-current={i === cur || undefined} style={{ paddingInlineStart: 8 + Math.min(s.depth, 3) * 12 }} onClick={() => onPick(s.page)}>
          <span dir="auto">{s.title}</span><span className="pr-pg">{s.page}</span>
        </button></li>
      ))}
    </ol>
  );
}

/** Small page renderings, drawn only when scrolled near (IntersectionObserver), one at a time. */
function Thumbs({ doc, current, onPick, label }: { doc: PDFDocumentProxy; current: number; onPick: (p: number) => void; label: (n: number) => string }) {
  return (
    <ol className="pr-thumbs">
      {Array.from({ length: doc.numPages }, (_, i) => (
        <li key={i}><Thumb doc={doc} n={i + 1} current={current === i + 1} onPick={onPick} label={label(i + 1)} /></li>
      ))}
    </ol>
  );
}
export const Thumb = memo(function Thumb({ doc, n, current, onPick, label, w = 96 }: { doc: PDFDocumentProxy; n: number; current: boolean; onPick: (p: number) => void; label: string; w?: number }) {
  const btn = useRef<HTMLButtonElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    const el = btn.current;
    if (!el || typeof IntersectionObserver === "undefined") { setSeen(true); return; }
    const io = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) { setSeen(true); io.disconnect(); } }, { rootMargin: "200px" });
    io.observe(el);
    return () => io.disconnect();
  }, []);
  useEffect(() => {
    if (!seen) return;
    let task: { cancel(): void; promise: Promise<unknown> } | null = null;
    let live = true;
    (async () => {
      const page = await doc.getPage(n);
      const vp0 = page.getViewport({ scale: 1 });
      const scale = (w * (typeof devicePixelRatio === "number" ? devicePixelRatio : 1)) / vp0.width;
      const vp = page.getViewport({ scale });
      const c = canvas.current;
      if (!c || !live) return;
      c.width = Math.floor(vp.width); c.height = Math.floor(vp.height);
      const t = page.render({ canvas: c, viewport: vp } as never) as unknown as { cancel(): void; promise: Promise<unknown> };
      task = t;
      await t.promise.catch(() => undefined);
      page.cleanup();
    })().catch(() => undefined);
    return () => { live = false; task?.cancel(); };
  }, [doc, n, seen, w]);
  useEffect(() => { if (current) btn.current?.scrollIntoView({ block: "nearest" }); }, [current]);
  return (
    <button ref={btn} type="button" className="pr-thumb" aria-current={current || undefined} aria-label={label} onClick={() => onPick(n)}>
      <canvas ref={canvas} />
      <span>{n}</span>
    </button>
  );
});

// ---------------------------------------------------------------- the paper card

function PageChip({ n, onJump }: { n: number; onJump: (p: number) => void }) {
  const t = useT("app.files.preview.reader");
  return <button type="button" className="pr-chip" onClick={() => onJump(n)} title={t("goToPage", { n })}>{t("pageShort", { n })}</button>;
}

function PaperView({ paper, onJump, doc, label }: { paper: Paper; onJump: (p: number) => void; doc: PDFDocumentProxy | null; label: (n: number) => string }) {
  const t = useT("app.files.preview.reader");
  const [refs, setRefs] = useState(false);
  return (
    <article className="pr-paper" dir="auto">
      <h3 className="pr-title">{paper.title}</h3>
      {paper.authors.length > 0 && <p className="pr-authors">{paper.authors.join(", ")}</p>}
      <p className="pr-meta">{t("pagesCount", { n: paper.pages })}</p>
      {paper.abstract && <section><h4>{t("abstract")}</h4><p className="pr-abstract">{paper.abstract}</p></section>}
      {paper.sections.length > 0 && (
        <section><h4>{t("sections")}</h4>
          <ol className="pr-sections">
            {paper.sections.map((s, i) => (
              <li key={i} style={{ paddingInlineStart: Math.min(s.depth, 3) * 14 }}><button type="button" onClick={() => onJump(s.page)}><span dir="auto">{s.title}</span><span className="pr-pg">{s.page}</span></button></li>
            ))}
          </ol>
        </section>
      )}
      {paper.figures.length > 0 && (
        <section><h4>{t("figures")}</h4>
          <ul className="pr-figs">
            {paper.figures.map((f) => (
              <li key={f.label}>
                {doc && <Thumb doc={doc} n={f.page} current={false} onPick={onJump} label={label(f.page)} />}
                <span><strong>{f.label}</strong> <span dir="auto">{f.caption}</span> <PageChip n={f.page} onJump={onJump} /></span>
              </li>
            ))}
          </ul>
        </section>
      )}
      {paper.references.length > 0 && (
        <section><h4><button type="button" className="pr-fold" aria-expanded={refs} onClick={() => setRefs((v) => !v)}>{t("references")} <span className="pr-count">{paper.references.length}</span><Ico d={refs ? "M6 14.5l6-6 6 6" : "M6 9.5l6 6 6-6"} size={14} /></button></h4>
          {refs && (
            <ol className="pr-refs">
              {paper.references.map((r, i) => (
                <li key={i} value={r.n ?? i + 1} dir="auto">{r.text} <PageChip n={r.page} onJump={onJump} /></li>
              ))}
            </ol>
          )}
        </section>
      )}
    </article>
  );
}

