"use client";
// Card chrome shared by math graphs (GraphView) and data charts (ChartView): theme colours that follow the app live,
// the title bar with its action buttons, full screen with Escape, "Copy image" (PNG to the clipboard, or a download)
// and the small hover label.
import { useEffect, useLayoutEffect, useState, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { cx } from "../../ui";
import { useT } from "../../i18n/provider";
import { LearnGlyph } from "../ui/glyphs";
import { svgMarkup } from "./logic";
import { useBackClose } from "../../../lib/back-stack";

export interface ThemeColors { bg: string; text: string; muted: string; faint: string; grid: string; axis: string; palette: string[] }
// The calm palette: the accent first (a single curve or series reads as "the" data), then ink, then neutrals and
// quieter steps of the accent. No rainbow: series are told apart by tone, the legend and the tooltip.
export const LIGHT_PALETTE = ["#5b4ff5", "#0b0b10", "#8e8e96", "#a8a1fa", "#c4c4cc", "#3a30b8"];
export const DARK_PALETTE = ["#9d90ff", "#ececf1", "#8e8e96", "#6a5fd6", "#55555e", "#c9c2ff"];

/** Literal colours (not CSS vars) so the exported PNG looks like the screen. Follows the app theme live. */
export function useThemeColors(): ThemeColors {
  const read = (): ThemeColors => {
    if (typeof document === "undefined") return { bg: "#14141a", text: "#ececf1", muted: "#a1a1aa", faint: "#76767f", grid: "#26262e", axis: "#76767f", palette: DARK_PALETTE };
    const cs = getComputedStyle(document.documentElement);
    const v = (n: string, d: string) => cs.getPropertyValue(n).trim() || d;
    const light = document.documentElement.dataset.theme === "light";
    const base = light ? LIGHT_PALETTE : DARK_PALETTE;
    return {
      bg: v("--surface", light ? "#ffffff" : "#14141a"), text: v("--text", "#ececf1"), muted: v("--muted", "#a1a1aa"), faint: v("--faint", "#76767f"),
      grid: v("--border", "#26262e"), axis: v("--faint", "#76767f"), palette: base,
    };
  };
  const [c, setC] = useState<ThemeColors>(read);
  useEffect(() => {
    setC(read());
    const mo = new MutationObserver(() => setC(read()));
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    return () => mo.disconnect();
  }, []);
  return c;
}

/** Measured width of a box (ResizeObserver), for SVGs drawn at their real pixel size. */
export function useWidth(box: RefObject<HTMLElement | null>, initial = 560, remount?: unknown): number {
  const [width, setWidth] = useState(initial);
  // Measure before the first paint, so a chart never draws at the default width and then jumps to its real size.
  useLayoutEffect(() => {
    const w = Math.floor(box.current?.getBoundingClientRect().width ?? 0);
    if (w > 0) setWidth(w);
  }, [box, remount]);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => { const w = Math.floor(e!.contentRect.width); if (w > 0) setWidth(w); });
    ro.observe(el);
    return () => ro.disconnect();
  }, [box, remount]); // `remount`: the box moves to another DOM node when the card goes full screen
  return width;
}

/** Full-screen state: Escape (and Android Back) closes it, and the viewport height is tracked while it is open. */
export function useFullScreen(): { full: boolean; setFull: (f: boolean | ((f: boolean) => boolean)) => void; vh: number } {
  const [full, setFull] = useState(false);
  const [vh, setVh] = useState(800);
  useBackClose(full, () => setFull(false));
  useEffect(() => {
    if (!full) return;
    setVh(window.innerHeight);
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setFull(false); };
    const onResize = () => setVh(window.innerHeight);
    document.addEventListener("keydown", onKey);
    window.addEventListener("resize", onResize);
    return () => { document.removeEventListener("keydown", onKey); window.removeEventListener("resize", onResize); };
  }, [full]);
  return { full, setFull, vh };
}

/** A short status line in the title bar ("Image copied") that clears itself. */
export function useFlash(): [string | null, (s: string) => void] {
  const [status, setStatus] = useState<string | null>(null);
  const flash = (s: string) => { setStatus(s); setTimeout(() => setStatus((x) => (x === s ? null : x)), 1800); };
  return [status, flash];
}

async function renderPng(svg: SVGSVGElement, o: { width: number; height: number; bg: string }): Promise<Blob> {
  const { width, height, bg } = o;
  const scale = 2;
  const markup = svgMarkup(svg.innerHTML, width, height, bg);
  const img = new Image();
  const url = URL.createObjectURL(new Blob([markup], { type: "image/svg+xml" }));
  try {
    await new Promise<void>((res, rej) => { img.onload = () => res(); img.onerror = () => rej(new Error("render failed")); img.src = url; });
    const canvas = document.createElement("canvas");
    canvas.width = width * scale; canvas.height = height * scale;
    const ctx = canvas.getContext("2d")!;
    ctx.scale(scale, scale);
    ctx.drawImage(img, 0, 0, width, height);
    const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, "image/png"));
    if (!blob) throw new Error("no image");
    return blob;
  } finally { URL.revokeObjectURL(url); }
}

/** A safe file name from a title ("Revenue by quarter" -> "Revenue_by_quarter"). */
export const fileStem = (title: string, fallback = "graph") => title.replace(/[^\p{L}\p{N}.-]+/gu, "_").replace(/^_+|_+$/g, "").slice(0, 60) || fallback;

function saveBlob(blob: Blob, name: string) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 30_000);
}

/** Renders the SVG to a 2× PNG and puts it on the clipboard, or downloads it when the clipboard refuses. */
export function useCopyImage(svgRef: RefObject<SVGSVGElement | null>, o: { width: number; height: number; title: string; bg: string; flash: (s: string) => void }) {
  const t = useT("app.learn.graph");
  return async () => {
    const svg = svgRef.current;
    if (!svg) return;
    const { title, flash } = o;
    try {
      const blob = await renderPng(svg, o);
      try {
        await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
        flash(t("imageCopied"));
      } catch {
        saveBlob(blob, `${fileStem(title)}.png`);
        flash(t("imageDownloaded"));
      }
    } catch { flash(t("imageFailed")); }
  };
}

/** Download PNG / SVG / CSV of a chart (the file names come from the title). */
export function useDownloads(svgRef: RefObject<SVGSVGElement | null>, o: { width: number; height: number; title: string; bg: string; flash: (s: string) => void }) {
  const t = useT("app.learn.graph");
  const { title, flash } = o;
  return {
    png: async () => {
      const svg = svgRef.current;
      if (!svg) return;
      try { saveBlob(await renderPng(svg, o), `${fileStem(title)}.png`); flash(t("more.downloaded")); } catch { flash(t("imageFailed")); }
    },
    svg: () => {
      const svg = svgRef.current;
      if (!svg) return;
      saveBlob(new Blob([svgMarkup(svg.innerHTML, o.width, o.height, o.bg)], { type: "image/svg+xml" }), `${fileStem(title)}.svg`);
      flash(t("more.downloaded"));
    },
    csv: (text: string) => {
      saveBlob(new Blob(["\uFEFF", text], { type: "text/csv;charset=utf-8" }), `${fileStem(title)}.csv`);
      flash(t("more.downloaded"));
    },
  };
}

/** Header controls of a graph / chart card: the system icon button. */
export const ctrlBtn = "icon-btn";

/** The header every graph, chart and their skeletons share: neutral tile, title, then status and controls. */
export function VisualHead({ title, children }: { title: ReactNode; children?: ReactNode }) {
  return (
    <div className="flex min-h-[52px] items-center gap-3 py-2 pe-2 ps-4">
      <span className="tile tile-sm text-muted" aria-hidden><LearnGlyph name="chart" /></span>
      {title}
      {children}
    </div>
  );
}

/**
 * The card around a graph or chart (`.card`, radius 16): header (tile, title, status, `actions`, Copy image, Full
 * screen), the drawing, and an optional footer. In full screen it becomes a dialog over the page: a sheet on the
 * scrim on desktop, the whole screen on phones.
 */
export function VisualFrame({ title, status, full, setFull, onCopy, actions, children, footer, hint, testId = "graph" }: {
  title: string; status: string | null; full: boolean; setFull: (f: boolean | ((f: boolean) => boolean)) => void;
  onCopy: () => void; actions?: ReactNode; children: ReactNode; footer?: ReactNode; hint?: string; testId?: string;
}) {
  const t = useT("app.learn.graph");
  const frame = (
    <div className={cx(full ? "vx-fade fixed inset-0 z-50 flex flex-col bg-[var(--scrim)] sm:p-6" : "my-3")} data-testid={testId} role={full ? "dialog" : undefined} aria-modal={full || undefined} aria-label={full ? title : undefined}>
      <div className={cx("card overflow-hidden", full && "mx-auto flex w-full max-w-6xl flex-1 flex-col max-sm:rounded-none max-sm:border-0 max-sm:pt-[env(safe-area-inset-top)] sm:shadow-[var(--e-3)]")}>
        <VisualHead title={<p className="min-w-0 flex-1 truncate text-sm font-semibold" data-testid="graph-title">{title}</p>}>
          {status && <span role="status" className="vx-fade shrink-0 text-xs text-muted">{status}</span>}
          <div className="no-print flex shrink-0 items-center">
            {actions}
            <button type="button" className={ctrlBtn} aria-label={t("copyImage")} title={t("copyImage")} onClick={onCopy}><LearnGlyph name="copy" /></button>
            <button type="button" className={ctrlBtn} aria-label={full ? t("exitFullScreen") : t("fullScreen")} title={full ? t("exitFullScreen") : t("fullScreen")} onClick={() => setFull((f) => !f)}><LearnGlyph name={full ? "collapse" : "expand"} /></button>
          </div>
        </VisualHead>
        {children}
        {footer}
      </div>
      {!full && hint && <p className="mt-1.5 px-1 text-xs text-faint-text max-sm:hidden">{hint}</p>}
    </div>
  );
  // Full screen leaves the chat thread (whose animated ancestors would trap a fixed box) and sits on the page itself.
  return full && typeof document !== "undefined" ? createPortal(frame, document.body) : frame;
}

export function HoverLabel({ x, y, w, label, colors }: { x: number; y: number; w: number; label: string; colors: ThemeColors }) {
  const tw = Math.min(w - 8, label.length * 6.6 + 14);
  const left = x + 10 + tw > w ? x - 10 - tw : x + 10;
  const top = Math.max(4, y - 30);
  return (
    <g>
      <rect x={left} y={top} width={tw} height={22} rx={6} fill={colors.bg} stroke={colors.grid} />
      <text x={left + 7} y={top + 15} fill={colors.text} fontSize={11.5} fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace" data-testid="graph-hover-label">{label}</text>
    </g>
  );
}
