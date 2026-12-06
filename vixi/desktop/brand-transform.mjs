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

import { VIXI_URL_REWRITES } from './services.ts'

const require = createRequire(import.meta.url)
// Resolved lazily from the app that asks, so the transform uses the workspace's own TypeScript. A build of
// another source tree (a sandbox copy without node_modules) falls back to this checkout's workspaces.
const OWN_WORKSPACES = ['apps/desktop', 'ui-tui', 'web'].map(dir => fileURLToPath(new URL(`../../${dir}/`, import.meta.url)))
let ts = null
function typescript(fromDir) {
  if (!ts) ts = require(require.resolve('typescript', { paths: [fromDir, process.cwd(), ...OWN_WORKSPACES] }))
  return ts
}

// The rule set is shared with the Python backend (vixi/backend/brand.py): vixi/brand/copy-rules.json, whose
// comments say what each group renames and keeps. The renderer applies the groups scoped 'all' and
// 'renderer', in file order; the terminal UI (vixi/tui/esbuild-plugin.mjs) adds the groups scoped 'tui'.
const RULES_FILE = fileURLToPath(new URL('../brand/copy-rules.json', import.meta.url))
const RULE_SET = JSON.parse(readFileSync(RULES_FILE, 'utf8'))
const compile = rules => rules.map(([pattern, replacement]) => [new RegExp(pattern, 'g'), replacement])
const groupsFor = scopes => RULE_SET.groups
  .filter(group => scopes.includes(group.scope))
  .map(group => ({ name: group.name, scope: group.scope, rules: compile(group.rules) }))

/** The groups this transform applies, in order: `{ name, scope, rules: [RegExp, replacement][] }`. */
export const RULE_GROUPS = groupsFor(['all', 'renderer'])
/** The terminal UI's groups: the renderer's plus its own tagline and maker rules. */
export const TUI_RULE_GROUPS = groupsFor(['all', 'renderer', 'tui'])
/** The Electron main/preload bundles: the renderer's plus the log groups (the `[hermes] ` tag of every console
 *  and desktop.log line, apps/desktop/electron/desktop-log-line.ts). */
export const ELECTRON_MAIN_RULE_GROUPS = groupsFor(['all', 'renderer', 'logs'])

/** Literals that say what a third party does with the user's money or data (copy-rules.json `third_party_copy`):
 *  they keep naming that party (the Nous Portal), so they get the third-party group and the shared 'all' groups,
 *  never the Nous renames. */
const THIRD_PARTY_KEYS = RULE_SET.third_party_copy.keys
const THIRD_PARTY_GROUPS = groupsFor(['third-party', 'all'])

/** The dotted object-key path enclosing a literal (`sendDiagnostics.privacyNotice`). */
function propertyPath(node, t) {
  const names = []
  for (let at = node.parent; at; at = at.parent) {
    if (t.isPropertyAssignment(at) && (t.isIdentifier(at.name) || t.isStringLiteral(at.name))) names.unshift(at.name.text)
  }
  return names.join('.')
}

/** Whether a literal node sits under a `third_party_copy` key (TypeScript's own `t` module, as the AST's). */
export function isThirdPartyCopy(node, t) {
  const path = propertyPath(node, t)
  return THIRD_PARTY_KEYS.some(key => path === key || path.endsWith(`.${key}`))
}

const rulesOf = name => RULE_GROUPS.find(group => group.name === name)?.rules ?? []
/** Hermes → Vixi (shared with Python). */
export const BRAND_RULES = rulesOf('product')
/** Nous account, portal and service copy → Vixi (renderer only): the pair rules, then the rest. */
export const NOUS_RULES = [...rulesOf('nous-pairs'), ...rulesOf('nous')]

/** Whole string literals kept verbatim: the Nous Portal provider's display name (a third-party
 *  provider, listed under "Other providers" like OpenRouter). */
export const KEPT_LITERALS = new Set(RULE_SET.kept_literals.values)

// Upstream docs, legal and installer links become Vixi's (vixi/desktop/services.ts). A prefix only
// matches at a path boundary, so `/docs` never rewrites `/docsearch`.
const escapeRegExp = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
// A rewrite is a prefix (deep paths carry over) unless it ends in `$`: then only that exact URL.
export const URL_RULES = VIXI_URL_REWRITES.map(([from, to]) =>
  from.endsWith('$')
    ? [new RegExp(`${escapeRegExp(from.slice(0, -1))}(?![\\w.\\-/#?])`, 'g'), to]
    : [new RegExp(`${escapeRegExp(from)}(?![\\w.-])`, 'g'), to]
)

// Fast path: text with none of these is never changed (lowercase 'hermes' for command examples, the tagline,
// upstream's brand blue).
const QUICK = /Hermes|Nous|nousresearch\.com|hermes|Digital Gods|#0000f2/i

/** Upstream's brand blue, written as a literal where a surface skips the theme tokens (the chat intro and
 *  boot-screen mark, the agent-orb "Blue" swatch, plan art): the Vixi iris (vixi/brand/tokens.json). */
export const COLOUR_RULES = [[/#0000f2\b/gi, '#5b4ff5']]

/** Apply the colour rules alone (stylesheets: their prose is comments, never shown). */
export function rebrandColours(text) {
  let out = text
  for (const [pattern, replacement] of COLOUR_RULES) out = out.replace(pattern, replacement)
  return out
}

/** Apply the brand rules to a piece of user-visible text. */
export function rebrandText(text, groups = RULE_GROUPS) {
  if (!QUICK.test(text)) return text
  let out = text
  for (const [pattern, replacement] of URL_RULES) out = out.replace(pattern, replacement)
  for (const group of groups) {
    for (const [pattern, replacement] of group.rules) out = out.replace(pattern, replacement)
  }
  return rebrandColours(out)
}

// An escape sequence in literal source text (`\n`, `é`, `\x41`, `\'`).
const ESCAPE = /(\\(?:u\{[0-9a-fA-F]+\}|u[0-9a-fA-F]{4}|x[0-9a-fA-F]{2}|[\s\S]))/

/**
 * rebrandText for the raw source text of a literal. Escapes are kept verbatim and the text between them is
 * branded on its own, so `\x41Hermes` and `\n\nHermes` read as the word Hermes, not as part of "41Hermes".
 * URLs never contain a backslash, so splitting never cuts one.
 */
function rebrandRaw(raw, groups) {
  if (!raw.includes('\\')) return rebrandText(raw, groups)
  return raw.split(ESCAPE).map((part, i) => (i % 2 ? part : rebrandText(part, groups))).join('')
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
export function rebrandSource(code, fileName, fromDir = process.cwd(), groups = RULE_GROUPS) {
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
      // JSX text carries its source indentation: `<h2><Globe /> Nous Portal</h2>` is the kept name too.
      if (KEPT_LITERALS.has(node.kind === t.SyntaxKind.JsxText ? raw.trim() : raw)) span = null
    }
    if (span && span[1] > span[0]) {
      const raw = code.slice(span[0], span[1])
      const use = node.kind !== t.SyntaxKind.JsxText && isThirdPartyCopy(node, t) ? THIRD_PARTY_GROUPS : groups
      let next = node.kind === t.SyntaxKind.JsxText ? rebrandText(raw, use) : rebrandRaw(raw, use)
      // A rule may insert the literal's own delimiter ("Nous Portal's" inside '...'): escape it, or the output is not
      // valid source. The original literal holds no unescaped delimiter, so every unescaped one is new.
      if (node.kind === t.SyntaxKind.StringLiteral) {
        const quote = code[node.getStart(sf)]
        next = next.replace(/\\[\s\S]|['"]/g, m => (m === quote ? `\\${quote}` : m))
      }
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

/** Files the transform applies to: app sources (desktop renderer and main, shared, the legacy web dashboard),
 *  never tests or fixtures. */
export function isBrandedSource(id) {
  const file = id.split('?')[0].replaceAll('\\', '/')
  if (!/\.(m?[jt]sx?)$/.test(file)) return false
  if (file.includes('/node_modules/')) return false
  if (/\.(test|spec|stories)\.[mc]?[jt]sx?$/.test(file)) return false
  if (/\/(src\/test|e2e|__tests__|__fixtures__)\//.test(file)) return false
  return /\/(apps\/(desktop\/(src|electron)|shared\/src)|web\/src)\//.test(file)
}
