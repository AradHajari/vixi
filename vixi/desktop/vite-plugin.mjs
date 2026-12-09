// Vixi brand layer for the desktop renderer and the webapp (one Vite build serves both).
//
// Hooks, all build-time, none editing upstream sources:
//   1. copy:  brand names in string literals / JSX text (brand-transform.mjs)
//   2. theme: Vixi colours and faces on upstream's portal theme object (theme.ts)
//   3. css:   brand.css after upstream's stylesheets (fonts, accent, ink primitives)
//   4. html:  page title and font preloads
//   5. art:   upstream images swapped for Vixi art (assets.mjs): imports, CSS url()s and public/ files
// Each anchor is asserted: if upstream moves one, the build fails loudly instead of shipping half a brand.
import { copyFileSync, existsSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { bundleNousLeaks } from './bundle-brand.mjs'
import { DROPPED, FORBIDDEN_OUTPUT, OVERRIDES, PUBLIC_OVERRIDES, PUBLIC_RENAMES } from './assets.mjs'
import { ELECTRON_MAIN_RULE_GROUPS, isBrandedSource, rebrandColours, rebrandSource, rebrandText } from './brand-transform.mjs'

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
// Text the app imports `?raw` and shows as is: DESIGN.md, the design-system page's token sheets
// (tokens/*.css, whose comments it prints), the chat intro lines (.jsonl).
export const RAW_TEXT = /\/apps\/desktop\/(?:src\/.*\.(?:css|md|txt|jsonl?)|[^/]+\.md)$/
const IMAGE_IMPORT = /\.(?:avif|webp|png|jpe?g|gif|svg)(?:\?|$)/
// url(...) in a stylesheet, quoted or bare.
const CSS_URL = /url\(\s*(['"]?)([^'")]+?)\1\s*\)/g

/** The Vixi file for an upstream image (absolute path in, absolute posix path out), or null. */
export function vixiArtFor(file, appDir) {
  const to = OVERRIDES.get(posix(path.relative(appDir, file)))
  return to ? posix(path.join(here, to)) : null
}

/** Point a stylesheet's url()s at upstream art to the Vixi files instead (relative to the stylesheet). */
export function rewriteCssArt(css, file, appDir) {
  return css.replace(CSS_URL, (match, quote, url) => {
    if (/^(?:data:|[a-z]+:|\/\/|#)/i.test(url)) return match
    const bare = url.split(/[?#]/)[0]
    const target = bare.startsWith('@/') ? path.join(appDir, 'src', bare.slice(2)) : path.resolve(path.dirname(file), bare)
    const art = vixiArtFor(target, appDir)
    if (!art) return match
    let rel = posix(path.relative(path.dirname(file), art))
    if (!rel.startsWith('.')) rel = `./${rel}`
    return `url(${quote}${rel}${quote})`
  })
}

const escapeRegExp = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** Point source references to renamed public/ files at their Vixi name ('nous-girl.png' → 'vixi-mark.png'). */
export function renamePublicRefs(code) {
  let out = code
  for (const [from, to] of PUBLIC_RENAMES) {
    const name = escapeRegExp(from.replace(/^public\//, ''))
    out = out.replace(new RegExp(`(?<=['"\`/])${name}(?=['"\`?#])`, 'g'), to.replace(/^public\//, ''))
  }
  return out
}

/** A JSON value without its `_comment` notes. */
export function withoutComments(value) {
  if (Array.isArray(value)) return value.map(withoutComments)
  if (!value || typeof value !== 'object') return value
  return Object.fromEntries(Object.entries(value).filter(([key]) => key !== '_comment').map(([key, item]) => [key, withoutComments(item)]))
}

/** Output paths (relative, posix) no Vixi build may ship: upstream mascot or Nous-named files. */
export function forbiddenOutputs(outDir) {
  const found = []
  const walk = dir => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      const rel = posix(path.relative(outDir, full))
      if (entry.isDirectory()) walk(full)
      else if (FORBIDDEN_OUTPUT.test(rel)) found.push(rel)
    }
  }
  walk(outDir)
  return found
}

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
    async resolveId(source, importer, options) {
      if (!importer || !IMAGE_IMPORT.test(source)) return null
      const resolved = await this.resolve(source, importer, { ...options, skipSelf: true })
      if (!resolved) return null
      const [file, query] = resolved.id.split('?')
      const art = vixiArtFor(file, appDir)
      return art ? (query ? `${art}?${query}` : art) : null
    },
    configureServer(server) {
      // Dev: the URLs of replaced public files answer with the Vixi file; dropped ones are gone.
      server.middlewares.use((req, res, next) => {
        const entry = `public/${decodeURIComponent((req.url ?? '').split('?')[0]).replace(/^\/+/, '')}`
        const renamed = [...PUBLIC_RENAMES].find(([, to]) => to === entry)?.[0]
        if (renamed) {
          res.setHeader('Content-Type', 'image/png')
          res.end(readFileSync(path.join(appDir, renamed)))
          return
        }
        const art = PUBLIC_OVERRIDES.get(entry)
        if (art) {
          res.setHeader('Content-Type', 'image/jpeg')
          res.end(readFileSync(path.join(here, art)))
          return
        }
        if (DROPPED.some(dropped => entry === dropped || entry.startsWith(`${dropped}/`))) {
          res.statusCode = 404
          res.end()
          return
        }
        next()
      })
    },
    writeBundle(options) {
      // Build: public/ is copied verbatim into the output; Vixi's files go over it.
      const outDir = options.dir
      if (!outDir) return
      for (const [from, to] of PUBLIC_OVERRIDES) {
        const target = path.join(outDir, from.replace(/^public\//, ''))
        if (!existsSync(target)) this.error(`vixi-brand: ${from} is not in the build output (upstream moved it; update vixi/desktop/assets.mjs)`)
        copyFileSync(path.join(here, to), target)
      }
      for (const dropped of DROPPED) rmSync(path.join(outDir, dropped.replace(/^public\//, '')), { recursive: true, force: true })
      for (const [from, to] of PUBLIC_RENAMES) {
        const source = path.join(outDir, from.replace(/^public\//, ''))
        if (!existsSync(source)) this.error(`vixi-brand: ${from} is not in the build output (upstream moved it; update vixi/desktop/assets.mjs)`)
        copyFileSync(source, path.join(outDir, to.replace(/^public\//, '')))
        rmSync(source, { force: true })
      }
      // The desktop renderer and the webapp ship no upstream mascot and no Nous-named file.
      const forbidden = forbiddenOutputs(outDir)
      if (forbidden.length) this.error(`vixi-brand: the build output ships upstream brand files: ${forbidden.join(', ')}`)
      const leaks = Object.entries(bundleNousLeaks(outDir))
      if (leaks.length) this.error(`vixi-brand: the build output names Nous: ${leaks.map(([file, found]) => `${file}: ${found[0]}`).join('; ')} (vixi/desktop/bundle-brand.mjs)`)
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
      // Text shown as is (`?raw`: DESIGN.md, the token sheets the design-system page prints): prose only.
      if (!file.includes('/node_modules/')) {
        if (/\/apps\/desktop\/src\/.*\.jsonl?$/.test(file) || (id.includes('?raw') && RAW_TEXT.test(file))) {
          out = rebrandText(out)
        } else if (/\/apps\/desktop\/src\/.*\.css$/.test(file)) {
          out = rebrandColours(rewriteCssArt(out, file, appDir))
        }
      }
      if (isBrandedSource(file)) {
        const branded = rebrandSource(out, file, appDir)
        if (branded !== null) out = branded
      }
      if (/\/apps\/desktop\/src\/.*\.[mc]?[jt]sx?$/.test(file)) out = renamePublicRefs(out)
      // The renderer reads the rule set at run time (catalog-copy.ts); its notes stay out of the bundle.
      if (file.endsWith('/vixi/brand/copy-rules.json')) out = JSON.stringify(withoutComments(JSON.parse(out)))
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
