// Guard: no user-visible "Nous" or "Hermes" ships in the desktop app or webapp.
//
// Scans what the build ships, the way the build makes it: every app source the brand layer transforms
// (renderer, Electron main, shared; locale files included) is run through rebrandSource, then every
// string literal, template part and JSX text left in it is checked. JSON data under src/ is checked
// after rebrandText, as vite-plugin.mjs applies it, and so is DESIGN.md (shown raw on the
// design-system page). Anything matching outside ALLOWED fails, naming the file and the text.
// Comments and identifiers are not shipped copy and are not read.
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

import { isBrandedSource, isThirdPartyCopy, rebrandSource, rebrandText } from './brand-transform.mjs'
import { RAW_TEXT } from './vite-plugin.mjs'
import { HERMES, NOUS } from './visible-names.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const repo = path.resolve(here, '../..')
const appDir = path.join(repo, 'apps/desktop')
const ts = createRequire(path.join(appDir, 'package.json'))('typescript')

export { HERMES, NOUS }

/** Shipped text allowed to keep a name, each with its reason. Matched against the whole literal. */
export const ALLOWED = new Map([
  // The third-party provider's display name, kept like "OpenRouter" (brand-transform.mjs KEPT_LITERALS).
  ['Nous Portal', 'provider display name'],
  // The credit to the project Vixi is based on, in Settings > About only (apps/desktop/src/vixi/upstream-credit.tsx).
  ['Vixi is based on Hermes Agent by Nous Research (MIT).', 'upstream credit'],
  ['https://github.com/NousResearch/hermes-agent', 'upstream credit link']
])

const THIRD_PARTY_NAME = /\bNous[- ]Portal\b/g
// Who builds, reviews or verifies upstream's plugins (copy-rules.json upstream-credit): the one name credit lines use.
export const UPSTREAM_CREDIT_NAME = /\bNous Research \(Hermes Agent\)/g

function* walk(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      if (entry.name !== 'node_modules') yield* walk(full)
    } else {
      yield full
    }
  }
}

function isModuleSpecifier(node) {
  const parent = node.parent
  if (!parent) return false
  if (ts.isImportDeclaration(parent) || ts.isExportDeclaration(parent) || ts.isExternalModuleReference(parent)) return true
  if (ts.isLiteralTypeNode(parent)) return true
  return ts.isCallExpression(parent) && parent.arguments[0] === node &&
    (parent.expression.kind === ts.SyntaxKind.ImportKeyword ||
      (ts.isIdentifier(parent.expression) && parent.expression.text === 'require'))
}

function literals(code, file) {
  const kind = file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS
  const sf = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true, kind)
  const out = []
  const visit = node => {
    const isText = ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateHead(node) ||
      ts.isTemplateMiddle(node) || ts.isTemplateTail(node) || node.kind === ts.SyntaxKind.JsxText
    if (isText && !isModuleSpecifier(node)) {
      const text = node.kind === ts.SyntaxKind.JsxText ? node.getText(sf) : node.text
      out.push({ text, line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1, thirdParty: isThirdPartyCopy(node, ts) })
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)
  return out
}

/** Every shipped string that still names Nous or Hermes, as `file:line: text`. */
export function findings() {
  const found = []
  for (const root of ['apps/desktop/src', 'apps/desktop/electron', 'apps/shared/src']) {
    for (const file of walk(path.join(repo, root))) {
      const rel = path.relative(repo, file).replaceAll('\\', '/')
      if (/^apps\/desktop\/src\/.*\.jsonl?$/.test(rel)) {
        rebrandText(readFileSync(file, 'utf8')).split('\n').forEach((line, i) => {
          if (NOUS.test(line) || HERMES.test(line)) found.push(`${rel}:${i + 1}: ${line.trim().slice(0, 160)}`)
        })
        continue
      }
      if (!isBrandedSource(file)) continue
      const code = readFileSync(file, 'utf8')
      const branded = rebrandSource(code, file, appDir) ?? code
      for (const { text, line, thirdParty } of literals(branded, file)) {
        // Copy about the Nous Portal's billing or uploads (copy-rules.json third_party_copy) names it as such.
        const credited = text.replace(UPSTREAM_CREDIT_NAME, '')
        const shown = thirdParty ? credited.replace(THIRD_PARTY_NAME, '') : credited
        if (!(NOUS.test(shown) || HERMES.test(shown)) || ALLOWED.has(text.trim())) continue
        found.push(`${rel}:${line}: ${text.trim().replace(/\s+/g, ' ').slice(0, 160)}`)
      }
    }
  }
  // Files the app imports `?raw` and shows as text (DESIGN.md, the token sheets the design-system page
  // prints with their comments): read as the plugin hands them over, branded only where RAW_TEXT applies.
  for (const file of rawImports()) {
    const rel = path.relative(repo, file).replaceAll('\\', '/')
    const raw = readFileSync(file, 'utf8')
    const shown = RAW_TEXT.test(file.replaceAll('\\', '/')) ? rebrandText(raw) : raw
    shown.split('\n').forEach((line, i) => {
      if (NOUS.test(line) || HERMES.test(line)) found.push(`${rel}:${i + 1}: ${line.trim().slice(0, 160)}`)
    })
  }
  return found
}

/** Every local file a renderer source imports `?raw` (plain imports and `import.meta.glob` patterns). */
export function rawImports() {
  const files = new Set()
  for (const file of walk(path.join(appDir, 'src'))) {
    if (!isBrandedSource(file)) continue
    const code = readFileSync(file, 'utf8')
    const specs = [
      ...[...code.matchAll(/['"](\.{1,2}\/[^'"]+)\?raw['"]/g)].map(m => m[1]),
      ...[...code.matchAll(/import\.meta\.glob(?:<[^>]*>)?\(\s*['"](\.{1,2}\/[^'"]+)['"][^)]*['"]\?raw['"]/g)].map(m => m[1])
    ]
    for (const spec of specs) {
      const target = path.resolve(path.dirname(file), spec)
      if (!target.includes('*')) {
        files.add(target)
        continue
      }
      const dir = path.dirname(target)
      const pattern = new RegExp(`^${path.basename(target).replace(/[.]/g, '\\.').replace('*', '.*')}$`)
      for (const name of readdirSync(dir)) if (pattern.test(name)) files.add(path.join(dir, name))
    }
  }
  return [...files]
}

describe('shipped copy', () => {
  it('names neither Nous nor Hermes outside the allowlist', () => {
    const found = findings()
    assert.equal(found.length, 0, `${found.length} shipped strings still name Nous or Hermes:\n${found.join('\n')}`)
  })
})
