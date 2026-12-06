import tokens from '../../../brand/tokens.json'

/**
 * CSS custom properties generated from vixi/brand/tokens.json, the only source of Vixi colours,
 * fonts and radii. Nothing in the app restates a hex value.
 */

type Palette = Record<string, string>

function vars(palette: Palette): string {
  return Object.entries(palette)
    .map(([name, value]) => `--${name.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}:${value};`)
    .join('')
}

export function themeCss(): string {
  const { color, type, radius } = tokens
  const shared = [
    vars(color.semantic),
    `--logo-star:${color.logoStar};`,
    `--prism:linear-gradient(90deg,${color.prism.join(',')});`,
    `--font-display:"${type.display.family} Variable","${type.display.family}",-apple-system,system-ui,sans-serif;`,
    `--font-text:"${type.text.family} Variable","${type.text.family}",-apple-system,system-ui,sans-serif;`,
    `--display-weight:${type.display.weight};`,
    `--display-tracking:${type.display.tracking};`,
    `--radius-card:${radius.card}px;`,
    `--radius-control:${radius.control}px;`,
  ].join('')
  return `:root{${shared}${vars(color.light)}}@media (prefers-color-scheme: dark){:root{${vars(color.dark)}}}`
}

export function installTheme(): void {
  const style = document.createElement('style')
  style.textContent = themeCss()
  document.head.prepend(style)
}

export function isDark(): boolean {
  return window.matchMedia('(prefers-color-scheme: dark)').matches
}

/** The page background, for the native chrome behind the system bars. */
export function paperColor(): string {
  return isDark() ? tokens.color.dark.paper : tokens.color.light.paper
}
