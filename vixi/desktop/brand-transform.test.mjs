import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

import { ELECTRON_MAIN_RULE_GROUPS, isBrandedSource, rebrandColours, rebrandSource, rebrandText, RULE_GROUPS, TUI_RULE_GROUPS } from './brand-transform.mjs'
import { VIXI_URL_REWRITES } from './services.ts'

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../apps/desktop')
const run = (code, file = 'x.tsx') => rebrandSource(code, file, appDir)
const readJson = rel => JSON.parse(readFileSync(new URL(rel, import.meta.url), 'utf8'))
// Shared with the Python backend's tests (tests/vixi_brand/test_brand_rules.py): one rule set, one set of cases.
const cases = readJson('../brand/copy-cases.json')
const ruleSet = readJson('../brand/copy-rules.json')

describe('rebrandText', () => {
  it('renames the product', () => {
    for (const [input, expected] of cases.renamed) assert.equal(rebrandText(input), expected, input)
  })

  it('keeps model names, identifiers, paths and third parties', () => {
    for (const s of cases.kept) assert.equal(rebrandText(s), s, s)
  })
})

describe('Nous rules', () => {
  it('rewords Nous account, portal and service copy to Vixi in every locale', () => {
    for (const [from, to] of cases.renderer.renamed) assert.equal(rebrandText(from), to, from)
  })

  it('keeps the French pronoun and env names', () => {
    for (const s of cases.renderer.kept) assert.equal(rebrandText(s), s, s)
  })

  it('keeps the Nous Portal provider name only as a whole literal', () => {
    assert.equal(run("const name = 'Nous Portal'"), null)
    assert.equal(run("const hint = 'Sign in to Nous Portal first'"), "const hint = 'Sign in to Vixi first'")
    // A heading whose whole text is the provider name, however it is indented.
    assert.equal(run('const h = <h2>\n  <Globe /> Nous Portal\n</h2>'), null)
    assert.equal(run('const h = <h2>Nous Portal account</h2>'), 'const h = <h2>Vixi account</h2>')
  })
})

describe('terminal UI rules', () => {
  it("say Vixi's tagline and maker where the TUI says upstream's", () => {
    for (const [from, to] of cases.tui.renamed) assert.equal(rebrandText(from, TUI_RULE_GROUPS), to, from)
  })

  it('apply everywhere the renderer rules apply (the maker, Nous Research, is Vixi AI there)', () => {
    for (const [from, to] of [...cases.renamed, ...cases.renderer.renamed]) {
      if (!from.includes('Nous Research')) assert.equal(rebrandText(from, TUI_RULE_GROUPS), to, from)
    }
    for (const s of [...cases.kept, ...cases.renderer.kept]) assert.equal(rebrandText(s, TUI_RULE_GROUPS), s, s)
  })

  it('stay out of the desktop app', () => {
    assert.equal(rebrandText('Messenger of the Digital Gods'), 'Messenger of the Digital Gods')
  })
})

describe('Electron main log rules', () => {
  it('tag its console and desktop.log lines [vixi] and say Vixi in them', () => {
    for (const [from, to] of cases.logs.renamed) assert.equal(rebrandText(from, ELECTRON_MAIN_RULE_GROUPS), to, from)
  })

  it('keep config values, paths, logger names and env vars', () => {
    for (const s of cases.logs.kept) assert.equal(rebrandText(s, ELECTRON_MAIN_RULE_GROUPS), s, s)
  })

  it('stay out of the renderer', () => {
    assert.ok(!RULE_GROUPS.some(group => group.scope === 'logs'))
    assert.equal(rebrandText('[hermes] tag'), '[hermes] tag')
  })

  it('reach the desktop.log line format in the main bundle', () => {
    const src = 'export const line = (stamp, text) => `${stamp} [hermes] ${text}`'
    assert.equal(rebrandSource(src, 'desktop-log-line.ts', appDir, ELECTRON_MAIN_RULE_GROUPS),
      'export const line = (stamp, text) => `${stamp} [vixi] ${text}`')
  })
})

describe('shared rule file', () => {
  it('scopes every group', () => {
    for (const group of ruleSet.groups) assert.ok(['all', 'renderer', 'tui', 'python', 'dashboard', 'logs', 'third-party'].includes(group.scope), group.name)
  })

  it("points Python's links where the renderer's go", () => {
    const python = ruleSet.groups.find(group => group.name === 'links').rules.map(([p, to]) => [new RegExp(p, 'g'), to])
    for (const [from, to] of VIXI_URL_REWRITES) {
      const url = from.replace(/\$$/, '')
      const out = python.reduce((text, [pattern, target]) => text.replace(pattern, target), url)
      assert.equal(out, to, from)
    }
  })
})

describe('URL rules', () => {
  it('repoints upstream docs, legal and installer links to Vixi hosts', () => {
    assert.equal(rebrandText('curl -fsSL https://hermes-agent.nousresearch.com/install.sh | sh'),
      'curl -fsSL https://tavix.dev/install.sh | sh')
    assert.equal(rebrandText('https://hermes-agent.nousresearch.com/docs/'), 'https://tavix.dev/docs/')
    assert.equal(rebrandText('https://hermes-agent.nousresearch.com/docs/user-guide/security#tls'),
      'https://tavix.dev/docs/user-guide/security#tls')
    assert.equal(rebrandText('https://hermes-agent.nousresearch.com/docs/user-guide/desktop'), 'https://tavix.dev/docs/desktop')
    assert.equal(rebrandText('https://portal.nousresearch.com/terms'), 'https://tavix.dev/terms')
    assert.equal(rebrandText('https://portal.nousresearch.com/privacy'), 'https://tavix.dev/privacy')
    assert.equal(rebrandText('irm https://hermes-agent.nousresearch.com/install.ps1 | iex'), 'irm https://tavix.dev/install.ps1 | iex')
  })

  it("repoints upstream's repository links to Vixi's", () => {
    assert.equal(rebrandText('https://github.com/NousResearch/hermes-agent/issues'), 'https://github.com/AradHajari/vixi/issues')
    assert.equal(rebrandText('https://github.com/NousResearch/hermes-agent/releases/latest'), 'https://github.com/AradHajari/vixi/releases/latest')
    assert.equal(rebrandText('git clone https://github.com/NousResearch/hermes-agent.git'), 'git clone https://github.com/AradHajari/vixi.git')
    assert.equal(rebrandText('https://github.com/NousResearch/hermes-agent-labs'), 'https://github.com/NousResearch/hermes-agent-labs')
  })

  it('keeps provider endpoints and partial matches', () => {
    for (const s of ['https://portal.nousresearch.com', 'https://portal.nousresearch.com/billing',
      'https://inference-api.nousresearch.com/v1', 'https://hermes-agent.nousresearch.com/docsearch',
      'https://portal.nousresearch.com/terms-of-sale']) {
      assert.equal(rebrandText(s), s, s)
    }
  })
})

describe('rebrandSource', () => {
  it('edits string literals, templates and JSX text only', () => {
    const src = [
      "// Hermes comment stays",
      "import x from './Hermes'",
      "type Name = 'Hermes'",
      "const map = { 'Hermes': 1 }",
      "const a = 'Open Hermes'",
      "const b = `Hermes ${a} and Hermes`",
      "const HermesThing = 1",
      "export const C = () => <div title=\"About Hermes\">Hermes is thinking {a}</div>",
    ].join('\n')
    const out = run(src)
    const lines = out.split('\n')
    assert.equal(lines[0], '// Hermes comment stays')
    assert.equal(lines[1], "import x from './Hermes'")
    assert.equal(lines[2], "type Name = 'Hermes'")
    assert.equal(lines[3], "const map = { 'Hermes': 1 }")
    assert.equal(lines[4], "const a = 'Open Vixi'")
    assert.equal(lines[5], 'const b = `Vixi ${a} and Vixi`')
    assert.equal(lines[6], 'const HermesThing = 1')
    assert.equal(lines[7], 'export const C = () => <div title="About Vixi">Vixi is thinking {a}</div>')
    assert.equal(lines.length, src.split('\n').length)
  })

  it('reads a word after an escape sequence as a word', () => {
    assert.equal(run("const s = `${a}\\n\\nHermes retries`", 'x.ts'), "const s = `${a}\\n\\nVixi retries`")
    assert.equal(run("const s = 'Line\\tHermes'", 'x.ts'), "const s = 'Line\\tVixi'")
    assert.equal(run("const s = '\\x41Hermes'", 'x.ts'), "const s = '\\x41Vixi'")
    assert.equal(run("const s = 'Copyright © 2026 Nous Research'", 'x.ts'), "const s = 'Copyright © 2026 Vixi AI'")
  })

  it('returns null when nothing changes', () => {
    assert.equal(run("const a = 'hello'"), null)
    assert.equal(run('// Hermes only in a comment'), null)
  })

  it('handles template middles', () => {
    assert.equal(run('const s = `${a} Hermes ${b} Hermes ${c} Hermes`', 'x.ts'), 'const s = `${a} Vixi ${b} Vixi ${c} Vixi`')
  })
})

describe('upstream brand colour', () => {
  it('becomes the Vixi iris in literals and stylesheets, nothing else changes', () => {
    assert.equal(run("const s = { color: '#0000f2', ring: '#0000F2' }", 'x.ts'), "const s = { color: '#5b4ff5', ring: '#5b4ff5' }")
    assert.equal(rebrandColours('.w { color: #0000f2; background: #0000f2aa; border: #00000f; }'),
      '.w { color: #5b4ff5; background: #0000f2aa; border: #00000f; }')
  })
})

describe('isBrandedSource', () => {
  it('selects app sources only', () => {
    assert.ok(isBrandedSource('/r/apps/desktop/src/app/chat/x.tsx'))
    assert.ok(isBrandedSource('/r/apps/desktop/electron/main.ts'))
    assert.ok(isBrandedSource('/r/apps/shared/src/a.ts'))
    assert.ok(isBrandedSource('/r/web/src/App.tsx'))
    assert.ok(!isBrandedSource('/r/web/src/App.test.tsx'))
    assert.ok(!isBrandedSource('/r/apps/desktop/src/app/chat/x.test.tsx'))
    assert.ok(!isBrandedSource('/r/apps/desktop/src/test/fixture.tsx'))
    assert.ok(!isBrandedSource('/r/node_modules/foo/apps/desktop/src/a.ts'))
    assert.ok(!isBrandedSource('/r/apps/desktop/src/styles.css'))
  })
})

describe('third-party copy (copy-rules.json third_party_copy)', () => {
  // `{ a: { b: 'text' } }` for the key path `a.b`, inside an exported object like the locale files.
  const source = (key, text) =>
    `export const en = ${key.split('.').reduceRight((inner, name) => `{ ${name}: ${inner} }`, JSON.stringify(text))}\n`

  it('keeps naming the Nous Portal where it charges a card or holds an upload, in the renderer and the terminal UI', () => {
    for (const [key, text, expected] of cases.third_party.renamed) {
      for (const groups of [RULE_GROUPS, TUI_RULE_GROUPS]) {
        const code = source(key, text)
        assert.equal(rebrandSource(code, 'x.ts', appDir, groups) ?? code, source(key, expected), key)
      }
    }
  })

  it('leaves every other key to the usual renames', () => {
    for (const [key, text, expected] of cases.third_party.outside) {
      assert.equal(run(source(key, text), 'x.ts'), source(key, expected), key)
    }
  })

  it('reaches template literals under a key', () => {
    const code = 'export const en = { billing: { autoReload: { authorization: (card) => `allow Nous Research to charge ${card}` } } }'
    assert.match(rebrandSource(code, 'x.ts', appDir, TUI_RULE_GROUPS), /allow Nous Portal to charge \$\{card\}/)
  })
})
