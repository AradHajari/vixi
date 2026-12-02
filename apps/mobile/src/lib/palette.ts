// The colors that carry text, as plain data (no react-native import) so a test can hold them to WCAG AA.
// theme.ts builds `colors` from these. Change a value here and palette.test.ts says if text becomes unreadable.
export const PALETTE = {
  // Mirrors packages/ui/src/styles/globals.css (the web tokens). `muted` = --muted, `faint` = --faint-text.
  light: {
    ink: "#0B0B10", inkFg: "#FFFFFF", fill: "#0B0B10", fillFg: "#FFFFFF", bubble: "#5B4FF5", bubbleFg: "#FFFFFF", canvas: "#F2F2F5", paper: "#FFFFFF", mist: "#F5F5F7", cloud: "#FBFBFD", line: "#E6E6EB",
    muted: "#6E6E73", faint: "#6E6E73", iris: "#5B4FF5", accentStrong: "#4A3EE0", accentText: "#FFFFFF",
    success: "#1DB46F", warn: "#F5A524", danger: "#E5484D",
    successText: "#0B7342", warnText: "#8A5A0B", dangerText: "#B42328", dangerStrong: "#C22F35", go: "#13804D",
  },
  dark: {
    ink: "#F5F5F7", inkFg: "#0B0B10", fill: "#D9D9DE", fillFg: "#0B0B10", bubble: "#28205E", bubbleFg: "#E8E8EA", canvas: "#000000", paper: "#000000", mist: "#0B0B0F", cloud: "#14141A", line: "#33333E",
    muted: "#A1A1AA", faint: "#8E8E96", iris: "#9D90FF", accentStrong: "#B3A9FF", accentText: "#0B0B10",
    success: "#3DD68C", warn: "#F5B84A", danger: "#FF6369",
    successText: "#3DD68C", warnText: "#F5B84A", dangerText: "#FF6369", dangerStrong: "#C22F35", go: "#13804D",
  },
} as const;
export type Scheme = keyof typeof PALETTE;

/** Hex "#RRGGBB" to WCAG relative luminance. */
export function luminance(hex: string): number {
  const h = hex.replace("#", "");
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
export function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}
/** Blend `fg` at opacity `a` over `bg` (how the *Soft tints land on paper). */
export function over(fg: string, bg: string, a: number): string {
  const p = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  const f = p(fg), b = p(bg);
  return "#" + f.map((c, i) => Math.round(c * a + b[i]! * (1 - a)).toString(16).padStart(2, "0")).join("");
}
