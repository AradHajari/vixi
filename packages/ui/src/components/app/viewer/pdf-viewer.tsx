"use client";
// The document viewer (PDFs and Office files the instance converted to PDF).
//
//  - PDF.js in a worker, fed by byte ranges (pdf-source.ts): the first page shows without downloading the rest.
//  - Virtualised: only the pages near the viewport exist in the DOM (absolute boxes from layout.ts), so a 600-page file costs
//    what a 6-page one does. Canvases and the crisp-render cache live in pdf-renderer.ts (bounded by pixels).
//  - Stable: the scroll position is an anchor (page + fraction), not a pixel offset. Learning a page's real size, zooming,
//    resizing and re-rendering the parent all re-derive scrollTop from the anchor, so the view never jumps. Nothing here
//    remounts on state changes; the parent passes callbacks that are read through a ref.
//  - Zoom: fit width by default; pinch / ctrl+wheel scale the content with a CSS transform (instant) and re-render crisp when
//    the gesture settles; the point under the fingers stays put. Keyboard +/-/0 and the toolbar use the same path.
//  - Position (page, fraction, zoom) is remembered per file for the session.
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { PDFDocumentProxy } from "pdfjs-dist/legacy/build/pdf.mjs";
import { GAP, PAD, anchorAt, buildLayout, clampZoom, currentPage, loadPosition, pageWidth, pagesToMount, renderOrder, savePosition, scrollForAnchor, visibleRange, ZOOM_MAX, ZOOM_MIN, type Anchor, type Layout, type PageSize } from "./layout";
import { pdfAssetUrls, pdfjs, type PdfFailure, type PdfJs } from "./pdfjs";
import { PageRenderer } from "./pdf-renderer";
import type { PdfSource } from "./pdf-source";
import { highlightSegments } from "./paper";

/** Wrap the search hits inside each text-layer span in <mark> (a hit split across two spans is not marked). */
function markHits(root: HTMLElement, query: string) {
  for (const span of root.querySelectorAll<HTMLElement>("span:not(.markedContent)")) {
    if (span.childElementCount || !span.textContent) continue;
    const segs = highlightSegments(span.textContent, query);
    if (segs.length < 2 && !segs[0]?.hit) continue;
    span.replaceChildren(...segs.map((g) => { if (!g.hit) return document.createTextNode(g.text); const m = document.createElement("mark"); m.textContent = g.text; return m; }));
  }
}

export { ZOOM_MAX, ZOOM_MIN };
export type { PdfFailure };

const LETTER: PageSize = { w: 612, h: 792 };
const coarse = () => typeof matchMedia !== "undefined" && matchMedia("(pointer: coarse)").matches;

export interface PdfViewerProps {
  /** Stable file id: the key of the remembered position. */
  id: string;
  source: PdfSource;
  /** 1 = fit to width. */
  zoom: number;
  /** Multiplicative zoom request (pinch, wheel); the parent clamps and owns the value. */
  onZoom: (factor: number) => void;
  onReady: (pages: number) => void;
  onPage: (n: number) => void;
  onError: (why: PdfFailure) => void;
  pageLabel: (n: number) => string;
  /** Jump to a 1-based page; a new `nonce` repeats the jump to the same page (a second click on the same citation). */
  goto?: { page: number; nonce: number };
  /** The loaded document (outline, text search and thumbnails live outside the viewer). */
  onDoc?: (doc: PDFDocumentProxy | null) => void;
  /** Search text to mark in the text layer of the pages that are drawn. */
  highlight?: string;
  /** Placed in a card instead of a full-screen stage: no top inset. */
  inline?: boolean;
}

export const PdfViewer = memo(function PdfViewer({ id, source, zoom, onZoom, onReady, onPage, onError, pageLabel, goto, onDoc, inline, highlight }: PdfViewerProps) {
  const scroller = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const cb = useRef({ onZoom, onReady, onPage, onError, pageLabel, zoom, onDoc });
  cb.current = { onZoom, onReady, onPage, onError, pageLabel, zoom, onDoc };

  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null);
  const [lib, setLib] = useState<PdfJs | null>(null);
  const [view, setView] = useState({ w: 0, h: 0 });
  const sizes = useRef<Array<PageSize | undefined>>([]);
  const [sizesVer, setSizesVer] = useState(0);
  const [win, setWin] = useState<[number, number]>([0, 0]);
  const [settled, setSettled] = useState(true);
  const renderer = useRef<PageRenderer | null>(null);
  // Child effects run before this component's, so pages mounted in the same commit as `doc` would see no renderer and never
  // draw (page 1 stayed blank). Pages mount only once the renderer exists (state), so they always find it.
  const [rend, setRend] = useState<PageRenderer | null>(null);

  // ---------------------------------------------------------------- document
  useEffect(() => {
    let live = true;
    const ctrl = new AbortController();
    let task: { promise: Promise<PDFDocumentProxy>; destroy(): Promise<void> } | null = null;
    (async () => {
      try {
        const l = await pdfjs();
        if (!live) return;
        const params: Parameters<PdfJs["getDocument"]>[0] = {
          ...pdfAssetUrls(l.version, document.baseURI), cMapPacked: true, enableXfa: false, stopAtErrors: false,
          disableAutoFetch: true, disableStream: true,
        };
        if (source.kind === "whole") {
          (params as { data: Uint8Array }).data = source.data.slice(); // PDF.js may detach what it is given
        } else {
          const t = new l.PDFDataRangeTransport(source.length, source.initial);
          t.requestDataRange = (begin, end) => {
            source.read(begin, end, ctrl.signal).then((chunk) => t.onDataRange(begin, chunk), () => { if (live) cb.current.onError("failed"); });
          };
          (params as { range: unknown }).range = t;
        }
        task = l.getDocument(params);
        const loaded = await task.promise;
        if (!live) return;
        const first = await loaded.getPage(1);
        const vp = first.getViewport({ scale: 1 });
        if (!live) return;
        sizes.current = new Array(loaded.numPages).fill(undefined);
        sizes.current[0] = { w: vp.width, h: vp.height };
        setLib(l);
        setDoc(loaded);
        cb.current.onDoc?.(loaded);
        cb.current.onReady(loaded.numPages);
      } catch (e) {
        if (live) cb.current.onError((e as { name?: string } | null)?.name === "PasswordException" ? "locked" : "failed");
      }
    })();
    return () => { live = false; ctrl.abort(); void task?.destroy(); setDoc(null); cb.current.onDoc?.(null); };
  }, [source]);

  // The renderer follows the document; page sizes it learns re-lay the document out (anchored).
  useEffect(() => {
    if (!doc) return;
    const r = new PageRenderer(doc, coarse() ? 8_000_000 : 12_000_000, coarse() ? 24_000_000 : 64_000_000, () => (typeof devicePixelRatio === "number" ? devicePixelRatio : 1));
    let queued = false;
    r.onSize = (n, w, h) => {
      const cur = sizes.current[n - 1];
      if (cur && Math.abs(cur.w - w) < 0.5 && Math.abs(cur.h - h) < 0.5) return;
      sizes.current[n - 1] = { w, h };
      if (!queued) { queued = true; queueMicrotask(() => { queued = false; setSizesVer((v) => v + 1); }); }
    };
    renderer.current = r;
    setRend(r);
    return () => { r.destroy(); if (renderer.current === r) renderer.current = null; setRend((c) => (c === r ? null : c)); };
  }, [doc]);

  // ---------------------------------------------------------------- geometry
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const measure = () => setView((v) => (v.w === el.clientWidth && v.h === el.clientHeight ? v : { w: el.clientWidth, h: el.clientHeight }));
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const pageW = pageWidth(view.w, zoom);
  const first = sizes.current[0] ?? LETTER;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const layout = useMemo<Layout>(() => buildLayout(doc ? sizes.current : [undefined], first, pageW), [doc, sizesVer, pageW]);
  const contentW = Math.max(view.w, pageW + 2 * PAD);

  // ---------------------------------------------------------------- scroll state and anchoring
  const scrollTop = useRef(0);
  const scrollLeft = useRef(0);
  const prev = useRef<{ layout: Layout; zoom: number; pageW: number } | null>(null);
  const focus = useRef<{ anchor: Anchor; y: number; x: number; fx: number } | null>(null);
  const restored = useRef(false);
  const lastPage = useRef(-1);

  const publish = useCallback((l: Layout, st: number, vh: number) => {
    const [f, t] = visibleRange(l, st, vh, vh * 1.5); // mount window: 1.5 screens either side
    setWin((w) => (w[0] === f && w[1] === t ? w : [f, t]));
    const vis = visibleRange(l, st, vh);
    const cur = currentPage(l, st, vh);
    renderer.current?.setOrder(renderOrder(vis, cur, l.tops.length));
    if (cur !== lastPage.current) { lastPage.current = cur; cb.current.onPage(cur + 1); }
  }, []);

  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el || !doc || view.h === 0) return;
    const old = prev.current;
    let target: number | null = null;
    let left: number | null = null;
    if (!restored.current) {
      restored.current = true;
      const pos = loadPosition(id);
      if (pos) target = scrollForAnchor(layout, { page: pos.page, frac: pos.frac }, 0, view.h);
    } else if (old && old.layout !== layout) {
      const zoomed = old.pageW !== layout.pageW;
      const f = zoomed ? focus.current : null;
      const off = f ? f.y : zoomed ? view.h / 2 : 0;
      const a = f ? f.anchor : anchorAt(old.layout, scrollTop.current, off);
      target = scrollForAnchor(layout, a, off, view.h);
      if (zoomed && f) left = Math.max(0, f.fx * (layout.pageW / old.pageW) - f.x);
    }
    if (content.current) { content.current.style.transform = ""; }
    focus.current = null;
    if (target != null && Math.abs(el.scrollTop - target) > 0.5) { el.scrollTop = target; }
    if (left != null) el.scrollLeft = left;
    scrollTop.current = el.scrollTop;
    scrollLeft.current = el.scrollLeft;
    prev.current = { layout, zoom: cb.current.zoom, pageW: layout.pageW };
    publish(layout, el.scrollTop, view.h);
    renderer.current?.dropCrispExcept(layout.pageW);
  }, [layout, doc, rend, view.h, id, publish]);

  // A jump to a page (outline entry, citation, thumbnail, search hit): scrolls (smoothly unless reduced motion) to its top.
  // While the pages' real sizes are still arriving (a first jump into an unread document) the target is re-asserted for a
  // moment, unless the reader moved on their own, so a citation lands on its page and not on where letter-sized guesses put it.
  const lastGoto = useRef(0);
  const want = useRef<{ page: number; until: number } | null>(null);
  const moved = useRef(false);
  useEffect(() => {
    const el = scroller.current, l = prev.current?.layout;
    if (!goto || !el || !l || !doc || goto.nonce === lastGoto.current) return;
    const first = lastGoto.current === 0;
    lastGoto.current = goto.nonce;
    const calm = typeof matchMedia !== "undefined" && matchMedia("(prefers-reduced-motion: reduce)").matches;
    moved.current = false;
    want.current = { page: goto.page - 1, until: performance.now() + 1500 };
    el.scrollTo({ top: scrollForAnchor(l, { page: goto.page - 1, frac: 0 }, 6, view.h), behavior: calm || first ? "auto" : "smooth" });
  }, [goto, doc, view.h, layout]);
  useEffect(() => {
    const el = scroller.current, w = want.current;
    if (!el || !w || moved.current || performance.now() > w.until) return;
    const top = scrollForAnchor(layout, { page: w.page, frac: 0 }, 6, view.h);
    if (Math.abs(el.scrollTop - top) > 2) el.scrollTo({ top, behavior: "auto" });
  }, [layout, view.h]);
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const mv = () => { moved.current = true; };
    el.addEventListener("wheel", mv, { passive: true });
    el.addEventListener("touchstart", mv, { passive: true });
    el.addEventListener("keydown", mv);
    return () => { el.removeEventListener("wheel", mv); el.removeEventListener("touchstart", mv); el.removeEventListener("keydown", mv); };
  }, []);

  // Scroll: rAF-throttled window + page indicator; crisp work pauses while flinging, text layers wait for rest.
  useEffect(() => {
    const el = scroller.current;
    if (!el || !doc) return;
    let raf = 0, idle: ReturnType<typeof setTimeout> | undefined, save: ReturnType<typeof setTimeout> | undefined;
    let lastY = el.scrollTop, lastT = performance.now();
    const onScroll = () => {
      scrollTop.current = el.scrollTop;
      scrollLeft.current = el.scrollLeft;
      const now = performance.now();
      const v = Math.abs(el.scrollTop - lastY) / Math.max(1, now - lastT);
      lastY = el.scrollTop; lastT = now;
      if (v > 2) renderer.current?.setPaused(true);
      setSettled((s) => (s ? false : s));
      if (!raf) raf = requestAnimationFrame(() => { raf = 0; const l = prev.current?.layout; if (l) publish(l, scrollTop.current, el.clientHeight); });
      clearTimeout(idle);
      idle = setTimeout(() => { renderer.current?.setPaused(false); setSettled(true); }, 120);
      clearTimeout(save);
      save = setTimeout(() => { const l = prev.current?.layout; if (l) savePosition(id, anchorAt(l, el.scrollTop, 0), cb.current.zoom); }, 250);
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      el.removeEventListener("scroll", onScroll);
      cancelAnimationFrame(raf); clearTimeout(idle); clearTimeout(save);
      const l = prev.current?.layout;
      if (l) savePosition(id, anchorAt(l, el.scrollTop, 0), cb.current.zoom);
    };
  }, [doc, id, publish]);

  // ---------------------------------------------------------------- zoom gestures
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    let live = 1, timer: ReturnType<typeof setTimeout> | undefined;
    const settle = () => {
      const l = prev.current?.layout;
      if (!l || live === 1) return;
      const f = focus.current;
      const factor = live;
      live = 1;
      if (!f) return;
      const next = clampZoom(cb.current.zoom * factor);
      if (next === cb.current.zoom) { if (content.current) content.current.style.transform = ""; focus.current = null; return; }
      cb.current.onZoom(next / cb.current.zoom);
    };
    const scaleAt = (factor: number, cx: number, cy: number) => {
      const l = prev.current?.layout;
      if (!l || !content.current) return;
      const r = el.getBoundingClientRect();
      const x = cx - r.left, y = cy - r.top;
      const lo = ZOOM_MIN / cb.current.zoom, hi = ZOOM_MAX / cb.current.zoom;
      const nextLive = Math.min(hi, Math.max(lo, live * factor));
      if (!focus.current) focus.current = { anchor: anchorAt(l, scrollTop.current, y), y, x, fx: scrollLeft.current + x };
      live = nextLive;
      const f = focus.current;
      content.current.style.transformOrigin = `${f.fx}px ${scrollTop.current + f.y}px`;
      content.current.style.transform = `scale(${live})`;
      clearTimeout(timer);
      timer = setTimeout(settle, 140);
    };
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return; // plain wheel scrolls
      e.preventDefault();
      scaleAt(Math.exp(-e.deltaY / 200), e.clientX, e.clientY);
    };
    const pts = new Map<number, { x: number; y: number }>();
    let base = 0;
    const two = () => { const [a, b] = [...pts.values()]; return a && b ? { d: Math.hypot(a.x - b.x, a.y - b.y), cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2 } : null; };
    const down = (e: PointerEvent) => { if (e.pointerType !== "touch") return; pts.set(e.pointerId, { x: e.clientX, y: e.clientY }); if (pts.size === 2) base = two()!.d; };
    const move = (e: PointerEvent) => {
      if (!pts.has(e.pointerId)) return;
      pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
      const t = pts.size === 2 ? two() : null;
      if (t && base > 0) { scaleAt(t.d / base, t.cx, t.cy); base = t.d; }
    };
    const up = (e: PointerEvent) => { pts.delete(e.pointerId); base = 0; if (pts.size < 2) { clearTimeout(timer); timer = setTimeout(settle, 60); } };
    // Safari trackpad pinch arrives as gesture events
    el.addEventListener("wheel", onWheel, { passive: false });
    el.addEventListener("pointerdown", down);
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
    return () => {
      clearTimeout(timer);
      el.removeEventListener("wheel", onWheel);
      el.removeEventListener("pointerdown", down);
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", up);
    };
  }, []);

  // Keyboard scrolling works on a focused scroller (arrows, space, PageUp/Down, Home/End); take focus when it opens.
  useEffect(() => { scroller.current?.focus({ preventScroll: true }); }, [doc]);

  // ---------------------------------------------------------------- pages
  const [f, t] = win;
  const pages = pagesToMount(!!(doc && rend), [f, t], layout.tops.length);
  return (
    <div ref={scroller} className="files-pdf" data-inline={inline || undefined} tabIndex={0} role="document" aria-label="Document" aria-busy={!doc || undefined} onClick={(e) => e.stopPropagation()}>
      <div ref={content} className="files-pdf-doc" style={{ width: contentW, height: layout.total }}>
        {!doc && (
          // The skeleton has the page's shape (letter until the real size is known), so nothing moves when page 1 arrives.
          <div className="files-pdf-page" data-state="none" style={{ width: pageW, height: layout.heights[0] ?? Math.round(pageW * 1.294), top: PAD, left: Math.max(PAD, (contentW - pageW) / 2) }}>
            <span className="files-thumb-shimmer files-pdf-skeleton" />
          </div>
        )}
        {pages.map((i) => (
          <PdfPage key={i} n={i + 1} top={layout.tops[i]!} height={layout.heights[i]!} width={pageW} left={Math.max(PAD, (contentW - pageW) / 2)}
            size={sizes.current[i] ?? first} renderer={renderer} lib={lib} settled={settled} label={cb.current.pageLabel(i + 1)} highlight={highlight} />
        ))}
      </div>
    </div>
  );
});

const PdfPage = memo(function PdfPage({ n, top, height, width, left, size, renderer, lib, settled, label, highlight }: {
  n: number; top: number; height: number; width: number; left: number; size: PageSize;
  renderer: React.RefObject<PageRenderer | null>; lib: PdfJs | null; settled: boolean; label: string; highlight?: string;
}) {
  const slot = useRef<HTMLDivElement>(null);
  const text = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<"none" | "low" | "crisp" | "error">("none");
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const r = renderer.current, el = slot.current;
    if (!r || !el) return;
    setState("none");
    const hooks = { onLow: () => setState((s) => (s === "crisp" ? s : "low")), onCrisp: () => setState("crisp"), onError: () => setState("error") };
    return attempt ? r.retry(n, width, el, hooks) : r.mount(n, width, el, hooks);
  }, [renderer, n, width, attempt]);

  // The selectable text layer: only for a settled, crisp page.
  useEffect(() => {
    const tl = text.current, r = renderer.current;
    if (!tl || !r || !lib || state !== "crisp" || !settled) return;
    let cancelled = false;
    (async () => {
      const page = await r.textPage(n);
      if (cancelled) return;
      const scale = width / size.w;
      tl.replaceChildren();
      tl.style.setProperty("--total-scale-factor", String(scale));
      const layer = new lib.TextLayer({ textContentSource: page.streamTextContent(), container: tl, viewport: page.getViewport({ scale }) });
      await layer.render().catch(() => undefined);
      if (!cancelled && highlight) markHits(tl, highlight);
    })().catch(() => undefined);
    return () => { cancelled = true; tl.replaceChildren(); };
  }, [renderer, lib, state, settled, n, width, size.w, highlight]);

  return (
    <div className="files-pdf-page" data-state={state} data-drawn={state === "crisp" || undefined} data-page={n} style={{ width, height, top, left }} role="img" aria-label={label}>
      <div ref={slot} className="files-pdf-slot" />
      {state === "none" && <span className="files-thumb-shimmer files-pdf-skeleton" />}
      {state === "error" && <button type="button" className="files-pdf-retry" onClick={() => setAttempt((a) => a + 1)}>Retry</button>}
      <div ref={text} className="textLayer" />
    </div>
  );
});
