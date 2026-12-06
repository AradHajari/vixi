import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

import { isBrandedSource, rebrandSource, rebrandText } from './brand-transform.mjs'

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../apps/desktop')
const run = (code, file = 'x.tsx') => rebrandSource(code, file, appDir)

describe('rebrandText', () => {
  it('renames the product', () => {
    assert.equal(rebrandText('Welcome to Hermes'), 'Welcome to Vixi')
    assert.equal(rebrandText('Hermes Agent is ready'), 'Vixi is ready')
    assert.equal(rebrandText('Quit Hermes Desktop'), 'Quit Vixi')
    assert.equal(rebrandText('Sign in to Hermes Cloud'), 'Sign in to Vixi Cloud')
    assert.equal(rebrandText("Hermes's memory"), "Vixi's memory")
    assert.equal(rebrandText('Hermes Light'), 'Vixi Light')
    assert.equal(rebrandText('Hermes-Gateway ist nicht verbunden'), 'Vixi-Gateway ist nicht verbunden')
    assert.equal(rebrandText('Remote-Hermes-Backend'), 'Remote-Vixi-Backend')
  })

  it('keeps model names, identifiers, paths and third parties', () => {
    for (const s of ['Hermes 4 405B', 'Hermes-4-70B', 'Hermes4', 'HermesDesktop', '@hermes/shared', 'hermes',
      '~/.hermes', 'HERMES_HOME', 'Nous Portal', 'Nous Research', 'docs/Hermes.md', 'x.Hermes', 'X-Hermes-Session-Token']) {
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

  it('returns null when nothing changes', () => {
    assert.equal(run("const a = 'hello'"), null)
    assert.equal(run('// Hermes only in a comment'), null)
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
