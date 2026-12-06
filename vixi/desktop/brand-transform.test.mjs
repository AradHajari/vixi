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
      '~/.hermes', 'HERMES_HOME', 'NOUS_API_KEY', 'docs/Hermes.md', 'x.Hermes', 'X-Hermes-Session-Token']) {
      assert.equal(rebrandText(s), s, s)
    }
  })
})

describe('Nous rules', () => {
  it('rewords Nous account, portal and service copy to Vixi in every locale', () => {
    const cases = [
      ['Sign in with a Nous account', 'Sign in with a Vixi account'],
      ['Share with Nous', 'Share with Vixi'],
      ['Partager avec Nous', 'Partager avec Vixi'],
      ['Mit Nous teilen', 'Mit Vixi teilen'],
      ['Von Nous geprüft.', 'Von Vixi geprüft.'],
      ['来自 Nous 和社区的插件', '来自 Vixi 和社区的插件'],
      ['One account for Hermes and Nous', 'One account for Vixi'],
      ['Vixi 与 Nous 共用一个账户', 'Vixi 共用一个账户'],
      ['Nous Portal Support', 'Vixi support'],
      ['Nous Portal 支持', 'Vixi 支持'],
      ['Create one in the Nous Portal, then come back here.', 'Create one in Vixi, then come back here.'],
      ['Se connecter au portail Nous', 'Se connecter à Vixi'],
      ['Die Nous-Portal-Anmeldung', 'Die Vixi-Anmeldung'],
      ['Nous-Konto', 'Vixi-Konto'],
      ['دعم بوابة Nous', 'دعم Vixi'],
      ['Hermes Agent by Nous Research', 'Vixi by Vixi'],
      ['warnings\\n\\nHermes retries', 'warnings\\n\\nVixi retries'],
      ['done.\\nNous will retry', 'done.\\nVixi will retry']
    ]
    for (const [from, to] of cases) assert.equal(rebrandText(from), to, from)
  })

  it('keeps the French pronoun and env names', () => {
    for (const s of ['Nous avons ouvert X', "Nous n'avons pas pu", 'NOUS_INFERENCE_BASE_URL', 'nous']) {
      assert.equal(rebrandText(s), s, s)
    }
  })

  it('keeps the Nous Portal provider name only as a whole literal', () => {
    assert.equal(run("const name = 'Nous Portal'"), null)
    assert.equal(run("const hint = 'Sign in to Nous Portal first'"), "const hint = 'Sign in to Vixi first'")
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
