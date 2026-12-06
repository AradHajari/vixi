// Guard: no user-visible "Nous" or "Hermes" ships in the legacy web dashboard (web/ → hermes_cli/web_dist).
//
// Builds web/ with its own Vite config (brand layer included) into a scratch directory, then reads what
// ships: the page (index.html) and every string literal, template part and JSX-compiled text in the emitted
// JavaScript, the bundled design system and vendors included. Anything matching outside ALLOWED fails,
// naming the chunk and the text. Identifiers, property keys and comments are not shipped copy and are not
// read, the same rules as vixi/desktop/visible-copy.test.mjs.
import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { after, before, describe, it } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { HERMES, NOUS } from '../desktop/visible-names.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const repo = path.resolve(here, '../..')
const webDir = path.join(repo, 'web')
const requireWeb = createRequire(path.join(webDir, 'package.json'))
const ts = requireWeb('typescript')

/** Shipped text allowed to keep a name, each with its reason. Matched against the whole literal. */
export const ALLOWED = new Map([
  // The third-party provider's display name, kept like "OpenRouter" (brand-transform.mjs KEPT_LITERALS).
  ['Nous Portal', 'provider display name']
])

const isKey = node => {
  const parent = node.parent
  if (!parent) return false
  if ((ts.isPropertyAssignment(parent) || ts.isMethodDeclaration(parent) || ts.isPropertyDeclaration(parent)) && parent.name === node) return true
  if (ts.isElementAccessExpression(parent) && parent.argumentExpression === node) return true
  if (ts.isImportDeclaration(parent) || ts.isExportDeclaration(parent)) return true
  return ts.isCallExpression(parent) && parent.arguments[0] === node && parent.expression.kind === ts.SyntaxKind.ImportKeyword
}

/** String literals and template parts of an emitted chunk that name Nous or Hermes. */
function namedLiterals(code, file) {
  if (!(NOUS.test(code) || HERMES.test(code))) return []
  const sf = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS)
  const out = []
  const visit = node => {
    const isText = ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateHead(node) ||
      ts.isTemplateMiddle(node) || ts.isTemplateTail(node)
    if (isText && !isKey(node) && (NOUS.test(node.text) || HERMES.test(node.text)) && !ALLOWED.has(node.text.trim())) {
      out.push(node.text.trim().replace(/\s+/g, ' ').slice(0, 160))
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)
  return out
}

/** Build web/ the way scripts/build/web.mjs does (its Vite config, its public dir) into `outDir`. */
async function buildDashboard(outDir) {
  const { build } = await import(pathToFileURL(requireWeb.resolve('vite')).href)
  await build({
    root: webDir,
    configFile: path.join(webDir, 'vite.config.ts'),
    configLoader: 'runner',
    cacheDir: path.join(outDir, '.vite-cache'),
    logLevel: 'silent',
    build: { outDir: path.join(outDir, 'dist'), emptyOutDir: true }
  })
  return path.join(outDir, 'dist')
}

/** Every shipped string of a built dashboard that still names Nous or Hermes, as `file: text`. */
export function findings(dist) {
  const found = []
  const html = readFileSync(path.join(dist, 'index.html'), 'utf8').replace(/<script\b[^>]*>[^<]*<\/script>/g, '')
  html.split('\n').forEach((line, i) => {
    if (NOUS.test(line) || HERMES.test(line)) found.push(`index.html:${i + 1}: ${line.trim()}`)
  })
  for (const name of readdirSync(path.join(dist, 'assets')).sort()) {
    if (!/\.m?js$/.test(name)) continue
    const code = readFileSync(path.join(dist, 'assets', name), 'utf8')
    for (const text of namedLiterals(code, name)) found.push(`assets/${name}: ${text}`)
  }
  return found
}

describe('web dashboard shipped copy', () => {
  let scratch
  let dist
  before(async () => {
    scratch = mkdtempSync(path.join(os.tmpdir(), 'vixi-web-copy-'))
    dist = await buildDashboard(scratch)
  })
  after(() => {
    if (scratch) rmSync(scratch, { recursive: true, force: true })
  })

  it('is titled Vixi', () => {
    assert.match(readFileSync(path.join(dist, 'index.html'), 'utf8'), /<title>Vixi\b[^<]*<\/title>/)
  })

  it('carries the Vixi theme and faces', () => {
    const assets = readdirSync(path.join(dist, 'assets'))
    const read = pattern => assets.filter(name => pattern.test(name)).map(name => readFileSync(path.join(dist, 'assets', name), 'utf8')).join('\n')
    assert.match(read(/\.js$/), /#5B4FF5/, 'the Vixi theme (vixi/web/theme.ts) is not in the bundle')
    assert.match(read(/\.css$/), /Inter Tight/, 'the Vixi faces (vixi/web/brand.css) are not in the stylesheet')
  })

  it('names the Nous Portal account card for what it is', () => {
    // System page: the Nous Portal provider's login, subscription and tool routing, never a Vixi account.
    const system = readdirSync(path.join(dist, 'assets')).filter(name => /^SystemPage-.*\.js$/.test(name))
    assert.equal(system.length, 1, 'SystemPage chunk not found')
    assert.match(readFileSync(path.join(dist, 'assets', system[0]), 'utf8'), /["`] ?Nous Portal["`]/)
  })

  it('names neither Nous nor Hermes outside the allowlist', () => {
    const found = findings(dist)
    assert.equal(found.length, 0, `${found.length} shipped strings still name Nous or Hermes:\n${found.join('\n')}`)
  })
})
