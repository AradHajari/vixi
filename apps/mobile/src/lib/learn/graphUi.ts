// Small pieces of the interactive graph UI that are worth testing: slider snapping and pinch/pan accumulation
// on top of the shared pan/zoom math in @hermes/client/edu.
import { pan, zoom, type View } from "@hermes/client/edu";

/** Value for a slider thumb at fraction f (0..1), snapped to `step` and clamped. */
export function sliderValue(f: number, min: number, max: number, step?: number): number {
  const raw = min + Math.max(0, Math.min(1, f)) * (max - min);
  if (!step) return raw;
  const v = min + Math.round((raw - min) / step) * step;
  const decimals = Math.max(0, -Math.floor(Math.log10(step) + 1e-9));
  return Number(Math.min(max, Math.max(min, v)).toFixed(Math.min(10, decimals + 1)));
}
export const sliderFraction = (v: number, min: number, max: number) => (max > min ? Math.max(0, Math.min(1, (v - min) / (max - min))) : 0);

/** Slider value as shown: 2, 0.5, −1.2 */
export function sliderLabel(v: number, step?: number): string {
  const decimals = step ? Math.max(0, Math.min(4, -Math.floor(Math.log10(step) + 1e-9))) : 2;
  return v.toFixed(decimals).replace(/^-/, "−");
}

/**
 * One gesture frame: the view at gesture start, total translation and scale since then, and the focal point.
 * Computing from the start view (not frame to frame) keeps a long gesture free of drift.
 */
export function gestureView(start: View, w: number, h: number, g: { dx: number; dy: number; scale: number; fx: number; fy: number }): View {
  const moved = pan(start, g.dx, g.dy, w, h);
  const s = Math.max(0.05, Math.min(50, g.scale || 1));
  return s === 1 ? moved : zoom(moved, s, g.fx, g.fy, w, h);
}
