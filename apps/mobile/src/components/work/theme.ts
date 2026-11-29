// Work screens use the app's one design system (@/theme, @/components/ui). This file only keeps the older Work names
// (`useWorkTheme`, `useThemed`, `radius`, `space`, `font`, `shadow`) pointing at it, so nothing here defines a look.
import { useMemo } from "react";
import { colors, font as appFont, isDark, radius as appRadius, raise, space as appSpace } from "@/theme";

const build = () => ({
  dark: isDark,
  bg: colors.bg,
  card: colors.surface,
  sunk: colors.hover,
  raised: colors.surface3,
  line: colors.border,
  lineStrong: colors.borderStrong,
  text: colors.text,
  textInv: colors.fillFg,
  dim: colors.textDim,
  faint: colors.textFaint,
  accent: colors.accentStrong,
  accentSoft: colors.accentSoft,
  ok: colors.successText,
  okSoft: colors.successSoft,
  okSolid: colors.success,
  warn: colors.warnText,
  warnSoft: colors.warnSoft,
  bad: colors.dangerText,
  badSoft: colors.dangerSoft,
  overlay: colors.scrim,
});
export type WorkTheme = ReturnType<typeof build>;

let cached: WorkTheme | null = null;
/** The app palette under the Work names. Rebuilt when the appearance changes (the root layout remounts the UI then). */
export function useWorkTheme(): WorkTheme {
  if (!cached || cached.dark !== isDark || cached.bg !== colors.bg) cached = build();
  return cached;
}

/** Styles built from the theme, memoized per scheme. */
export function useThemed<T>(make: (t: WorkTheme) => T): { t: WorkTheme; s: T } {
  const t = useWorkTheme();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const s = useMemo(() => make(t), [t]);
  return { t, s };
}

export const space = appSpace;
/** The system radius scale under the older Work names. */
export const radius = { sm: appRadius.sm, md: appRadius.md, lg: appRadius.lg, xl: appRadius.xl, pill: appRadius.full };
export const font = { display: appFont.display, text: appFont.text };
/** Level-1 lift (the system's resting card). */
export const shadow = (_t?: WorkTheme) => raise as object;
