// Vixi brand layer for the desktop renderer and the webapp (one Vite build serves both).
//
// Hooks, all build-time, none editing upstream sources:
//   1. copy:  brand names in string literals / JSX text (brand-transform.mjs)
//   2. theme: Vixi colours and faces on upstream's portal theme object (theme.ts)
//   3. css:   brand.css after upstream's stylesheets (fonts, accent, ink primitives)
//   4. html:  page title and font preloads
// Each anchor is asserted: if upstream moves one, the build fails loudly instead of shipping half a brand.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { ELECTRON_MAIN_RULE_GROUPS, isBrandedSource, rebrandSource, rebrandText } from './brand-transform.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const posix = p => p.replaceAll('\\', '/')
const THEME_MODULE = posix(path.join(here, 'theme.ts'))
const BRAND_CSS = posix(path.join(here, 'brand.css'))

const PORTAL_THEME = /\/apps\/desktop\/src\/themes\/portal\.ts$/
const ENTRY = /\/apps\/desktop\/src\/main\.tsx$/
// Upstream paints non-Portal skins from the theme's own seeds and only its Portal palette with a navy
// tint. The Vixi theme replaces the Portal palette with neutral ink surfaces, so it takes upstream's
// custom-skin painting in dark mode (light Portal carries no navy): read from upstream's tokens at build time (never
// copied, so they follow upstream) and emitted in brand.css at a specificity above every mode block.
// Tailwind inlines tokens/*.css from disk, so a transform of color.css itself would never apply.
const CUSTOM_SKIN_BLOCK = /:root\[data-shell='portal'\]\[data-custom-skin\]\s*\{([^}]*)\}/

/** @param {{ appDir: string }} options */
export function vixiBrand({ appDir }) {
  const seen = { theme: false, entry: false, surfaces: false }
  let isBuild = false

  return {
    name: 'vixi-brand',
    enforce: 'pre',
    // Upstream's unit tests (vitest extends vite.config.ts) assert upstream copy; the brand applies to
    // dev and build only. vixi/desktop/*.test.mjs covers the layer itself.
    apply: () => !process.env.VITEST,
    configResolved(config) {
      isBuild = config.command === 'build'
    },
    transform(code, id) {
      const file = posix(id.split('?')[0])
      let out = code

      if (PORTAL_THEME.test(file)) {
        if (!/export const portalTheme\b/.test(out)) this.error('vixi-brand: portalTheme export not found in themes/portal.ts')
        out += `\nimport { applyVixiTheme as __vixiApplyTheme } from ${JSON.stringify(THEME_MODULE)}\n__vixiApplyTheme(portalTheme)\n`
        seen.theme = true
      }
      if (file === BRAND_CSS) {
        const tokens = readFileSync(path.join(appDir, 'src/app/redesign/tokens/color.css'), 'utf8')
        const block = tokens.match(CUSTOM_SKIN_BLOCK)
        if (!block) this.error('vixi-brand: custom-skin surface block not found in tokens/color.css')
        out += `\n/* Upstream's custom-skin surfaces (generated from tokens/color.css by vite-plugin.mjs). */\n:root:root:root[data-shell='portal'].dark {${block[1]}}\n`
        seen.surfaces = true
      }
      if (ENTRY.test(file)) {
        out += `\nimport ${JSON.stringify(BRAND_CSS)}\n`
        seen.entry = true
      }
      // Copy kept as data (chat intro lines, catalogs): JSON strings, the rules never touch quotes.
      // Markdown the app shows as text (the design-system page imports DESIGN.md?raw): prose only.
      if (/\/apps\/desktop\/[^/]+\.md$/.test(file) && id.includes('?raw')) {
        out = rebrandText(out)
      }
      if (/\/apps\/desktop\/src\/.*\.jsonl?$/.test(file) && !file.includes('/node_modules/')) {
        out = rebrandText(out)
      }
      // Markdown the app shows as text (DESIGN.md on the design-system page, imported `?raw`).
      if (id.endsWith('?raw') && /\/apps\/desktop\/[^/]+\.md$/.test(file)) {
        out = rebrandText(out)
      }
      if (isBrandedSource(file)) {
        const branded = rebrandSource(out, file, appDir)
        if (branded !== null) out = branded
      }
      return out === code ? null : { code: out, map: null }
    },
    // 'pre': before Vite rewrites asset hrefs, so upstream's preloads still match and ours gets hashed.
    transformIndexHtml: { order: 'pre', handler(html) {
      // HTML is transformed after buildEnd, so its anchor is asserted here.
      if (!/<title>[^<]*<\/title>/.test(html)) throw new Error('vixi-brand: <title> not found in index.html')
      let out = html.replace(/<title>[^<]*<\/title>/, '<title>Vixi</title>')
      // Preload Vixi's faces instead of upstream's (brand.css declares them).
      out = out.replace(/\s*<link rel="preload" as="font" type="font\/ttf" href="\/src\/fonts\/(Oswald|MonaSans)\.ttf" crossorigin \/>/g, '')
      const fontsHref = posix(path.relative(appDir, path.join(here, '../brand/fonts')))
      out = out.replace('</title>', `</title>\n    <link rel="preload" as="font" type="font/woff2" href="${fontsHref}/InterVariable.woff2" crossorigin />`)
      return out
    } },
    buildEnd(error) {
      if (error || !isBuild) return
      const missing = Object.entries(seen).filter(([, ok]) => !ok).map(([k]) => k)
      if (missing.length) this.error(`vixi-brand: anchors not applied: ${missing.join(', ')} (upstream moved them; update vixi/desktop/vite-plugin.mjs)`)
    }
  }
}

/** esbuild plugin for the Electron main/preload bundles: same copy rules, plus the log tag. */
export function vixiBrandEsbuild({ appDir }) {
  return {
    name: 'vixi-brand',
    setup(build) {
      // Either separator: esbuild hands Windows paths with backslashes. apps/shared is bundled into main too.
      build.onLoad({ filter: /[\\/]apps[\\/](desktop[\\/](electron|src)|shared[\\/]src)[\\/].*\.[mc]?tsx?$/ }, async args => {
        if (!isBrandedSource(args.path)) return undefined
        const { readFile } = await import('node:fs/promises')
        const code = await readFile(args.path, 'utf8')
        const branded = rebrandSource(code, args.path, appDir, ELECTRON_MAIN_RULE_GROUPS)
        if (branded === null) return undefined
        return { contents: branded, loader: args.path.endsWith('x') ? 'tsx' : 'ts' }
      })
    }
  }
}
