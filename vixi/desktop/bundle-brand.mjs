// What a built renderer (apps/desktop/dist, the webapp's dist-webapp) may say about Nous: nothing a person can
// read except the documented credits (vixi/brand/copy-rules.json kept_literals and the upstream-credit name),
// the Nous Portal provider's own name, and French "nous" (we). The brand rules themselves ship in the bundle
// (the renderer rebrands backend text at run time), so their own strings are taken out before the scan.
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const rules = JSON.parse(readFileSync(path.join(here, '../brand/copy-rules.json'), 'utf8'))

// The rule set's patterns: every rule's match and any other regex text. What the rules match on is data;
// what they write (each pair's replacement) is copy and gets scanned like the rest.
function ruleData(value, out = []) {
  if (typeof value === 'string') {
    if (/[\\^$]|\(\?/.test(value)) out.push(value) // a pattern
  } else if (Array.isArray(value)) for (const item of value) ruleData(item, out)
  else if (value && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) {
      if (key === 'rules' && Array.isArray(item)) for (const [match] of item) out.push(match)
      else ruleData(item, out)
    }
  }
  return out
}

// Each as the bundler writes it inside a string literal (JSON escaping), longest first.
const RULE_TEXT = [...new Set(ruleData(rules).filter(text => /Nous/.test(text)))]
  .map(text => JSON.stringify(text).slice(1, -1))
  .sort((a, b) => b.length - a.length)

const ALLOWED = [
  ...rules.kept_literals.values.map(text => new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g')),
  /Nous Research \(Hermes Agent\)/g, // the upstream-credit name (copy-rules.json upstream-credit-name)
  // Data: the catalog's upstream maintainer names (copy-rules.json catalog_official), matched, never shown.
  /maintainers:\[[^\]]*\]/g,
  /Nous[ -]Portal/g, // the provider's own name (and the rules' interim Nous-Portal- prefix)
  // Code, not copy: regex alternations that detect the names (catalog-copy.ts `/Hermes|Nous/`).
  /(?<=\|)Nous(?=[|)/])|(?<=[/(])Nous(?=\|)/g,
  // French "nous" (we) opening a sentence: "Nous avons ouvert…", "Nous n'avons pas…".
  /\bNous (?=(?:\p{Ll}+ons|n['’]|ne|vous|y|en|l['’]|le|la|les)\b)/gu
]

/** Every "Nous" left in a bundle's text once the rules' own strings and the allowed credits are taken out. */
export function nousLeaks(text) {
  let rest = text
  for (const rule of RULE_TEXT) rest = rest.split(rule).join('')
  for (const allowed of ALLOWED) rest = rest.replace(allowed, '')
  return [...rest.matchAll(/.{0,60}\bNous\b.{0,40}/gs)].map(match => match[0].replace(/\s+/g, ' '))
}

/** Leaks per file of a built renderer directory: { file: [snippet, …] }. */
export function bundleNousLeaks(outDir) {
  const found = {}
  const walk = dir => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (/\.(?:js|mjs|html|css|json)$/.test(entry.name)) {
        const leaks = nousLeaks(readFileSync(full, 'utf8'))
        if (leaks.length) found[path.relative(outDir, full).replaceAll('\\', '/')] = leaks
      }
    }
  }
  walk(outDir)
  return found
}
