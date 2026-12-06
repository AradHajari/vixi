// Vixi brand layer for the terminal UI (ui-tui), applied while scripts/build/tui.mjs bundles it.
//
// Build-time only, like the desktop layer (vixi/desktop/vite-plugin.mjs); upstream's TUI sources stay
// untouched:
//   1. copy: brand names in string literals, template text and JSX text, by the shared rule set
//      (vixi/brand/copy-rules.json, groups scoped 'all', 'renderer' and 'tui'), through the desktop's
//      transform (vixi/desktop/brand-transform.mjs)
//   2. art:  upstream's wordmark and caduceus in src/banner.ts become the Vixi wordmark and mark
//      (vixi/brand/terminal.json, shared with the classic CLI banner)
// The art anchors are asserted: if upstream moves them, the build fails instead of shipping Hermes art.
// `hermes --tui --dev` runs the sources through tsx and is not branded; every shipped bundle is.
// Guarded by vixi/tui/visible-copy.test.mjs.
import { readFile } from 'node:fs/promises'
import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { rebrandSource, TUI_RULE_GROUPS } from '../desktop/brand-transform.mjs'

const ART = JSON.parse(readFileSync(fileURLToPath(new URL('../brand/terminal.json', import.meta.url)), 'utf8'))

const posix = p => p.replaceAll('\\', '/')

// Upstream's art arrays: `const LOGO_ART = [ ... ]` and `const CADUCEUS_ART = [ ... ]`.
const ART_ANCHORS = { LOGO_ART: ART.wordmark, CADUCEUS_ART: ART.mark }
// The caduceus is coloured row by row (CADUC_GRADIENT): the mark keeps upstream's box and row count.
const CADUCEUS_ROWS = 15
const LOADERS = { ts: 'ts', mts: 'ts', cts: 'ts', tsx: 'tsx', js: 'js', mjs: 'js', cjs: 'js', jsx: 'jsx' }

/** Files the TUI bundle ships from source: the TUI, its Ink fork and the shared package; never tests. */
export function isTuiBrandedSource(id) {
  const file = posix(id.split('?')[0])
  if (!/\.(m?[jt]sx?)$/.test(file) || file.includes('/node_modules/')) return false
  if (/\.(test|spec|stories)\.[mc]?[jt]sx?$/.test(file) || /\/(__tests__|__fixtures__|e2e)\//.test(file)) return false
  return /\/(ui-tui\/(src|packages\/hermes-ink\/src)|apps\/shared\/src)\//.test(file)
}

/** Upstream's banner art replaced by Vixi's. Throws when an anchor is missing. */
export function replaceBannerArt(code) {
  if (ART.mark.length !== CADUCEUS_ROWS) throw new Error(`vixi-tui-brand: the mark must have ${CADUCEUS_ROWS} rows`)
  let out = code
  for (const [name, lines] of Object.entries(ART_ANCHORS)) {
    const anchor = new RegExp(`(const ${name} = )\\[[^\\]]*\\]`)
    if (!anchor.test(out)) throw new Error(`vixi-tui-brand: ${name} not found in ui-tui/src/banner.ts (upstream moved it; update vixi/tui/esbuild-plugin.mjs)`)
    out = out.replace(anchor, (_match, head) => `${head}${JSON.stringify(lines)}`)
  }
  return out
}

/** Brand one TUI source file: art first (banner.ts), then the copy rules. Returns the new source or null. */
export function brandTuiSource(code, file, fromDir) {
  let out = code
  if (/\/ui-tui\/src\/banner\.ts$/.test(posix(file))) out = replaceBannerArt(out)
  const branded = rebrandSource(out, file, fromDir, TUI_RULE_GROUPS)
  if (branded !== null) out = branded
  return out === code ? null : out
}

/** esbuild plugin for scripts/build/tui.mjs. */
export function vixiTuiBrand({ root }) {
  return {
    name: 'vixi-tui-brand',
    setup(build) {
      // A tree with upstream's banner must bundle it (else the art moved and Hermes art would ship);
      // a fixture graph without one (tests/hermes_cli/test_update_finish.py) has no art to replace.
      const bannerExpected = existsSync(`${root}/ui-tui/src/banner.ts`)
      let bannerSeen = false
      build.onStart(() => { bannerSeen = false })
      build.onLoad({ filter: /[\\/](ui-tui|apps[\\/]shared)[\\/].*\.[mc]?[jt]sx?$/ }, async args => {
        if (!isTuiBrandedSource(args.path)) return undefined
        if (/[\\/]ui-tui[\\/]src[\\/]banner\.ts$/.test(args.path)) bannerSeen = true
        const code = await readFile(args.path, 'utf8')
        const branded = brandTuiSource(code, args.path, root)
        if (branded === null) return undefined
        return { contents: branded, loader: LOADERS[args.path.split('.').pop()] }
      })
      build.onEnd(result => {
        if (result.errors.length === 0 && bannerExpected && !bannerSeen) {
          throw new Error('vixi-tui-brand: ui-tui/src/banner.ts was not bundled (upstream moved the art; update vixi/tui/esbuild-plugin.mjs)')
        }
      })
    }
  }
}
