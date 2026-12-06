"use client";
// A ```mermaid fence in a reply. The Mermaid engine (large) is imported on the first diagram, never on app load.
// Safe: securityLevel "strict" (labels sanitised, no click handlers, no scripts), `%%{init}` directives are removed,
// no HTML labels (so the SVG exports cleanly), the text it draws comes only from the fence. Theme-aware (follows the
// app theme live), zoom / pan / full screen, copy image, download SVG / PNG, the source one tap away, and the plain
// source with a calm note when the diagram can't be drawn.
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { useT } from "../../i18n/provider";
import { guessDiagramHeight } from "./parse";
import { Skeleton, cx } from "../../ui";
import { LearnGlyph } from "../../learn/ui/glyphs";
import { VisualFrame, ctrlBtn, useFlash, useFullScreen, useThemeColors } from "../../learn/graph/frame";

type Mermaid = typeof import("mermaid").default;
let engine: Promise<Mermaid> | null = null;
const loadMermaid = () => (engine ??= import("mermaid").then((m) => m.default).catch((e) => { engine = null; throw e; }));

/** The source without `%%{init: …}` directives (the app themes the diagram; a model can't loosen the config). */
export function cleanMermaid(src: string): string {
  return src.replace(/%%\{[\s\S]*?\}%%/g, "").replace(/^\s*\n/, "").trimEnd();
}

/**
 * Defense-in-depth SVG sanitizer for Mermaid output (FE-017):
 * strips script/foreignObject/iframe/object/embed tags, inline on* event handlers, and javascript:/vbscript:/data:text/html URIs
 * even if mermaid's own sanitizer has a bypass.
 */
export function sanitizeSvgMarkup(svg: string): string {
  let clean = svg
    .replace(/<(script|foreignObject|iframe|object|embed)\b[^>]*>[\s\S]*?<\/\1>/gi, "")
    .replace(/<(script|foreignObject|iframe|object|embed)\b[^>]*\/?>/gi, "")
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "")
    .replace(/\b(xlink:href|href)\s*=\s*(["'])\s*(?:javascript:|vbscript:|data:text\/html)[^"']*\2/gi, "");
  if (typeof DOMParser !== "undefined") {
    try {
      const doc = new DOMParser().parseFromString(clean, "image/svg+xml");
      if (!doc.querySelector("parsererror")) {
        doc.querySelectorAll("script,foreignObject,iframe,object,embed").forEach((el) => el.remove());
        doc.querySelectorAll("*").forEach((el) => {
          for (const attr of Array.from(el.attributes)) {
            const name = attr.name.toLowerCase();
            const val = attr.value.trim().toLowerCase();
            if (name.startsWith("on")) {
              el.removeAttribute(attr.name);
            } else if ((name === "href" || name === "xlink:href") && /^(javascript|vbscript):|^data:text\/html/.test(val)) {
              el.removeAttribute(attr.name);
            }
          }
        });
        clean = new XMLSerializer().serializeToString(doc.documentElement);
      }
    } catch {
      // Fall back to the regex-sanitized markup if DOMParser is unavailable in a minimal test environment.
    }
  }
  return clean;
}

/** Readable text colour on a filled node: near-white on a dark fill, near-black on a light one. */
export function inkOn(hex: string): string {
  const m = /^#([0-9a-f]{6})/i.exec(hex.trim());
  if (!m) return "#111111";
  const n = parseInt(m[1]!, 16);
  return ((n >> 16) * 0.299 + ((n >> 8) & 255) * 0.587 + (n & 255) * 0.114) < 140 ? "#ffffff" : "#111111";
}

const FONT = "ui-sans-serif, system-ui, -apple-system, sans-serif";
let renderSeq = 0;
let configured = "";

async function draw(src: string, dark: boolean, vars: Record<string, string>): Promise<{ svg: string }> {
  const mermaid = await loadMermaid();
  const key = `${dark}|${Object.values(vars).join()}`;
  if (configured !== key) {
    mermaid.initialize({
      startOnLoad: false, securityLevel: "strict", theme: "base", fontFamily: FONT, htmlLabels: false,
      flowchart: { htmlLabels: false, useMaxWidth: true }, sequence: { useMaxWidth: true }, gantt: { useMaxWidth: true },
      themeVariables: { darkMode: dark, fontFamily: FONT, ...vars },
    });
    configured = key;
  }
  const clean = cleanMermaid(src);
  // parse() fails without touching the page; render() on bad input would leave its own error graphic in the document.
  await mermaid.parse(clean);
  const id = `mmd-${++renderSeq}`;
  try { const out = await mermaid.render(id, clean); return { svg: sanitizeSvgMarkup(out.svg) }; } finally { document.getElementById(`d${id}`)?.remove(); document.getElementById(id)?.remove(); }
}

/** A wide graph is never shrunk below 60% of its drawn size: past that its labels stop being readable, so the card scrolls sideways
 *  instead (a phone, a long left-to-right flow). Undefined when the graph fits or its size is unknown. */
export function legibleWidth(svg: string): number | undefined {
  const w = Number(/viewBox="[\d.\-]+ [\d.\-]+ ([\d.]+) [\d.]+"/.exec(svg)?.[1]);
  return Number.isFinite(w) && w > 0 ? Math.round(w * 0.6) : undefined;
}

function svgSize(svg: SVGSVGElement): { w: number; h: number } {
  const vb = svg.viewBox?.baseVal;
  if (vb && vb.width && vb.height) return { w: vb.width, h: vb.height };
  const r = svg.getBoundingClientRect();
  return { w: Math.max(1, r.width), h: Math.max(1, r.height) };
}

function serialize(svg: SVGSVGElement, bg: string): { markup: string; w: number; h: number } {
  const { w, h } = svgSize(svg);
  const clone = svg.cloneNode(true) as SVGSVGElement;
  clone.setAttribute("xmlns", "http://www.w3.org/2000/svg");
  clone.setAttribute("width", String(Math.ceil(w)));
  clone.setAttribute("height", String(Math.ceil(h)));
  clone.style.removeProperty("max-width");
  const rect = document.createElementNS("http://www.w3.org/2000/svg", "rect");
  rect.setAttribute("width", "100%"); rect.setAttribute("height", "100%"); rect.setAttribute("fill", bg);
  clone.insertBefore(rect, clone.firstChild);
  return { markup: new XMLSerializer().serializeToString(clone), w, h };
}

function save(blob: Blob, name: string) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 30_000);
}

async function toPng(svg: SVGSVGElement, bg: string): Promise<Blob> {
  const { markup, w, h } = serialize(svg, bg);
  const img = new Image();
  const url = URL.createObjectURL(new Blob([markup], { type: "image/svg+xml" }));
  try {
    await new Promise<void>((res, rej) => { img.onload = () => res(); img.onerror = () => rej(new Error("render failed")); img.src = url; });
    const scale = 2;
    const canvas = document.createElement("canvas");
    canvas.width = Math.ceil(w * scale); canvas.height = Math.ceil(h * scale);
    const ctx = canvas.getContext("2d")!;
    ctx.scale(scale, scale);
    ctx.drawImage(img, 0, 0, w, h);
    const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, "image/png"));
    if (!blob) throw new Error("no image");
    return blob;
  } finally { URL.revokeObjectURL(url); }
}

export function MermaidSkeleton({ source = "" }: { source?: string }) {
  const t = useT("app.markdown");
  return (
    <div className="card my-3 overflow-hidden" data-testid="mermaid-skeleton" aria-busy="true" aria-label={t("rich.drawingDiagram")}>
      <div className="flex min-h-[52px] items-center gap-3 py-2 ps-4"><Skeleton className="h-3.5 w-32" /></div>
      <div className="skel !rounded-none" style={{ height: guessDiagramHeight(source) }} />
    </div>
  );
}

export function MermaidBlock({ source, streaming }: { source: string; streaming: boolean }) {
  const t = useT("app.markdown");
  const colors = useThemeColors();
  const { full, setFull } = useFullScreen();
  const [status, flash] = useFlash();
  const [state, setState] = useState<{ svg: string } | { error: string } | null>(null);
  const [showSource, setShowSource] = useState(false);
  const [zoom, setZoom] = useState({ k: 1, x: 0, y: 0 });
  const host = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; y: number; ox: number; oy: number } | null>(null);
  const uid = useId();
  const dark = useMemo(() => {
    // Dark when the page background is dark: read the luminance of the themed surface colour.
    const m = /^#([0-9a-f]{6})$/i.exec(colors.bg.trim());
    if (m) { const n = parseInt(m[1]!, 16); return ((n >> 16) * 0.299 + ((n >> 8) & 255) * 0.587 + (n & 255) * 0.114) < 128; }
    return typeof document !== "undefined" && document.documentElement.dataset.theme !== "light";
  }, [colors.bg]);
  const vars = useMemo(() => ({
    background: colors.bg, primaryColor: colors.palette[0]! + "22", primaryTextColor: colors.text, primaryBorderColor: colors.palette[0]!,
    lineColor: colors.muted, secondaryColor: colors.grid, tertiaryColor: colors.bg, textColor: colors.text, mainBkg: colors.palette[0]! + "22",
    nodeBorder: colors.palette[0]!, clusterBkg: colors.bg, clusterBorder: colors.grid, edgeLabelBackground: colors.bg, titleColor: colors.text,
    // mindmap / timeline sections: one solid palette colour per branch with a text colour that reads on it (the base theme derives
    // near-black fills on a dark page)
    ...Object.fromEntries(Array.from({ length: 12 }, (_, i) => {
      const c = colors.palette[i % colors.palette.length]!;
      return [[`cScale${i}`, c], [`cScaleLabel${i}`, inkOn(c)], [`cScaleInv${i}`, c], [`cScalePeer${i}`, c], [`git${i}`, c], [`gitBranchLabel${i}`, inkOn(c)]];
    }).flat()),
    noteBkgColor: colors.grid, noteTextColor: colors.text, actorBkg: colors.palette[0]! + "22", actorBorder: colors.palette[0]!, actorTextColor: colors.text, signalColor: colors.muted, signalTextColor: colors.text,
  }), [colors]);

  useEffect(() => {
    if (streaming) return;
    let live = true;
    draw(source, dark, vars).then((r) => { if (live) setState({ svg: r.svg }); }, (e: unknown) => { if (live) setState({ error: e instanceof Error ? e.message : String(e) }); });
    return () => { live = false; };
  }, [source, dark, vars, streaming]);

  const svgEl = () => host.current?.querySelector("svg") ?? null;
  const copy = useCallback(async () => {
    const svg = svgEl();
    if (!svg) return;
    try {
      const blob = await toPng(svg, colors.bg);
      try { await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]); flash(t("rich.imageCopied")); }
      catch { save(blob, "diagram.png"); flash(t("rich.imageDownloaded")); }
    } catch { flash(t("rich.imageFailed")); }
  }, [colors.bg, flash, t]);
  const downloadSvg = () => { const svg = svgEl(); if (svg) { save(new Blob([serialize(svg, colors.bg).markup], { type: "image/svg+xml" }), "diagram.svg"); flash(t("rich.imageDownloaded")); } };
  const downloadPng = async () => { const svg = svgEl(); if (!svg) return; try { save(await toPng(svg, colors.bg), "diagram.png"); flash(t("rich.imageDownloaded")); } catch { flash(t("rich.imageFailed")); } };

  if (streaming || !state) return <MermaidSkeleton source={source} />;
  if ("error" in state) {
    return (
      <div className="md-mermaid-error my-3" data-testid="mermaid-error">
        <pre className="md-mermaid-src max-h-64 overflow-auto"><code>{source}</code></pre>
        <p role="alert" dir="auto" className="mt-2 flex items-start gap-1.5 px-1 text-fs-13 text-danger-text"><LearnGlyph name="info" className="mt-0.5 size-3.5 shrink-0" />{t("rich.diagramError")}</p>
      </div>
    );
  }
  const step = (f: number) => setZoom((z) => ({ ...z, k: Math.min(6, Math.max(0.4, z.k * f)) }));
  const actions = (
    <>
      <button type="button" className={ctrlBtn} aria-label={t("rich.zoomOut")} title={t("rich.zoomOut")} onClick={() => step(1 / 1.25)}><LearnGlyph name="minus" /></button>
      <button type="button" className={ctrlBtn} aria-label={t("rich.zoomIn")} title={t("rich.zoomIn")} onClick={() => step(1.25)}><LearnGlyph name="plus" /></button>
      <button type="button" className={ctrlBtn} aria-label={t("rich.resetZoom")} title={t("rich.resetZoom")} onClick={() => setZoom({ k: 1, x: 0, y: 0 })} disabled={zoom.k === 1 && !zoom.x && !zoom.y}><LearnGlyph name="retry" /></button>
      <button type="button" className={ctrlBtn} aria-label={t("rich.downloadSvg")} title={t("rich.downloadSvg")} onClick={downloadSvg}><LearnGlyph name="download" /></button>
      <button type="button" className={ctrlBtn} aria-label={t("rich.downloadPng")} title={t("rich.downloadPng")} onClick={() => void downloadPng()}><LearnGlyph name="doc" /></button>
    </>
  );
  return (
    <VisualFrame
      title={t("rich.diagram")} status={status} full={full} setFull={setFull} onCopy={() => void copy()} actions={actions} testId="mermaid"
      footer={(
        <div className="border-t border-border px-2 py-1.5">
          <button type="button" className="btn btn-ghost btn-sm no-print" aria-expanded={showSource} aria-controls={`${uid}-src`} onClick={() => setShowSource((v) => !v)}>
            {showSource ? t("rich.hideSource") : t("rich.showSource")}
          </button>
          {showSource && <pre id={`${uid}-src`} className="md-mermaid-src vx-rise mx-2 mb-1.5 mt-1 max-h-72 overflow-auto"><code>{source}</code></pre>}
        </div>
      )}
    >
      <div
        ref={host} className={cx("md-mermaid border-t border-border", full && "min-h-0 flex-1")} data-full={full || undefined} role="img" aria-label={t("rich.diagramAria")} tabIndex={0}
        onWheel={(e) => { if (e.ctrlKey || e.metaKey) { e.preventDefault(); step(e.deltaY < 0 ? 1.1 : 1 / 1.1); } }}
        onKeyDown={(e) => { if (e.key === "+" || e.key === "=") step(1.25); else if (e.key === "-") step(1 / 1.25); else if (e.key === "0") setZoom({ k: 1, x: 0, y: 0 }); }}
        onPointerDown={(e) => { if (zoom.k > 1) { drag.current = { x: e.clientX, y: e.clientY, ox: zoom.x, oy: zoom.y }; e.currentTarget.setPointerCapture(e.pointerId); } }}
        onPointerMove={(e) => { const d = drag.current; if (d) setZoom((z) => ({ ...z, x: d.ox + e.clientX - d.x, y: d.oy + e.clientY - d.y })); }}
        onPointerUp={() => { drag.current = null; }}
      >
        <div className="md-mermaid-stage" style={{ minWidth: legibleWidth(state.svg), transform: `translate(${zoom.x}px, ${zoom.y}px) scale(${zoom.k})`, cursor: zoom.k > 1 ? "grab" : undefined }} dangerouslySetInnerHTML={{ __html: state.svg }} />
      </div>
    </VisualFrame>
  );
}
