import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

import { isBrandedSource, rebrandSource, rebrandText } from './brand-transform.mjs'

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../apps/desktop')
const run = (code, file = 'x.tsx') => rebrandSource(code, file, appDir)

// Shared with the Python backend's tests (tests/vixi/test_brand_rules.py): both layers apply one rule set.
const cases = JSON.parse(readFileSync(new URL('../brand/copy-cases.json', import.meta.url), 'utf8'))

describe('rebrandText', () => {
  it('renames the product', () => {
    for (const [input, expected] of cases.renamed) assert.equal(rebrandText(input), expected, input)
  })

  it('keeps model names, identifiers, paths and third parties', () => {
    for (const s of cases.kept) assert.equal(rebrandText(s), s, s)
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

  it('returns null when nothing changes', () => {
    assert.equal(run("const a = 'hello'"), null)
    assert.equal(run('// Hermes only in a comment'), null)
  })

  it('reads a word after an escape sequence as a word', () => {
    assert.equal(run("const s = `${a}\\n\\nHermes retries`", 'x.ts'), "const s = `${a}\\n\\nVixi retries`")
    assert.equal(run("const s = 'Line\\tHermes'", 'x.ts'), "const s = 'Line\\tVixi'")
    assert.equal(run("const s = 'Copyright © 2026 Nous Research'", 'x.ts'), "const s = 'Copyright © 2026 Vixi AI'")
  })

  it('handles template middles', () => {
    assert.equal(run('const s = `${a} Hermes ${b} Hermes ${c} Hermes`', 'x.ts'), 'const s = `${a} Vixi ${b} Vixi ${c} Vixi`')
  })
})

describe('isBrandedSource', () => {
  it('selects app sources only', () => {
    assert.ok(isBrandedSource('/r/apps/desktop/src/app/chat/x.tsx'))
    assert.ok(isBrandedSource('/r/apps/desktop/electron/main.ts'))
    assert.ok(isBrandedSource('/r/apps/shared/src/a.ts'))
    assert.ok(!isBrandedSource('/r/apps/desktop/src/app/chat/x.test.tsx'))
    assert.ok(!isBrandedSource('/r/apps/desktop/src/test/fixture.tsx'))
    assert.ok(!isBrandedSource('/r/node_modules/foo/apps/desktop/src/a.ts'))
    assert.ok(!isBrandedSource('/r/apps/desktop/src/styles.css'))
  })
})
