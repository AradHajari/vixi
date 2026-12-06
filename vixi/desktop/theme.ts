// Vixi's look for the upstream "Portal" shell: Vixi colours (vixi/brand/tokens.json) on upstream's
// layout. Applied to upstream's portal theme object at build time by vixi/desktop/vite-plugin.mjs, so
// every surface that reads the theme (skin picker, boot palette, retint, custom-skin derivations) sees
// Vixi values. Light is the default mode (brand rule); dark is complete.
//
// Contrast: every foreground/background pair below meets WCAG AA (4.5:1) for body text; the primary
// on dark is the lightened iris, as upstream does with its blue.
import type { DesktopTheme } from '@/themes/types'

const FONT_FALLBACK = 'system-ui, -apple-system, "Segoe UI", sans-serif'

export const vixiColors: DesktopTheme['colors'] = {
  background: '#F5F5F7',
  foreground: '#0B0B10',
  card: '#FFFFFF',
  cardForeground: '#0B0B10',
  muted: '#ECECF0',
  mutedForeground: '#5E5E66',
  popover: '#FFFFFF',
  popoverForeground: '#0B0B10',
  primary: '#5B4FF5',
  primaryForeground: '#FFFFFF',
  secondary: '#ECECF0',
  secondaryForeground: '#1D1D23',
  accent: '#ECECF0',
  accentForeground: '#0B0B10',
  border: '#E6E6EB',
  input: '#D2D2D9',
  ring: '#5B4FF5',
  destructive: '#C3343A',
  destructiveForeground: '#FFFFFF',
  sidebarBackground: '#EFEFF2',
  sidebarBorder: '#E6E6EB',
  userBubble: '#ECECF0',
  userBubbleBorder: '#E6E6EB'
}

export const vixiDarkColors: NonNullable<DesktopTheme['darkColors']> = {
  background: '#0B0B0F',
  foreground: '#F5F5F7',
  card: '#16161C',
  cardForeground: '#F5F5F7',
  muted: '#1C1C22',
  mutedForeground: '#A1A1AA',
  popover: '#121217',
  popoverForeground: '#F5F5F7',
  primary: '#9D90FF',
  primaryForeground: '#0B0B10',
  secondary: '#1F1F26',
  secondaryForeground: '#F5F5F7',
  accent: '#22222A',
  accentForeground: '#F5F5F7',
  border: '#26262E',
  input: '#34343D',
  ring: '#9D90FF',
  destructive: '#F2878B',
  destructiveForeground: '#0B0B10',
  sidebarBackground: '#08080B',
  sidebarBorder: '#18181D',
  userBubble: '#16161C',
  userBubbleBorder: '#16161C'
}

/** Mutates upstream's portal theme in place (it is a module-level constant other modules import). */
export function applyVixiTheme(theme: DesktopTheme): void {
  theme.label = 'Vixi'
  theme.description = 'The Vixi look: calm light surfaces, ink text and one iris accent'
  theme.colors = vixiColors
  theme.darkColors = vixiDarkColors
  theme.typography = {
    ...theme.typography,
    fontSans: `"Inter", ${FONT_FALLBACK}`,
    fontUrl: '',
    lineHeight: '1.5',
    letterSpacing: '0'
  }
  theme.customCSS = `
    :root {
      --ui-bg-chrome: var(--theme-background-seed);
      --ui-bg-elevated: var(--theme-elevated-seed);
      --portal-skin-window: #EFEFF2;
    }
    :root.dark {
      --portal-skin-window: #08080B;
    }
  `
}
