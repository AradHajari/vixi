// Guard: no user-visible "Nous" or "Hermes" ships in the terminal UI.
//
// Builds the TUI the way every shipped bundle is built (scripts/build/tui.mjs, which runs the brand
// plugin vixi/tui/esbuild-plugin.mjs) into a temporary directory, then checks every string literal and
// template part left in dist/entry.js. Anything naming Nous or Hermes outside ALLOWED fails, with the
// text. Also checks the art and tagline the plugin puts in, and that the unavailable-method matcher in
// the bundle still reads upstream backends and Vixi's (tests/vixi_brand/test_tui_contract.py checks the
// backend's own text against the same pattern).
//
// Run: node --test vixi/tui/  (needs the workspace dependencies: pnpm install --frozen-lockfile)
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { after, before, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

import { isThirdPartyCopy } from '../desktop/brand-transform.mjs'
import { brandTuiSource, isTuiBrandedSource, replaceBannerArt } from './esbuild-plugin.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const repo = path.resolve(here, '../..')
const ts = createRequire(path.join(repo, 'ui-tui/package.json'))('typescript')
// Same patterns as the desktop guard (vixi/desktop/visible-copy.test.mjs): not the Hermes 4 model family,
// identifiers, paths or handles, and not the French pronoun "Nous avons".
const NOUS = /\bNous\b(?! (?:avons|n['’]avons)\b)/
const HERMES = /(?<![@/.\w-])Hermes(?![\w]|\s?-?\d)/
const art = JSON.parse(readFileSync(path.join(repo, 'vixi/brand/terminal.json'), 'utf8'))

/** Shipped text allowed to keep a name, each with its reason. Matched against the whole literal. */
export const ALLOWED = new Map([
  // The third-party provider's display name, kept like "OpenRouter" (copy-rules.json kept_literals).
  ['Nous Portal', 'provider display name']
])

/** Every string literal and template part of a bundle, decoded (esbuild escapes non-ASCII text). */
function literals(code) {
  const sf = ts.createSourceFile('entry.js', code, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS)
  const out = []
  const visit = node => {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateHead(node) ||
        ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) {
      // Copy about the Nous Portal's billing (copy-rules.json third_party_copy) names it as such.
      out.push(isThirdPartyCopy(node, ts) ? node.text.replace(/\bNous[- ]Portal\b/g, '') : node.text)
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)
  return out
}

/** Every literal in a bundle that still names Nous or Hermes outside the allowlist. */
export function findings(texts) {
  const found = new Set()
  for (const text of texts) {
    if ((NOUS.test(text) || HERMES.test(text)) && !ALLOWED.has(text.trim())) {
      found.add(text.trim().replace(/\s+/g, ' ').slice(0, 160))
    }
  }
  return [...found]
}

describe('the built terminal UI', () => {
  let out
  let bundle
  let texts
  before(async () => {
    const { buildTui } = await import('../../scripts/build/tui.mjs')
    out = mkdtempSync(path.join(tmpdir(), 'vixi-tui-guard-'))
    const { entry } = await buildTui({ source: repo, out: path.join(out, 'tui') })
    bundle = readFileSync(entry, 'utf8')
    texts = literals(bundle)
  })
  after(() => { if (out) rmSync(out, { recursive: true, force: true }) })

  it('names neither Nous nor Hermes outside the allowlist', () => {
    const found = findings(texts)
    assert.equal(found.length, 0, `${found.length} shipped strings still name Nous or Hermes:\n${found.join('\n')}`)
  })

  it('draws the Vixi wordmark and mark and says the Vixi tagline', () => {
    for (const line of [...art.wordmark, ...art.mark]) assert.ok(texts.includes(line), line)
    assert.ok(texts.includes('Vixi AI · Say it once. Vixi handles the rest.'))
    assert.ok(texts.includes('Say it once. Vixi handles the rest.'))
    assert.ok(!texts.some(text => text.includes('Digital Gods')))
  })

  it('shows the vixi command in examples', () => {
    assert.ok(texts.some(text => text.includes('run `vixi doctor`')))
    assert.ok(!texts.some(text => text.includes('run `hermes ')))
  })

  it('names the product in lowercase status and help lines as vixi', () => {
    for (const text of ['summoning vixi…', 'exit vixi']) assert.ok(texts.includes(text), text)
    for (const text of ['summoning hermes…', 'exit hermes']) assert.ok(!texts.includes(text), text)
  })

  it('reads the unavailable-method answer of upstream and Vixi backends alike', () => {
    const source = bundle.match(/UNAVAILABLE_METHOD_RE = (\/.*\/);?\n/)[1]
    const pattern = new RegExp(source.slice(1, -1))
    for (const product of ['Hermes', 'Vixi']) {
      assert.match(`unknown method: groups.x — not available on this ${product} backend`, pattern)
    }
  })
})

describe('the brand plugin', () => {
  it('brands TUI, Ink and shared sources but never tests or dependencies', () => {
    assert.ok(isTuiBrandedSource('/r/ui-tui/src/components/branding.tsx'))
    assert.ok(isTuiBrandedSource('C:\\r\\ui-tui\\packages\\hermes-ink\\src\\ink.tsx'))
    assert.ok(isTuiBrandedSource('/r/apps/shared/src/i18n.ts'))
    for (const id of ['/r/ui-tui/src/__tests__/x.test.ts', '/r/ui-tui/src/x.test.tsx',
      '/r/node_modules/ink/build/index.js', '/r/apps/desktop/src/app.tsx', '/r/ui-tui/scripts/x.ts']) {
      assert.ok(!isTuiBrandedSource(id), id)
    }
  })

  it('applies the TUI rules: tagline, maker and product', () => {
    const src = [
      "export const a = { tagFull: 'Nous Research · Messenger of the Digital Gods', tagMid: 'Messenger of the Digital Gods' }",
      "const TAG_TINY = 'Nous Research'",
      "const name = 'Hermes Agent'",
      "const hint = 'exit and run `hermes setup` manually'",
      "spawn('hermes', ['update'])"
    ].join('\n')
    assert.equal(brandTuiSource(src, '/r/ui-tui/src/x.ts', path.join(repo, 'ui-tui')), [
      "export const a = { tagFull: 'Vixi AI · Say it once. Vixi handles the rest.', tagMid: 'Say it once. Vixi handles the rest.' }",
      "const TAG_TINY = 'Vixi AI'",
      "const name = 'Vixi'",
      "const hint = 'exit and run `vixi setup` manually'",
      "spawn('hermes', ['update'])"
    ].join('\n'))
  })

  it('fails loudly when upstream moves the banner art', () => {
    assert.throws(() => replaceBannerArt("const LOGO_ART = ['x']\n"), /CADUCEUS_ART not found/)
    const replaced = replaceBannerArt("const LOGO_ART = [\n  'H'\n]\nconst CADUCEUS_ART = [\n  'c'\n]\n")
    assert.ok(replaced.includes(JSON.stringify(art.wordmark)) && replaced.includes(JSON.stringify(art.mark)))
    assert.equal(art.mark.length, 15)
    assert.ok(art.mark.every(line => line.length === 28))
  })
})
