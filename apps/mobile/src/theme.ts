// Vixi AI design tokens (docs/brand/BRAND.md). Light is the default, dark is fully supported.
// This file mirrors the design system (docs/design/SYSTEM.md): colours from packages/ui/src/styles/globals.css, the
// radius / height / type / depth / motion scales from styles/system.css. Screens take every value from here.
// The palette objects below (`colors`, `type`, `depth`, `shadow`, `raise`) are mutated in place by `applyScheme` when the system
// appearance changes while the app is running. Styles built with `themed(() => StyleSheet.create(...))` rebuild on the
// next read; `useAppearance()` (root layout) returns a key the layout puts on the navigator only (navigation state lives
// above it, so the user keeps their place and back stack) and it waits while a run is in flight (lib/busy.ts).
import { useEffect, useRef, useState } from "react";
import { Appearance, AppState, Platform, StyleSheet, useColorScheme } from "react-native";
import { PALETTE } from "@/lib/palette";

const systemDark = (): boolean => {
  try { return Appearance.getColorScheme() === "dark"; } catch { return false; }
};
/** Live binding: importers see the current value after `applyScheme`. */
export let isDark = systemDark();

const palette = (dark: boolean) => PALETTE[dark ? "dark" : "light"];

const alpha = (hex: string, a: number) => hex + Math.round(a * 255).toString(16).padStart(2, "0");

const buildColors = (isDark: boolean) => {
  const brand = palette(isDark);
  const ink = isDark ? "#FFFFFF" : "#0B0B10";
  return {
  // brand
  ink: brand.ink,
  inkFg: brand.inkFg,
  /** `--fill`: the one primary action in a view, selected filter chips, send. Soft neutral in dark so nothing glares. */
  fill: brand.fill,
  fillFg: brand.fillFg,
  /** `--bubble`: the user's message, the one place the accent fills an area. */
  bubble: brand.bubble,
  bubbleFg: brand.bubbleFg,
  paper: brand.paper,
  mist: brand.mist,
  cloud: brand.cloud,
  line: brand.line,
  iris: brand.iris,
  irisSoft: alpha(brand.iris, isDark ? 0.15 : 0.1),
  // surfaces (`--canvas`, `--surface`, `--surface-2`, `--surface-3`)
  /** `--canvas`: the window. Pages are paper cards on it; the chat is a paper screen (`paper`). */
  canvas: brand.canvas,
  bg: brand.canvas,
  bgRaised: brand.cloud,
  surface: isDark ? brand.mist : "#FFFFFF",
  surface2: isDark ? brand.cloud : brand.mist,
  surface3: isDark ? "#1C1C23" : "#EBEBF0",
  /** `--float`: menus, sheets, toasts, the composer. Paper in light, a raised neutral in dark. */
  float: isDark ? "#1C1C23" : "#FFFFFF",
  border: brand.line,
  borderStrong: isDark ? "#363640" : "#D2D2D7",
  /** Neutral states: `--hairline`, `--hover` (soft fill of secondary buttons, tiles, search), `--pressed`, `--scrim`. */
  hairline: alpha(ink, isDark ? 0.1 : 0.08),
  hover: alpha(ink, isDark ? 0.07 : 0.05),
  pressed: alpha(ink, isDark ? 0.12 : 0.09),
  scrim: isDark ? "rgba(0,0,0,0.6)" : "rgba(11,11,16,0.28)",
  overlay: isDark ? "rgba(0,0,0,0.6)" : "rgba(11,11,16,0.28)",
  text: brand.ink,
  textDim: brand.muted,
  textFaint: brand.faint,
  /** `--faint`: placeholders and dots only, never text that must be read. */
  placeholder: isDark ? "#76767F" : "#86868B",
  accent: brand.iris,
  accentStrong: brand.accentStrong,
  accentText: brand.accentText,
  accentSoft: alpha(brand.iris, isDark ? 0.15 : 0.1),
  success: brand.success,
  successText: brand.successText,
  successSoft: alpha(brand.success, isDark ? 0.14 : 0.12),
  warning: brand.warn,
  warnText: brand.warnText,
  warnSoft: alpha(brand.warn, 0.14),
  danger: brand.danger,
  dangerSoft: alpha(brand.danger, isDark ? 0.14 : 0.1),
  dangerText: brand.dangerText,
  /** Filled red (badges, destructive fills) that holds white text at AA. */
  dangerStrong: brand.dangerStrong,
  info: "#5EC8FF",
  amber: brand.warn,
  // terminal blocks stay dark in both themes
  term: "#0B0B10",
  termLine: "#24242C",
  termText: "#E6E6EB",
  termDim: "#8A8A96",
  codeBg: isDark ? "#0F0F13" : "#F5F5F7",
  // prism spectrum: hairlines and progress only
  prism: ["#8B7CFF", "#5EC8FF", "#5FE3B0", "#FFB38A"] as const,
  /** Legacy "go" green. Green is never a button in the system: `Button kind="go"` draws the ink primary. Kept for done marks. */
  go: brand.go,
  goDown: "#0B6239",
  irisLine: alpha(brand.iris, 0.3),
  raiseLine: isDark ? "#363640" : "#D2D2D7",
  };
};
export const colors = buildColors(isDark);

// ---------- scales (docs/design/SYSTEM.md; values equal packages/ui/src/styles/system.css) ----------
/** Radius: 8 / 10 (small tiles) / 12 (menu rows) / 14 (fields) / 20 (cards, groups) / 24 / 28 (composer, sheets, dialogs). Buttons, chips and search are capsules (`full`). */
export const radius = {
  xs: 8, sm: 10, md: 12, field: 14, lg: 20, xl: 24, xxl: 28, composer: 28, sheet: 28, full: 999,
  /** The user bubble (24, with an 8 px tail corner). */ bubble: 24, tail: 8,
  /** Same as `full` (older name). */ pill: 999,
};
/** Width of a card or field outline: one device pixel on the web, a crisp thin line on phones. */
export const borderW = Platform.OS === "web" ? 1 : Math.max(StyleSheet.hairlineWidth, 0.5);
/** Control heights: 28 small, 32 chips and icon buttons, 36 default, 44 main actions and every touch target. */
export const height = { sm: 28, chip: 32, md: 36, lg: 44, row: 52 } as const;
/** Spacing on 4s: `space(4)` = 16. */
export const space = (n: number) => n * 4;
/** Text sizes: 12 caption, 13 secondary, 14 UI, 15 reading, 16 inputs and chat text on phones, 20 / 24 / 28 titles. */
export const size = { caption: 12, label: 13, ui: 14, read: 15, input: 16, h3: 20, h2: 24, h1: 28 } as const;
/** Weights as React Native has them: the web's 550 is 600 here, 650 is 700 on titles only where 600 reads thin. */
export const weight = { regular: "400", medium: "500", semibold: "600", bold: "700" } as const;
export { motionScale } from "@/lib/motionScale";
import { motionScale } from "@/lib/motionScale";
/** The arriving curve (`--ease-out`): cubic-bezier(.2,.8,.2,1). */
export const EASE = motionScale.out;

export const font = {
  text: Platform.select({ web: "Inter, -apple-system, system-ui, 'Segoe UI', Roboto, sans-serif", default: undefined }),
  display: Platform.select({ web: "'Inter Tight', Inter, -apple-system, system-ui, sans-serif", default: undefined }),
  mono: Platform.select({ ios: "Menlo", android: "monospace", web: "ui-monospace, 'SF Mono', Menlo, monospace", default: "monospace" }),
  math: Platform.select({ ios: "Times New Roman", android: "serif", web: "'Latin Modern Math', 'STIX Two Math', 'Cambria Math', 'Times New Roman', serif", default: "serif" }),
};

/**
 * Depth: three levels, each a hairline edge plus a wide, low shadow (`--e-1` paper on the canvas, `--e-2` popover and
 * floating control, `--e-3` sheet and modal). Dark keeps the hairline and drops the shadow at level 1.
 */
const level = (isDark: boolean, n: 1 | 2 | 3) => {
  const line = { borderWidth: StyleSheet.hairlineWidth, borderColor: alpha(isDark ? "#FFFFFF" : "#0B0B10", isDark ? 0.1 : n === 1 ? 0.07 : 0.1) };
  const web = isDark
    ? ["none", "0 12px 32px -8px rgba(0,0,0,0.7)", "0 32px 80px -16px rgba(0,0,0,0.85)"]
    : ["0 1px 2px rgba(11,11,16,0.04), 0 10px 28px -16px rgba(11,11,16,0.16)", "0 2px 6px -2px rgba(11,11,16,0.06), 0 16px 48px -12px rgba(11,11,16,0.26)", "0 8px 20px -6px rgba(11,11,16,0.12), 0 32px 80px -16px rgba(11,11,16,0.32)"];
  const native = [
    { shadowColor: "#0B0B10", shadowOpacity: isDark ? 0 : 0.07, shadowRadius: 12, shadowOffset: { width: 0, height: 6 }, elevation: isDark ? 0 : 2 },
    { shadowColor: isDark ? "#000000" : "#0B0B10", shadowOpacity: isDark ? 0.6 : 0.14, shadowRadius: 16, shadowOffset: { width: 0, height: 8 }, elevation: 6 },
    { shadowColor: isDark ? "#000000" : "#0B0B10", shadowOpacity: isDark ? 0.7 : 0.22, shadowRadius: 32, shadowOffset: { width: 0, height: 16 }, elevation: 16 },
  ];
  return { ...line, ...(Platform.select({ web: { boxShadow: web[n - 1] } as object, default: native[n - 1] }) as object) };
};
const buildDepth = (isDark: boolean) => ({ e1: level(isDark, 1), e2: level(isDark, 2), e3: level(isDark, 3) });
export const depth = buildDepth(isDark) as Record<"e1" | "e2" | "e3", Record<string, unknown>>;

/** Older names: `shadow.float` = level 2 without its hairline, `raise` = level 1 lift for a pending card. */
const noLine = (o: Record<string, unknown>) => { const { borderWidth: _w, borderColor: _c, ...rest } = o; return rest; };
const buildShadow = (isDark: boolean) => ({ float: noLine(level(isDark, 2)) });
export const shadow = buildShadow(isDark);
const buildRaise = (isDark: boolean) => noLine(level(isDark, 1));
export const raise = buildRaise(isDark) as Record<string, unknown>;

const buildType = () => ({
  /** 28 page title (large-title headers). */
  title: { fontSize: size.h1, lineHeight: 34, fontWeight: weight.bold, letterSpacing: -0.6, color: colors.text, fontFamily: font.display },
  /** 24 screen heading (empty chat, sheets with a hero). */
  title2: { fontSize: size.h2, lineHeight: 30, fontWeight: weight.bold, letterSpacing: -0.5, color: colors.text, fontFamily: font.display },
  /** 20 section heading, sheet title. */
  title3: { fontSize: size.h3, lineHeight: 26, fontWeight: weight.semibold, letterSpacing: -0.4, color: colors.text, fontFamily: font.display },
  /** Same as `title` (older name for the sign-in hero). */
  hero: { fontSize: size.h1, lineHeight: 34, fontWeight: weight.bold, letterSpacing: -0.6, color: colors.text, fontFamily: font.display },
  /** 16 card and row titles. */
  heading: { fontSize: size.input, lineHeight: 22, fontWeight: weight.semibold, letterSpacing: -0.2, color: colors.text, fontFamily: font.text },
  /** 16 / 24 chat answers and inputs on phones. */
  reading: { fontSize: size.input, lineHeight: 24, color: colors.text, fontFamily: font.text },
  /** 15 / 22 body text on pages. */
  body: { fontSize: size.read, lineHeight: 22, color: colors.text, fontFamily: font.text },
  /** 14 / 20 UI default (row titles, buttons). */
  ui: { fontSize: size.ui, lineHeight: 20, color: colors.text, fontFamily: font.text },
  /** 13 / 18 secondary lines and labels. */
  small: { fontSize: size.label, lineHeight: 18, color: colors.textDim, fontFamily: font.text },
  /** 12 / 16 captions. */
  caption: { fontSize: size.caption, lineHeight: 16, color: colors.textFaint, fontFamily: font.text },
  /** 12 semibold caption (older name). */
  tiny: { fontSize: size.caption, lineHeight: 16, color: colors.textDim, fontWeight: weight.semibold, fontFamily: font.text },
  mono: { fontFamily: font.mono, fontSize: size.label, color: colors.text },
});
export const type = buildType();

// ---------- live appearance ----------
let version = 0;
/** Switch every palette object to `dark` in place. Returns true when something changed. */
export function applyScheme(dark: boolean): boolean {
  if (dark === isDark) return false;
  isDark = dark;
  Object.assign(colors, buildColors(dark));
  Object.assign(depth, buildDepth(dark));
  Object.assign(shadow, buildShadow(dark));
  Object.assign(raise, buildRaise(dark));
  Object.assign(type, buildType());
  version++;
  return true;
}

/**
 * A StyleSheet that follows the appearance: the factory re-runs on the first read after `applyScheme`.
 * Use as `const styles = themed(() => StyleSheet.create({ ... }))`.
 */
export function themed<T extends object>(make: () => T): T {
  let built = -1;
  let cur!: T;
  const get = (): T => { if (built !== version) { cur = make(); built = version; } return cur; };
  return new Proxy({} as T, {
    get: (_t, k) => (get() as Record<PropertyKey, unknown>)[k],
    has: (_t, k) => k in get(),
    ownKeys: () => Reflect.ownKeys(get()),
    getOwnPropertyDescriptor: (_t, k) => {
      const d = Reflect.getOwnPropertyDescriptor(get(), k);
      return d ? { ...d, configurable: true } : undefined;
    },
  });
}

/**
 * Follow the system appearance while running. Returns a key that changes when the palette did; remount the UI on it.
 * iOS flips the scheme briefly while snapshotting for the app switcher, so changes are only applied while the app is
 * active, after a short settle, and the latest reported scheme wins.
 */
export function useAppearance(canApply: () => boolean = () => true): number {
  const scheme = useColorScheme();
  const [key, setKey] = useState(0);
  const latest = useRef(scheme);
  latest.current = scheme;
  useEffect(() => {
    let t: ReturnType<typeof setTimeout> | undefined;
    const apply = () => {
      if (AppState.currentState !== "active" || latest.current == null) return;
      // A streaming answer or an upload would be torn down by the re-theme: wait until it is done.
      if (latest.current !== (isDark ? "dark" : "light") && !canApply()) { t = setTimeout(apply, 1500); return; }
      if (applyScheme(latest.current === "dark")) setKey((k) => k + 1);
    };
    t = setTimeout(apply, 350);
    const sub = AppState.addEventListener("change", (st) => { if (st === "active") { clearTimeout(t); t = setTimeout(apply, 350); } });
    return () => { clearTimeout(t); sub.remove(); };
  }, [scheme]);
  return key;
}
