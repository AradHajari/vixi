/**
 * One stroke system for every line icon (Icon, Glyph x2, UiGlyph, LearnGlyph).
 * 1.7 for rail / default (>= 20px) icons, 1.6 for small inline icons (<= 16px).
 * Callers may still pass an explicit strokeWidth for a deliberate emphasis (check marks, spinners).
 */
export const ICON_STROKE = 1.7;
export const ICON_STROKE_SM = 1.6;

const SMALL = new Set(["3", "3.5", "4"]); // tailwind size-N (N * 4px <= 16px)

/** Stroke width for an icon from its Tailwind size class (`size-4`, `size-3.5`, ...) or an explicit pixel size. */
export function iconStroke(className?: string, px?: number): number {
  if (px !== undefined) return px <= 16 ? ICON_STROKE_SM : ICON_STROKE;
  const m = /(?:^|\s)size-(\d+(?:\.\d+)?)(?=\s|$)/.exec(className ?? "");
  return m && SMALL.has(m[1]!) ? ICON_STROKE_SM : ICON_STROKE;
}
