// Pure helpers for the interactive graph (unit tested in logic.test.ts). The render model itself comes from
// buildGraph in @hermes/client/edu, shared with mobile.
import type { GraphSpec } from "@hermes/protocol";
import { GRAPH_PALETTE, type View } from "@hermes/client/edu";

/** Wheel delta → zoom factor (> 1 zooms in). Trackpads send small deltas, mice ~100 per notch. */
export function wheelFactor(deltaY: number, deltaMode = 0): number {
  const px = deltaMode === 1 ? deltaY * 16 : deltaMode === 2 ? deltaY * 400 : deltaY;
  const clamped = Math.max(-300, Math.min(300, px));
  return Math.exp(-clamped * 0.0022);
}

/** Two-finger distance change → zoom factor. */
export function pinchFactor(prevDist: number, nextDist: number): number {
  if (!(prevDist > 0) || !(nextDist > 0)) return 1;
  return Math.max(0.5, Math.min(2, nextDist / prevDist));
}

/** Keeps views sane: no zooming past 1e-6 or 1e7 units per axis. */
export function clampView(v: View): View | null {
  const sx = v.x[1] - v.x[0], sy = v.y[1] - v.y[0];
  if (![...v.x, ...v.y].every(Number.isFinite)) return null;
  if (sx < 1e-6 || sy < 1e-6 || sx > 1e7 || sy > 1e7) return null;
  return v;
}

/** Initial slider values from the spec. */
export function sliderDefaults(spec: GraphSpec): Record<string, number> {
  return Object.fromEntries((spec.sliders ?? []).map((s) => [s.name, s.value]));
}

/** "2", "0.1", "-1.25": as many decimals as the step needs. */
export function formatSlider(value: number, step = 0.1): string {
  const decimals = Math.max(0, Math.min(6, Math.ceil(-Math.log10(step) - 1e-9)));
  const s = value.toFixed(decimals);
  return s === "-0" || /^-0\.0*$/.test(s) ? s.slice(1) : s;
}

/** Spec colours the model gave by default are swapped for the theme palette (readable on dark and light). */
export function themedColor(specColor: string | undefined, modelColor: string, index: number, palette: readonly string[]): string {
  if (specColor) return specColor;
  const i = (GRAPH_PALETTE as readonly string[]).indexOf(modelColor);
  return palette[(i >= 0 ? i : index) % palette.length] ?? modelColor;
}

/** Legend rows: items with a label (curves, points, vectors), in order. */
export function legendItems(spec: GraphSpec): Array<{ index: number; label: string }> {
  return spec.items.flatMap((it, index) => ("label" in it && it.label ? [{ index, label: it.label }] : []));
}

/** Default height for a given width: a calm 16:10-ish box, never too tall in chat. */
export function graphHeight(width: number, full = false, viewportH = 800, compact = false): number {
  if (full) return Math.max(240, viewportH - 220);
  // Inside a card the chart is one block among others: lower and wider.
  if (compact) return Math.round(Math.max(180, Math.min(260, width * 0.45)));
  return Math.round(Math.max(220, Math.min(420, width * 0.62)));
}

/** Chart box height: a pie is a calm square-ish card, other charts use the graph box. */
export function chartHeight(width: number, full = false, viewportH = 800, type = "bar", compact = false): number {
  if (full) return Math.max(240, viewportH - 260);
  if (type === "pie") return Math.round(Math.max(180, Math.min(compact ? 240 : 320, width * (compact ? 0.45 : 0.62))));
  return graphHeight(width, false, viewportH, compact);
}

/** A model colour that the browser can paint, else null (the palette is used). */
export function cssColor(c: string | undefined): string | null {
  if (!c) return null;
  try { return typeof CSS !== "undefined" && CSS.supports?.("color", c) ? c : null; } catch { return null; }
}

/** Serialises an <svg> element tree for export (adds the namespace and an explicit size). */
export function svgMarkup(inner: string, width: number, height: number, background: string): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><rect width="100%" height="100%" fill="${background}"/>${inner}</svg>`;
}
