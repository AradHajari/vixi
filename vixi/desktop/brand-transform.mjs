// Vixi brand transform for the desktop app and webapp.
//
// Rewrites user-visible brand names in string literals, template-literal text and JSX text at build time.
// Upstream sources stay untouched, so merges from upstream never conflict on copy. Comments, identifiers,
// import specifiers, property names and type-level literals are never touched.
//
// Used by: the renderer (Vite plugin, vixi/desktop/vite-plugin.mjs) and the Electron main bundle
// (esbuild plugin, same file). Tested by vixi/desktop/brand-transform.test.mjs.
import { createRequire } from 'node:module'

import { VIXI_URL_REWRITES } from './services.ts'

const require = createRequire(import.meta.url)
// Resolved lazily from the app that asks, so the transform uses the workspace's own TypeScript.
let ts = null
function typescript(fromDir) {
  if (!ts) ts = require(require.resolve('typescript', { paths: [fromDir, process.cwd()] }))
  return ts
}

// Nous's account, portal, cloud and services become Vixi's in every locale: a Vixi user's account is a
// Vixi account. Surfaces that only make sense for Nous (free tier, hosted connectors, diagnostics upload)
// are also hidden in code; their copy is reworded anyway so no build ships the name. Ordered: localized
// "portal" phrasings and "<product> and Nous" pairs first, the bare name last. The one exception is a
// string literal that is exactly "Nous Portal": the third-party provider's display name, which stays
// like "OpenRouter" (see KEPT_LITERALS). French "Nous avons …" is the pronoun, not the brand.
const AND = '(?:and|und|et|y|e|и|و|と|및|与|和|與|ו)'
export const NOUS_RULES = [
  [new RegExp(`\\b(?:Hermes|Vixi)\\s*${AND}\\s*Nous\\b`, 'g'), 'Vixi'],
  [new RegExp(`\\bNous\\s*${AND}\\s*(?:Hermes|Vixi)\\b`, 'g'), 'Vixi'],
  [/\bNous Portal Support\b/g, 'Vixi support'],
  [/\b(?:the|das|el|le|o) Nous[- ]Portal\b/g, 'Vixi'],
  [/\bim Nous[- ]Portal\b/g, 'bei Vixi'],
  [/\bau portail Nous\b/g, 'à Vixi'],
  [/\b(?:le )?portail Nous\b/g, 'Vixi'],
  [/\bPortal de Nous\b/g, 'Vixi'],
  [/بوابة Nous/g, 'Vixi'],
  [/Nous ?(?:门户|門戶|入口|ポータル)/g, 'Vixi'],
  [/\bNous-Portal-/g, 'Vixi-'],
  [/\bNous[- ]Portal\b/g, 'Vixi'],
  [/\bNous Research\b/g, 'Vixi'],
  [/(?<!(?<!\\)\w)Nous(?! (?:avons|n['’]avons)\b)(?![\w])/g, 'Vixi']
]

/** Whole string literals kept verbatim: the Nous Portal provider's display name (a third-party
 *  provider, listed under "Other providers" like OpenRouter). */
export const KEPT_LITERALS = new Set(['Nous Portal'])

// Ordered: longer phrases first. "Hermes" followed by a digit or "-<digit>" is Nous's model family
// (e.g. "Hermes 4 405B") and is kept.
export const BRAND_RULES = [
  [/\bHermes Agent\b/g, 'Vixi'],
  [/\bHermes Desktop\b/g, 'Vixi'],
  [/\bHermes Portal\b/g, 'Vixi'],
  [/\bHermes Light\b/g, 'Vixi Light'],
  [/\bHermes Cloud\b/g, 'Vixi Cloud'],
  // Bare name, including compounds ("Hermes-Gateway", "Remote-Hermes-Backend"). Not: model ids
  // ("Hermes 4", "Hermes-4"), identifiers ("HermesDesktop"), paths/handles ("@x/Hermes", "a.Hermes"),
  // or HTTP header names ("X-Hermes-Session-Token"). A letter after a backslash is an escape (`\nHermes`), not a word.
  [/(?<![@/.])(?<!(?<!\\)\w)(?<!\bX-)Hermes(?!\w|\s?-?\d)/g, 'Vixi']
]

// Upstream docs, legal and installer links become Vixi's (vixi/desktop/services.ts). A prefix only
// matches at a path boundary, so `/docs` never rewrites `/docsearch`.
const escapeRegExp = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
// A rewrite is a prefix (deep paths carry over) unless it ends in `$`: then only that exact URL.
export const URL_RULES = VIXI_URL_REWRITES.map(([from, to]) =>
  from.endsWith('$')
    ? [new RegExp(`${escapeRegExp(from.slice(0, -1))}(?![\\w.\\-/#?])`, 'g'), to]
    : [new RegExp(`${escapeRegExp(from)}(?![\\w.-])`, 'g'), to]
)

const QUICK = /Hermes|Nous|nousresearch\.com/

/** Apply the brand rules to a piece of user-visible text. */
export function rebrandText(text) {
  if (!QUICK.test(text)) return text
  let out = text
  for (const [pattern, replacement] of URL_RULES) out = out.replace(pattern, replacement)
  for (const [pattern, replacement] of NOUS_RULES.slice(0, 2)) out = out.replace(pattern, replacement)
  for (const [pattern, replacement] of BRAND_RULES) out = out.replace(pattern, replacement)
  for (const [pattern, replacement] of NOUS_RULES.slice(2)) out = out.replace(pattern, replacement)
  return out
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
      if (KEPT_LITERALS.has(raw)) span = null
    }
    if (span && span[1] > span[0]) {
      const raw = code.slice(span[0], span[1])
      const next = rebrandText(raw)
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
