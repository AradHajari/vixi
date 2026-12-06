// Vixi brand transform for the desktop app and webapp.
//
// Rewrites user-visible brand names in string literals, template-literal text and JSX text at build time.
// Upstream sources stay untouched, so merges from upstream never conflict on copy. Comments, identifiers,
// import specifiers, property names and type-level literals are never touched.
//
// Used by: the renderer (Vite plugin, vixi/desktop/vite-plugin.mjs) and the Electron main bundle
// (esbuild plugin, same file). Tested by vixi/desktop/brand-transform.test.mjs.
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
// Resolved lazily from the app that asks, so the transform uses the workspace's own TypeScript.
let ts = null
function typescript(fromDir) {
  if (!ts) ts = require(require.resolve('typescript', { paths: [fromDir, process.cwd()] }))
  return ts
}

// The rule set is shared with the Python backend (vixi/backend/brand.py): vixi/brand/copy-rules.json.
// "Hermes" followed by a digit or "-<digit>" is Nous's model family (e.g. "Hermes 4 405B") and is kept.
// Nous Portal / Nous Research stay: they name a third-party provider.
const RULES_FILE = fileURLToPath(new URL('../brand/copy-rules.json', import.meta.url))
export const BRAND_RULES = JSON.parse(readFileSync(RULES_FILE, 'utf8')).rules
  .map(([pattern, replacement]) => [new RegExp(pattern, 'g'), replacement])

const QUICK = /Hermes|Nous Research/

/** Apply the brand rules to a piece of user-visible text. */
export function rebrandText(text) {
  if (!QUICK.test(text)) return text
  let out = text
  for (const [pattern, replacement] of BRAND_RULES) out = out.replace(pattern, replacement)
  return out
}

// An escape sequence in literal source text (`\n`, ` `, `\x41`, `\'`).
const ESCAPE = /(\\(?:u\{[0-9a-fA-F]+\}|u[0-9a-fA-F]{4}|x[0-9a-fA-F]{2}|[\s\S]))/

/**
 * rebrandText for the raw source text of a literal. Escapes are kept verbatim and the text between them is
 * branded on its own, so `\n\nHermes` reads as a line starting with Hermes, not as the word "nHermes".
 */
function rebrandRaw(raw) {
  if (!raw.includes('\\')) return rebrandText(raw)
  return raw.split(ESCAPE).map((part, i) => (i % 2 ? part : rebrandText(part))).join('')
}

function isSkippedPosition(node, t) {
  const parent = node.parent
  if (!parent) return false
  // import 'x' / export … from 'x' / import('x') / require('x')
  if (t.isImportDeclaration(parent) || t.isExportDeclaration(parent) || t.isExternalModuleReference(parent)) return true
  if (t.isCallExpression(parent) && parent.arguments[0] === node) {
    const callee = parent.expression
    if (callee.kind === t.SyntaxKind.ImportKeyword) return true
    if (t.isIdentifier(callee) && callee.text === 'require') return true
  }
  // { 'Hermes': … } keys, class members, enum members
  if ((t.isPropertyAssignment(parent) || t.isPropertyDeclaration(parent) || t.isMethodDeclaration(parent) ||
       t.isPropertySignature(parent) || t.isEnumMember(parent)) && parent.name === node) return true
  // obj['Hermes']
  if (t.isElementAccessExpression(parent) && parent.argumentExpression === node) return true
  // type X = 'Hermes'
  if (t.isLiteralTypeNode(parent)) return true
  return false
}

/**
 * Rebrand a TS/TSX/JS source. Returns the new source, or null when nothing changed.
 * Only edits inside literal tokens, so line numbers are preserved (rules never add newlines).
 */
export function rebrandSource(code, fileName, fromDir = process.cwd()) {
  if (!QUICK.test(code)) return null
  const t = typescript(fromDir)
  const kind = /\.tsx$/.test(fileName) ? t.ScriptKind.TSX : /\.jsx$/.test(fileName) ? t.ScriptKind.JSX
    : /\.(m|c)?js$/.test(fileName) ? t.ScriptKind.JS : t.ScriptKind.TS
  const sf = t.createSourceFile(fileName, code, t.ScriptTarget.Latest, true, kind)
  const edits = []

  const visit = node => {
    let span = null
    switch (node.kind) {
      case t.SyntaxKind.StringLiteral:
      case t.SyntaxKind.NoSubstitutionTemplateLiteral:
        if (!isSkippedPosition(node, t)) span = [node.getStart(sf) + 1, node.getEnd() - 1]
        break
      case t.SyntaxKind.TemplateHead:
        span = [node.getStart(sf) + 1, node.getEnd() - 2]
        break
      case t.SyntaxKind.TemplateMiddle:
      case t.SyntaxKind.TemplateTail: {
        const end = node.kind === t.SyntaxKind.TemplateTail ? node.getEnd() - 1 : node.getEnd() - 2
        span = [node.getStart(sf) + 1, end]
        break
      }
      case t.SyntaxKind.JsxText:
        span = [node.getStart(sf), node.getEnd()]
        break
      default:
        break
    }
    if (span && span[1] > span[0]) {
      const raw = code.slice(span[0], span[1])
      const next = node.kind === t.SyntaxKind.JsxText ? rebrandText(raw) : rebrandRaw(raw)
      if (next !== raw) edits.push([span[0], span[1], next])
    }
    t.forEachChild(node, visit)
  }
  visit(sf)
  if (edits.length === 0) return null

  edits.sort((a, b) => b[0] - a[0])
  let out = code
  for (const [start, end, text] of edits) out = out.slice(0, start) + text + out.slice(end)
  return out
}

/** Files the transform applies to: app sources, never tests or fixtures. */
export function isBrandedSource(id) {
  const file = id.split('?')[0].replaceAll('\\', '/')
  if (!/\.(m?[jt]sx?)$/.test(file)) return false
  if (file.includes('/node_modules/')) return false
  if (/\.(test|spec|stories)\.[mc]?[jt]sx?$/.test(file)) return false
  if (/\/(src\/test|e2e|__tests__|__fixtures__)\//.test(file)) return false
  return /\/apps\/(desktop\/(src|electron)|shared\/src)\//.test(file)
}
