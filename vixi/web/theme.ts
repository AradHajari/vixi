// Vixi's look for the legacy web dashboard: Vixi colours and faces (vixi/brand/tokens.json) on upstream's
// built-in dashboard themes. Applied to upstream's BUILTIN_THEMES at build time by vixi/web/vite-plugin.mjs, so
// the theme picker, the theme provider and the embedded terminal all read Vixi values.
//
// The default theme becomes the Vixi theme, in light mode like the desktop app (brand rule) and with the
// desktop's colour values (vixi/desktop/theme.ts). The dashboard paints from three layers: the canvas
// (`background`), the ink that every text, border and filled control derives from (`midground`), and an
// invisible top layer; the iris accent goes on the shadcn-compat primary and focus ring. Its labels come from
// the shared copy rules (group `dashboard-themes`), so the picker and the server's theme list agree.
// The other presets keep their palettes; only their default face changes with the default theme's.
import type { DashboardTheme } from '@/themes/types'

import { vixiColors } from '../desktop/theme.ts'

const SYSTEM_SANS = 'system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif'

const VIXI_FONT_SANS = `"Inter", ${SYSTEM_SANS}`
const VIXI_FONT_DISPLAY = `"Inter Tight", "Inter", ${SYSTEM_SANS}`

/** The Vixi palette and overrides, shared by `default` and `default-large`. */
function applyLook(theme: DashboardTheme): void {
  theme.palette = {
    background: { hex: vixiColors.background, alpha: 1 },
    midground: { hex: vixiColors.foreground, alpha: 1 },
    foreground: { hex: vixiColors.foreground, alpha: 0 },
    warmGlow: 'rgba(91, 79, 245, 0.12)',
    noiseOpacity: 0
  }
  theme.colorOverrides = {
    ...theme.colorOverrides,
    card: vixiColors.card,
    popover: vixiColors.popover,
    primary: vixiColors.primary,
    primaryForeground: vixiColors.primaryForeground,
    ring: vixiColors.ring,
    destructive: vixiColors.destructive,
    destructiveForeground: vixiColors.destructiveForeground,
    success: '#1DB46F',
    warning: '#F5A524'
  }
  theme.seriesColors = { inputTokenAccent: vixiColors.foreground, outputTokenAccent: vixiColors.primary }
  theme.swatchColors = [vixiColors.foreground, vixiColors.primary, vixiColors.background]
  theme.terminalBackground = '#FBFBFD'
  theme.terminalForeground = vixiColors.foreground
  // A few notices tint their text with pale Tailwind shades made for upstream's dark canvas (the
  // deprecation banner's sky-200, warnings' amber-300, errors' red-300). On the light Vixi canvas they get
  // the deeper shade of the same hue. Theme CSS, so it applies only while a Vixi theme is active.
  theme.customCSS = `
    :root .text-sky-200 { color: #0369a1; }
    :root .text-amber-300 { color: #b45309; }
    :root .text-red-300 { color: #b91c1c; }
  `
}

/** Mutates upstream's built-in themes in place (module-level constants other modules import). */
export function applyVixiDashboardTheme(themes: Record<string, DashboardTheme>): void {
  const base = themes.default
  const large = themes['default-large']
  if (!base || !large) throw new Error('vixi-web-brand: the default dashboard themes were not found')

  // In place: upstream's presets share this typography object (nous-blue reads it too).
  Object.assign(base.typography, { fontSans: VIXI_FONT_SANS, fontDisplay: VIXI_FONT_DISPLAY, fontUrl: undefined })
  applyLook(base)

  large.typography = { ...large.typography, fontSans: VIXI_FONT_SANS, fontDisplay: VIXI_FONT_DISPLAY }
  applyLook(large)
}
